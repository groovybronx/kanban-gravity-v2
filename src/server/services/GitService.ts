import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import { ValidationError } from "../../shared/errors.js";

const DEFAULT_GIT_TIMEOUT_MS = 3_000;
const MAX_HASHABLE_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB safety cap

export interface GitCommandResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly errorCode?: string;
}

export interface FileStatInfo {
  readonly exists: boolean;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly errorCode?: string;
}

export interface GitServiceAdapter {
  realpath(targetPath: string): string;
  lstat(targetPath: string): FileStatInfo;
  stat(targetPath: string): FileStatInfo;
  readFileBuffer(targetPath: string): Buffer;
  runReadOnlyGit(
    cwd: string,
    args: ReadonlyArray<string>,
    timeoutMs: number,
  ): GitCommandResult;
}

export interface WorkspaceGitSnapshot {
  readonly workspacePath: string;
  readonly workspaceAccessible: boolean;
  readonly isGitRepo: boolean;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly error: string | null;
}

export interface WorkspacePathInspection {
  readonly relativePath: string;
  readonly resolvedPath: string;
  readonly exists: boolean;
  readonly isFile: boolean;
  readonly accessible: boolean;
  readonly mtimeMs: number | null;
  readonly sizeBytes: number | null;
  readonly sha256: string | null;
  readonly error: string | null;
}

/**
 * Strictly allowlisted read-only Git subcommands.
 * GitService NEVER invokes write/mutating git commands.
 */
const ALLOWED_READONLY_GIT_SUBCOMMANDS = new Set<string>(["rev-parse"]);

function extractErrnoCode(error: unknown): string {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
  }
  return "UNKNOWN";
}

function statToInfo(
  fn: (target: string) => Stats,
  targetPath: string,
): FileStatInfo {
  try {
    const stats = fn(targetPath);
    return {
      exists: true,
      isFile: stats.isFile(),
      isDirectory: stats.isDirectory(),
      isSymbolicLink: stats.isSymbolicLink(),
      mtimeMs: stats.mtimeMs,
      sizeBytes: stats.size,
    };
  } catch (error) {
    const code = extractErrnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {
        exists: false,
        isFile: false,
        isDirectory: false,
        isSymbolicLink: false,
        mtimeMs: 0,
        sizeBytes: 0,
        errorCode: code,
      };
    }
    return {
      exists: false,
      isFile: false,
      isDirectory: false,
      isSymbolicLink: false,
      mtimeMs: 0,
      sizeBytes: 0,
      errorCode: code,
    };
  }
}

export function createNodeGitServiceAdapter(): GitServiceAdapter {
  return {
    realpath(targetPath: string): string {
      return realpathSync(targetPath);
    },
    lstat(targetPath: string): FileStatInfo {
      return statToInfo(lstatSync, targetPath);
    },
    stat(targetPath: string): FileStatInfo {
      return statToInfo(statSync, targetPath);
    },
    readFileBuffer(targetPath: string): Buffer {
      return readFileSync(targetPath);
    },
    runReadOnlyGit(
      cwd: string,
      args: ReadonlyArray<string>,
      timeoutMs: number,
    ): GitCommandResult {
      const subcommand = args[0];
      if (
        subcommand === undefined ||
        !ALLOWED_READONLY_GIT_SUBCOMMANDS.has(subcommand)
      ) {
        return {
          ok: false,
          stdout: "",
          errorCode: `DISALLOWED_GIT_SUBCOMMAND:${subcommand ?? "empty"}`,
        };
      }

      try {
        const stdout = execFileSync("git", ["--no-pager", ...args], {
          cwd,
          encoding: "utf8",
          timeout: timeoutMs,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: process.env["PATH"] ?? "/usr/bin:/bin",
            LC_ALL: "C",
            GIT_TERMINAL_PROMPT: "0",
          },
        });
        return { ok: true, stdout: stdout.trim() };
      } catch (error) {
        return {
          ok: false,
          stdout: "",
          errorCode: extractErrnoCode(error),
        };
      }
    },
  };
}

