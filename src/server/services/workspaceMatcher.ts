import { realpathSync } from "node:fs";
import { parse, resolve, sep } from "node:path";

export interface WorkspacePathCarrier {
  readonly workspacePath: string | null;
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
