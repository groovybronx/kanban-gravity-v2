#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const PLUGIN_DIR = resolve(REPO_ROOT, "plugin");
const RELEASE_DIR = resolve(REPO_ROOT, "release");

const REQUIRED_DIST_FILES = [
  "dist/kanban-mcp.mjs",
  "dist/kanban-server.mjs",
  "dist/kanban-hook.mjs",
  "dist/ui/index.html",
];

function parseArgs(argv) {
  let skipBuild = false;
  let skipValidate = false;
  let outDir = RELEASE_DIR;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--skip-validate") {
      skipValidate = true;
    } else if (arg.startsWith("--out-dir=")) {
      outDir = resolve(arg.slice("--out-dir=".length).trim());
    } else if (arg === "--out-dir" && i + 1 < argv.length) {
      outDir = resolve(argv[i + 1].trim());
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { skipBuild, skipValidate, outDir };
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
  if (stale) {
    process.stdout.write(
      "[pack-plugin] Detected stale plugin dist/ artifacts; rebuilding...\n",
    );
  }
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
}

function runStrictValidation(targetPath) {
  const result = spawnSync(
    "agy",
    ["plugin", "validate", "--strict", targetPath],
    {
      cwd: REPO_ROOT,
      stdio: "inherit",
    },
  );
  if (result.error) {
    if (result.error.code === "ENOENT") {
      process.stdout.write(
        "[pack-plugin] Note: `agy` CLI not found in PATH; skipped strict CLI validation.\n",
      );
      return;
    }
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `Strict validation failed for ${targetPath} (exit code ${result.status ?? "unknown"}).`,
    );
  }
}

function shouldStageEntry(srcPath) {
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

function escapePowerShellSingleQuoted(value) {
  return value.replace(/'/g, "''");
}

function createZipArchive(stagingDir, archivePath) {
  if (existsSync(archivePath)) {
    rmSync(archivePath, { force: true });
  }

  if (process.platform === "win32") {
    const safeStaging = escapePowerShellSingleQuoted(stagingDir);
    const safeArchive = escapePowerShellSingleQuoted(archivePath);
    const result = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Compress-Archive -Path '${safeStaging}\\*' -DestinationPath '${safeArchive}' -Force`,
      ],
      { stdio: "inherit" },
    );
    if (result.status !== 0) {
      throw new Error(
        `PowerShell Compress-Archive failed with exit code ${result.status ?? "unknown"}.`,
      );
    }
    return;
  }

  const result = spawnSync("zip", ["-r", "-q", archivePath, "."], {
    cwd: stagingDir,
    stdio: "inherit",
  });
  if (result.error) {
    throw new Error(`Failed to execute zip binary: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`zip failed with exit code ${result.status ?? "unknown"}.`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifest = readManifest();
  ensureBuilt(opts.skipBuild);

  if (!opts.skipValidate) {
    runStrictValidation(PLUGIN_DIR);
  }

  mkdirSync(opts.outDir, { recursive: true });
  const archiveName = `${manifest.name}-v${manifest.version}.zip`;
  const archivePath = join(opts.outDir, archiveName);

  const stagingRoot = mkdtempSync(join(tmpdir(), "kanban-gravity-pack-"));
  try {
    cpSync(PLUGIN_DIR, stagingRoot, {
      recursive: true,
      filter: shouldStageEntry,
    });
    createZipArchive(stagingRoot, archivePath);
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }

  if (!opts.skipValidate) {
    runStrictValidation(archivePath);
  }

  const sizeKiB = (statSync(archivePath).size / 1024).toFixed(1);
  process.stdout.write(
    `[pack-plugin] Created ${archivePath} (${sizeKiB} KiB)\n`,
  );
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[pack-plugin] Error: ${message}\n`);
  process.exit(1);
}
