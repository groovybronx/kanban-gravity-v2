import { realpathSync } from "node:fs";
import { parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ValidationError } from "../../shared/errors.js";

export interface WorkspacePathCarrier {
  readonly workspacePath: string | null;
}

/**
 * Converts a `file://` URI (such as an MCP root URI) into a local filesystem
 * path. Returns `null` for non-file or malformed URIs.
 */
export function parseFileUriToPath(uri: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith("file://")) {
    return null;
  }
  try {
    return fileURLToPath(trimmed);
  } catch {
    return null;
  }
}


/**
 * Normalizes a filesystem path for strict exact workspace equality checks.
 *
 * Uses `realpathSync.native` when the path exists on disk (resolving symlinks
 * and canonical casing on macOS/Windows), falling back to lexical `resolve()`
 * when a path is temporarily unavailable. Trailing separators are stripped
 * except for filesystem roots (`/` or `C:\`).
 */
export function normalizeWorkspacePath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed.length === 0) {
    return "";
  }

  let canonical: string;
  try {
    canonical =
      typeof realpathSync.native === "function"
        ? realpathSync.native(trimmed)
        : realpathSync(trimmed);
  } catch {
    canonical = resolve(trimmed);
  }

  const root = parse(canonical).root;
  let normalized = canonical;
  while (
    normalized.length > root.length &&
    (normalized.endsWith(sep) || normalized.endsWith("/"))
  ) {
    normalized = normalized.slice(0, -1);
  }

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Finds the project whose normalized `workspacePath` strictly equals one of the
 * provided candidate workspace paths (in priority order).
 *
 * Strictly exact match only — never falls back to parent/ancestor directories
 * so nested or sibling repositories can never falsely match an unrelated project.
 */
export function findExactWorkspaceMatch<T extends WorkspacePathCarrier>(
  projects: ReadonlyArray<T>,
  candidatePaths: string | ReadonlyArray<string>,
): T | null {
  const rawList =
    typeof candidatePaths === "string" ? [candidatePaths] : candidatePaths;
  const normalizedCandidates: string[] = [];

  for (const raw of rawList) {
    const normalized = normalizeWorkspacePath(raw);
    if (normalized.length > 0 && !normalizedCandidates.includes(normalized)) {
      normalizedCandidates.push(normalized);
    }
  }

  if (normalizedCandidates.length === 0) {
    return null;
  }

  const byNormalizedPath = new Map<string, T[]>();
  for (const project of projects) {
    if (project.workspacePath === null) {
      continue;
    }
    const normalizedProjectPath = normalizeWorkspacePath(project.workspacePath);
    if (normalizedProjectPath.length > 0) {
      const matches = byNormalizedPath.get(normalizedProjectPath) ?? [];
      matches.push(project);
      byNormalizedPath.set(normalizedProjectPath, matches);
    }
  }

  for (const candidate of normalizedCandidates) {
    const matches = byNormalizedPath.get(candidate);
    if (matches !== undefined) {
      if (matches.length > 1) {
        throw new ValidationError(
          `Workspace path "${candidate}" matches multiple active projects. Pass projectId explicitly or assign each project a unique workspacePath.`,
          {
            workspacePath: candidate,
            matchingProjects: matches.map((project) =>
              "id" in project ? String(project.id) : "<unnamed project>",
            ),
          },
        );
      }
      return matches[0]!;
    }
  }

  return null;
}
