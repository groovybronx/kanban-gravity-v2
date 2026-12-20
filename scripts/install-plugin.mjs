#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const PLUGIN_DIR = resolve(REPO_ROOT, "plugin");

const REQUIRED_DIST_FILES = [
  "dist/kanban-mcp.mjs",
  "dist/kanban-server.mjs",
  "dist/kanban-hook.mjs",
  "dist/ui/index.html",
];

function parseArgs(argv) {
  let mode = "copy";
  let targetDir = null;
  let skipBuild = false;
  let skipValidate = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--link") {
      mode = "link";
    } else if (arg === "--copy") {
      mode = "copy";
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--skip-validate") {
      skipValidate = true;
    } else if (arg === "--help" || arg === "-h") {
      showHelp = true;
    } else if (arg.startsWith("--dir=")) {
      targetDir = resolve(arg.slice("--dir=".length).trim());
    } else if (arg === "--dir" && i + 1 < argv.length) {
      targetDir = resolve(argv[i + 1].trim());
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { mode, targetDir, skipBuild, skipValidate, showHelp };
}

function printUsage() {
  process.stdout.write(
    [
      "Usage: node scripts/install-plugin.mjs [options]",
      "",
      "Options:",
      "  --copy            Install a clean self-contained copy (default)",
      "  --link            Install a symlink pointing to ./plugin (active development)",
      "  --dir=<path>      Override destination directory (default: ~/.gemini/config/plugins/<name>)",
      "  --skip-build      Fail instead of running npm run build when bundles are missing",
      "  --skip-validate   Skip running `agy plugin validate --strict ./plugin`",
      "  -h, --help        Show this help message",
      "",
    ].join("\n"),
  );
}

function readManifest() {
  const manifestPath = join(PLUGIN_DIR, "plugin.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Plugin manifest not found at ${manifestPath}`);
  }
  const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof parsed.name !== "string" || parsed.name.trim().length === 0) {
    throw new Error(`Invalid "name" in ${manifestPath}`);
  }
  if (
    typeof parsed.version !== "string" ||
    parsed.version.trim().length === 0
  ) {
    throw new Error(`Invalid "version" in ${manifestPath}`);
  }
  return parsed;
}

function findMissingArtifacts() {
  return REQUIRED_DIST_FILES.filter(
    (relPath) => !existsSync(join(PLUGIN_DIR, relPath)),
  );
}

function getNewestMtimeMs(targetPath) {
  if (!existsSync(targetPath)) {
    return 0;
  }
  const stat = statSync(targetPath);
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  let newest = 0;
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    const childPath = join(targetPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dist" || entry.name === "node_modules") {
        continue;
      }
      newest = Math.max(newest, getNewestMtimeMs(childPath));
    } else if (entry.isFile()) {
      newest = Math.max(newest, statSync(childPath).mtimeMs);
    }
  }
  return newest;
}

function isDistStale() {
  const oldestDistMtime = Math.min(
    ...REQUIRED_DIST_FILES.map(
      (relPath) => statSync(join(PLUGIN_DIR, relPath)).mtimeMs,
    ),
  );
  const newestSourceMtime = Math.max(
    getNewestMtimeMs(join(REPO_ROOT, "src")),
    getNewestMtimeMs(join(REPO_ROOT, "package.json")),
  );
  return newestSourceMtime > oldestDistMtime;
}

function ensureBuilt(skipBuild) {
  const missing = findMissingArtifacts();
  const stale = missing.length === 0 && !skipBuild && isDistStale();
  if (missing.length === 0 && !stale) {
    return;
  }
  if (skipBuild) {
    throw new Error(
      `Missing built plugin artifacts: ${missing.join(", ")}. Run "npm run build" first.`,
    );
  }
  process.stdout.write(
    stale
      ? "[install-plugin] Detected stale plugin dist/ artifacts; rebuilding...\n"
      : `[install-plugin] Building missing plugin artifacts (${missing.join(", ")})...\n`,
  );
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npmCmd, ["run", "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error(
      `Build failed with exit code ${result.status ?? "unknown"}.`,
    );
  }
  const stillMissing = findMissingArtifacts();
  if (stillMissing.length > 0) {
    throw new Error(
      `Build completed but artifacts are still missing: ${stillMissing.join(", ")}`,
    );
  }
}

