#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isSupportedNodeVersion } from "../../shared/version.js";
import type { KanbanHookInput } from "./hookHandlers.js";

function resolveDataDir(argv: ReadonlyArray<string>): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith("--data_dir=")) {
      const value = arg.slice("--data_dir=".length).trim();
      if (value.length > 0) {
        return resolve(value);
      }
    } else if (arg === "--data_dir" && i + 1 < argv.length) {
      const next = argv[i + 1]!.trim();
      if (next.length > 0) {
        return resolve(next);
      }
    }
  }

  const pluginData = process.env["PLUGIN_DATA"]?.trim();
  if (pluginData !== undefined && pluginData.length > 0) {
    return resolve(pluginData);
  }

  const envDir = process.env["KANBAN_GRAVITY_DATA_DIR"]?.trim();
  if (envDir !== undefined && envDir.length > 0) {
    return resolve(envDir);
  }

  return null;
}

function readStdinJson(): KanbanHookInput | null {
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (raw.length === 0) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const detectedVersion = process.versions.node ?? "unknown";
  if (!isSupportedNodeVersion(detectedVersion)) {
    process.stdout.write("{}\n");
    return;
  }

  const dataDir = resolveDataDir(process.argv.slice(2));
  if (dataDir === null) {
    process.stderr.write(
      "[kanban-gravity-v2] Hook skipped: plugin data directory is unavailable.\n",
    );
    process.stdout.write("{}\n");
    return;
  }

  const input = readStdinJson();
  if (input === null) {
    process.stdout.write("{}\n");
    return;
  }

  const dbPath = join(dataDir, "kanban-v2.db");
  const { handleHookEvent } = await import("./hookHandlers.js");
  const output = handleHookEvent(input, { dbPath });
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

try {
  await main();
} catch {
  // Lifecycle hooks must always fail open so they never block the agent loop.
  process.stdout.write("{}\n");
}
