#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createKanbanMcpServer } from "./createMcpServer.js";
import { createKanbanServerRuntime } from "./runtime.js";

function parseDataDir(argv: ReadonlyArray<string>): string {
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
  const envDir = process.env["KANBAN_GRAVITY_DATA_DIR"]?.trim();
  if (envDir !== undefined && envDir.length > 0) {
    return resolve(envDir);
  }
  const pluginDataDir = process.env["PLUGIN_DATA"]?.trim();
  if (pluginDataDir !== undefined && pluginDataDir.length > 0) {
    return resolve(pluginDataDir);
  }
  return resolve(process.cwd(), ".local-data");
}

async function main(): Promise<void> {
  const dataDir = parseDataDir(process.argv.slice(2));
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, "kanban-v2.db");

  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const transport = new StdioServerTransport();

  const shutdown = (): void => {
    void server.close().finally(() => {
      runtime.close();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`[kanban-gravity-v2] Fatal startup error: ${message}\n`);
  process.exit(1);
});
