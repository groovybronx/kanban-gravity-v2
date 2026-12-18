import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ACTIVE_WORKSPACE_HINT_FILENAME = ".active-workspace.json";

export interface WorkspacePathCarrier {
  readonly workspacePath: string | null;
}

export interface ActiveWorkspaceHint {
  readonly workspacePaths: ReadonlyArray<string>;
  readonly updatedAt: string;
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

function resolveWorkspaceHintPath(dbPath: string): string | null {
  const trimmed = dbPath.trim();
  if (trimmed.length === 0 || trimmed === ":memory:") {
    return null;
  }
  return join(dirname(trimmed), ACTIVE_WORKSPACE_HINT_FILENAME);
}

/**
 * Persists the host's latest active workspace paths alongside the SQLite DB so
 * an MCP App UI launched from the sidebar can resolve the open workspace even
 * when the host spawns a shared MCP server without MCP `roots/list`.
 *
 * Fail-open: never throws if the directory is read-only or the DB does not exist.
 */
export function writeActiveWorkspaceHint(
  dbPath: string,
  workspacePaths: ReadonlyArray<string>,
  nowIso?: string,
): void {
  const hintPath = resolveWorkspaceHintPath(dbPath);
  if (hintPath === null || !existsSync(dbPath)) {
    return;
  }

  const cleaned: string[] = [];
  for (const p of workspacePaths) {
    const trimmed = p.trim();
    if (trimmed.length > 0 && !cleaned.includes(trimmed)) {
      cleaned.push(trimmed);
    }
  }
  if (cleaned.length === 0) {
    return;
  }

  const payload: ActiveWorkspaceHint = {
    workspacePaths: cleaned,
    updatedAt: nowIso ?? new Date().toISOString(),
  };

  try {
    writeFileSync(hintPath, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // Fail-open when data directory is read-only or unavailable.
  }
}

/**
 * Reads the latest active workspace paths recorded by lifecycle hooks.
 * Returns an empty array when absent, unreadable, or malformed.
 */
export function readActiveWorkspaceHint(dbPath: string): ReadonlyArray<string> {
  const hintPath = resolveWorkspaceHintPath(dbPath);
  if (hintPath === null || !existsSync(hintPath)) {
    return [];
  }

  try {
    const parsed = JSON.parse(readFileSync(hintPath, "utf8")) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return [];
    }
    const rawPaths = (parsed as { workspacePaths?: unknown }).workspacePaths;
    if (!Array.isArray(rawPaths)) {
      return [];
    }
    return rawPaths.filter(
      (item): item is string =>
        typeof item === "string" && item.trim().length > 0,
    );
  } catch {
    return [];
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

  const byNormalizedPath = new Map<string, T>();
  for (const project of projects) {
    if (project.workspacePath === null) {
      continue;
    }
    const normalizedProjectPath = normalizeWorkspacePath(project.workspacePath);
    if (
      normalizedProjectPath.length > 0 &&
      !byNormalizedPath.has(normalizedProjectPath)
    ) {
      byNormalizedPath.set(normalizedProjectPath, project);
    }
  }

  for (const candidate of normalizedCandidates) {
    const match = byNormalizedPath.get(candidate);
    if (match !== undefined) {
      return match;
    }
  }

  return null;
}
