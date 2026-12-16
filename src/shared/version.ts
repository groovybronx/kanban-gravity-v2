export const KANBAN_GRAVITY_VERSION = "2.0.0" as const;

export interface SemverTuple {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export const MIN_NODE_VERSION: SemverTuple = {
  major: 22,
  minor: 13,
  patch: 0,
};

export const MIN_NODE_VERSION_STRING =
  `${MIN_NODE_VERSION.major}.${MIN_NODE_VERSION.minor}.${MIN_NODE_VERSION.patch}` as const;

export function parseSemver(raw: string): SemverTuple | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(raw.trim());
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function isSupportedNodeVersion(
  nodeVersion: string,
  minimum: SemverTuple = MIN_NODE_VERSION,
): boolean {
  const parsed = parseSemver(nodeVersion);
  if (!parsed) {
    return false;
  }
  if (parsed.major !== minimum.major) {
    return parsed.major > minimum.major;
  }
  if (parsed.minor !== minimum.minor) {
    return parsed.minor > minimum.minor;
  }
  return parsed.patch >= minimum.patch;
}

export function formatUnsupportedNodeError(
  detectedVersion: string,
  execPath?: string,
): string {
  const runtimeLabel = execPath ? ` (${execPath})` : "";
  return [
    `[kanban-gravity-v2] Unsupported Node.js runtime: detected v${detectedVersion}${runtimeLabel}, but Node.js >= v${MIN_NODE_VERSION_STRING} is required for built-in node:sqlite.`,
    `[kanban-gravity-v2] Fix: install or activate Node.js >= ${MIN_NODE_VERSION_STRING} (e.g., via nvm, fnm, volta, Homebrew, or https://nodejs.org/) so "node" resolves to a compatible binary, then refresh the MCP server.`,
  ].join("\n");
}