function isPathInsideRoot(candidatePath: string, rootPath: string): boolean {
  const normalizedRoot = path.resolve(rootPath);
  const normalizedCandidate = path.resolve(candidatePath);
  if (normalizedCandidate === normalizedRoot) {
    return true;
  }
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return normalizedCandidate.startsWith(rootWithSep);
}

/**
 * Read-only, workspace-confined Git and path metadata service.
 * Rejects all path traversal, out-of-workspace absolute paths, and symlink escapes.
 */
export class GitService {
  private readonly adapter: GitServiceAdapter;
  private readonly gitTimeoutMs: number;

  public constructor(options?: {
    readonly adapter?: GitServiceAdapter;
    readonly gitTimeoutMs?: number;
  }) {
    this.adapter = options?.adapter ?? createNodeGitServiceAdapter();
    this.gitTimeoutMs = options?.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  }

  /**
   * Resolves a project-relative path strictly within `workspacePath`.
   * Rejects empty paths, NUL bytes, absolute paths outside workspace, `..`
   * escapes, and symlinks resolving outside the workspace root.
   */
  public resolveConfinedPath(
    workspacePath: string,
    relativeOrSubPath: string,
  ): {
    readonly workspaceRealPath: string;
    readonly resolvedPath: string;
    readonly normalizedRelativePath: string;
  } {
    if (
      typeof relativeOrSubPath !== "string" ||
      relativeOrSubPath.trim().length === 0
    ) {
      throw new ValidationError("Workspace path must be a non-empty string.", {
        path: String(relativeOrSubPath),
      });
    }
    if (relativeOrSubPath.includes("\0")) {
      throw new ValidationError("Workspace path must not contain NUL bytes.", {
        path: relativeOrSubPath,
      });
    }

    let workspaceRealPath: string;
    try {
      workspaceRealPath = this.adapter.realpath(workspacePath);
    } catch (error) {
      throw new ValidationError(
        `Configured workspace "${workspacePath}" is not accessible.`,
        { workspacePath, errorCode: extractErrnoCode(error) },
      );
    }

    if (path.isAbsolute(relativeOrSubPath)) {
      throw new ValidationError(
        `Absolute path "${relativeOrSubPath}" is forbidden; paths must be workspace-relative.`,
        { path: relativeOrSubPath },
      );
    }

    const lexicalTarget = path.resolve(workspaceRealPath, relativeOrSubPath);
    if (!isPathInsideRoot(lexicalTarget, workspaceRealPath)) {
      throw new ValidationError(
        `Path "${relativeOrSubPath}" escapes configured workspace root.`,
        { path: relativeOrSubPath },
      );
    }

    // Check symlink containment for the target itself (if it exists) or its nearest
    // existing ancestor directory so a symlinked parent directory cannot escape either.
    let probe = lexicalTarget;
    while (true) {
      const lstatInfo = this.adapter.lstat(probe);
      if (lstatInfo.exists) {
        let resolvedExisting: string;
        try {
          resolvedExisting = this.adapter.realpath(probe);
        } catch (error) {
          throw new ValidationError(
            `Unable to resolve real path for "${relativeOrSubPath}".`,
            { path: relativeOrSubPath, errorCode: extractErrnoCode(error) },
          );
        }
        if (!isPathInsideRoot(resolvedExisting, workspaceRealPath)) {
          throw new ValidationError(
            `Symlink path "${relativeOrSubPath}" resolves outside configured workspace root.`,
            { path: relativeOrSubPath },
          );
        }
        break;
      }

      const parent = path.dirname(probe);
      if (parent === probe || !isPathInsideRoot(parent, workspaceRealPath)) {
        break;
      }
      probe = parent;
    }

    const normalizedRelativePath = path
      .relative(workspaceRealPath, lexicalTarget)
      .split(path.sep)
      .join("/");

    return {
      workspaceRealPath,
      resolvedPath: lexicalTarget,
      normalizedRelativePath,
    };
  }