function validatePluginBundle() {
  const result = spawnSync(
    "agy",
    ["plugin", "validate", "--strict", PLUGIN_DIR],
    {
      cwd: REPO_ROOT,
      stdio: "inherit",
    },
  );
  if (result.error) {
    if (result.error.code === "ENOENT") {
      process.stdout.write(
        "[install-plugin] Note: `agy` CLI not found in PATH; skipped `agy plugin validate --strict`.\n",
      );
      return;
    }
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `Plugin validation failed (exit code ${result.status ?? "unknown"}). Aborting install.`,
    );
  }
}

function shouldCopyEntry(srcPath) {
  const name = basename(srcPath);
  if (name === ".DS_Store") {
    return false;
  }
  if (
    name.endsWith(".db") ||
    name.endsWith(".db-wal") ||
    name.endsWith(".db-shm")
  ) {
    return false;
  }
  return true;
}

function isParentOrEqual(candidate, protectedPath) {
  const resolvedCandidate = resolve(candidate);
  const resolvedProtected = resolve(protectedPath);
  if (resolvedCandidate === resolvedProtected) {
    return true;
  }
  const prefix = resolvedCandidate.endsWith(sep)
    ? resolvedCandidate
    : `${resolvedCandidate}${sep}`;
  return resolvedProtected.startsWith(prefix);
}

function assertSafeTargetDir(targetDir) {
  const resolvedTarget = resolve(targetDir);
  if (resolvedTarget === parse(resolvedTarget).root) {
    throw new Error(
      `Refusing to install plugin onto filesystem root (${resolvedTarget}).`,
    );
  }
  if (resolvedTarget === PLUGIN_DIR) {
    throw new Error(
      `Refusing to install plugin onto its own source directory (${PLUGIN_DIR}).`,
    );
  }
  if (isParentOrEqual(resolvedTarget, REPO_ROOT)) {
    throw new Error(
      `Refusing to delete/overwrite repository root or its parent (${resolvedTarget}).`,
    );
  }
  if (isParentOrEqual(resolvedTarget, homedir())) {
    throw new Error(
      `Refusing to delete/overwrite home directory or its parent (${resolvedTarget}).`,
    );
  }
}

function removeExistingTarget(targetDir) {
  assertSafeTargetDir(targetDir);
  try {
    lstatSync(targetDir);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  rmSync(targetDir, { recursive: true, force: true });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.showHelp) {
    printUsage();
    return;
  }

  const manifest = readManifest();
  ensureBuilt(opts.skipBuild);

  if (!opts.skipValidate) {
    validatePluginBundle();
  }

  const targetDir =
    opts.targetDir ??
    join(homedir(), ".gemini", "config", "plugins", manifest.name);

  if (resolve(targetDir) === PLUGIN_DIR) {
    throw new Error(
      `Refusing to install plugin onto its own source directory (${PLUGIN_DIR}).`,
    );
  }

  mkdirSync(dirname(targetDir), { recursive: true });
  removeExistingTarget(targetDir);

  if (opts.mode === "link") {
    symlinkSync(
      PLUGIN_DIR,
      targetDir,
      process.platform === "win32" ? "junction" : "dir",
    );
  } else {
    cpSync(PLUGIN_DIR, targetDir, {
      recursive: true,
      filter: shouldCopyEntry,
    });
  }

  process.stdout.write(
    [
      "",
      `[install-plugin] Installed ${manifest.displayName ?? manifest.name} v${manifest.version}`,
      `  Mode:        ${opts.mode === "link" ? `symlink -> ${PLUGIN_DIR}` : "clean self-contained copy"}`,
      `  Destination: ${targetDir}`,
      `  MCP server:  ${manifest.name}_kanban`,
      `  Next step:   Refresh MCP server "${manifest.name}_kanban" in Antigravity MCP Servers settings if already running.`,
      "",
    ].join("\n"),
  );
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[install-plugin] Error: ${message}\n`);
  process.exit(1);
}
