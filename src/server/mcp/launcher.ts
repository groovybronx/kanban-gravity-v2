#!/usr/bin/env node
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  formatUnsupportedNodeError,
  isSupportedNodeVersion,
} from "../../shared/version.js";

async function launch(): Promise<void> {
  const detectedVersion = process.versions.node ?? "unknown";
  if (!isSupportedNodeVersion(detectedVersion)) {
    process.stderr.write(
      `${formatUnsupportedNodeError(detectedVersion, process.execPath)}\n`,
    );
    process.exit(1);
  }

  const serverUrl = new URL("./kanban-server.mjs", import.meta.url);
  const serverPath = fileURLToPath(serverUrl);
  if (!existsSync(serverPath)) {
    process.stderr.write(
      `[kanban-gravity-v2] Bundled MCP server not found at ${serverPath}. Run "npm run build" or reinstall the plugin bundle.\n`,
    );
    process.exit(1);
  }

  await import(serverUrl.href);
}

launch().catch((error: unknown) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(
    `[kanban-gravity-v2] Fatal launcher error: ${message}\n`,
  );
  process.exit(1);
});