  public getWorkspaceSnapshot(workspacePath: string): WorkspaceGitSnapshot {
    let realWorkspace: string;
    try {
      realWorkspace = this.adapter.realpath(workspacePath);
    } catch (error) {
      return {
        workspacePath,
        workspaceAccessible: false,
        isGitRepo: false,
        branch: null,
        headSha: null,
        error: `workspace_realpath_failed:${extractErrnoCode(error)}`,
      };
    }

    const dirInfo = this.adapter.stat(realWorkspace);
    if (!dirInfo.exists || !dirInfo.isDirectory) {
      return {
        workspacePath: realWorkspace,
        workspaceAccessible: false,
        isGitRepo: false,
        branch: null,
        headSha: null,
        error: `workspace_not_directory:${dirInfo.errorCode ?? "NOT_DIR"}`,
      };
    }

    const insideWorkTree = this.adapter.runReadOnlyGit(
      realWorkspace,
      ["rev-parse", "--is-inside-work-tree"],
      this.gitTimeoutMs,
    );
    if (!insideWorkTree.ok || insideWorkTree.stdout !== "true") {
      return {
        workspacePath: realWorkspace,
        workspaceAccessible: true,
        isGitRepo: false,
        branch: null,
        headSha: null,
        error: insideWorkTree.ok
          ? "not_a_git_work_tree"
          : `git_rev_parse_failed:${insideWorkTree.errorCode ?? "UNKNOWN"}`,
      };
    }

    const headRes = this.adapter.runReadOnlyGit(
      realWorkspace,
      ["rev-parse", "--verify", "HEAD"],
      this.gitTimeoutMs,
    );
    const branchRes = this.adapter.runReadOnlyGit(
      realWorkspace,
      ["rev-parse", "--abbrev-ref", "HEAD"],
      this.gitTimeoutMs,
    );

    const headSha =
      headRes.ok && headRes.stdout.length > 0 ? headRes.stdout : null;
    const branch =
      branchRes.ok && branchRes.stdout.length > 0 ? branchRes.stdout : null;

    return {
      workspacePath: realWorkspace,
      workspaceAccessible: true,
      isGitRepo: true,
      branch,
      headSha,
      error: headSha === null ? "git_head_unresolvable" : null,
    };
  }

  public inspectPath(
    workspacePath: string,
    relativePath: string,
    options?: { readonly computeSha256?: boolean },
  ): WorkspacePathInspection {
    const { resolvedPath, normalizedRelativePath } = this.resolveConfinedPath(
      workspacePath,
      relativePath,
    );

    const info = this.adapter.stat(resolvedPath);
    if (!info.exists) {
      if (info.errorCode === "ENOENT" || info.errorCode === "ENOTDIR") {
        return {
          relativePath: normalizedRelativePath,
          resolvedPath,
          exists: false,
          isFile: false,
          accessible: true,
          mtimeMs: null,
          sizeBytes: null,
          sha256: null,
          error: null,
        };
      }
      return {
        relativePath: normalizedRelativePath,
        resolvedPath,
        exists: false,
        isFile: false,
        accessible: false,
        mtimeMs: null,
        sizeBytes: null,
        sha256: null,
        error: `stat_failed:${info.errorCode ?? "UNKNOWN"}`,
      };
    }

    let sha256: string | null = null;
    if (
      options?.computeSha256 === true &&
      info.isFile &&
      info.sizeBytes <= MAX_HASHABLE_FILE_BYTES
    ) {
      try {
        const content = this.adapter.readFileBuffer(resolvedPath);
        sha256 = createHash("sha256").update(content).digest("hex");
      } catch (error) {
        return {
          relativePath: normalizedRelativePath,
          resolvedPath,
          exists: true,
          isFile: info.isFile,
          accessible: false,
          mtimeMs: info.mtimeMs,
          sizeBytes: info.sizeBytes,
          sha256: null,
          error: `read_failed:${extractErrnoCode(error)}`,
        };
      }
    }

    return {
      relativePath: normalizedRelativePath,
      resolvedPath,
      exists: true,
      isFile: info.isFile,
      accessible: true,
      mtimeMs: info.mtimeMs,
      sizeBytes: info.sizeBytes,
      sha256,
      error: null,
    };
  }
}
