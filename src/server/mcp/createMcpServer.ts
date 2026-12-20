import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { KANBAN_GRAVITY_VERSION } from "../../shared/version.js";
import { parseFileUriToPath } from "../services/workspaceMatcher.js";
import {
  registerModelTools,
  UI_APP_RESOURCE_URI,
} from "./registerModelTools.js";
import { registerUiTools } from "./registerUiTools.js";
import type { KanbanServerRuntime } from "./runtime.js";

export interface CreateKanbanMcpServerOptions {
  /** Override for server working directory lookup (primarily for deterministic tests). */
  readonly getCwd?: () => string;
}

function createHostWorkspaceResolver(
  server: McpServer,
  options?: CreateKanbanMcpServerOptions,
): () => Promise<ReadonlyArray<string>> {
  let cachedRootPaths: ReadonlyArray<string> = [];
  let rootsDirty = true;
  let rootsGeneration = 0;
  let rootsRequest: Promise<ReadonlyArray<string>> | null = null;

  const refreshRoots = (): Promise<ReadonlyArray<string>> => {
    if (rootsRequest !== null) {
      return rootsRequest;
    }
    const capabilities = server.server.getClientCapabilities();
    if (capabilities?.roots === undefined) {
      rootsDirty = false;
      return Promise.resolve(cachedRootPaths);
    }

    const requestGeneration = rootsGeneration;
    const request = (async (): Promise<ReadonlyArray<string>> => {
      try {
        const response = await server.server.listRoots();
        const paths: string[] = [];
        for (const root of response.roots) {
          const parsed = parseFileUriToPath(root.uri);
          if (parsed !== null && !paths.includes(parsed)) {
            paths.push(parsed);
          }
        }
        if (requestGeneration === rootsGeneration) {
          cachedRootPaths = paths;
          rootsDirty = false;
        }
      } catch {
        // Host may decline roots/list or disconnect mid-flight; keep this eligible for retry.
        if (requestGeneration === rootsGeneration) {
          rootsDirty = true;
        }
      } finally {
        rootsRequest = null;
      }
      if (requestGeneration !== rootsGeneration) {
        return refreshRoots();
      }
      return cachedRootPaths;
    })();
    rootsRequest = request;
    return request;
  };

  server.server.setNotificationHandler(
    RootsListChangedNotificationSchema,
    () => {
      rootsGeneration += 1;
      rootsDirty = true;
      void refreshRoots();
    },
  );

  const getCwd = options?.getCwd ?? (() => process.cwd());

  return async (): Promise<ReadonlyArray<string>> => {
    const rootPaths = rootsDirty ? await refreshRoots() : cachedRootPaths;
    const candidates: string[] = [];

    const append = (pathValue: string): void => {
      const trimmed = pathValue.trim();
      if (trimmed.length > 0 && !candidates.includes(trimmed)) {
        candidates.push(trimmed);
      }
    };

    for (const rootPath of rootPaths) {
      append(rootPath);
    }

    try {
      append(getCwd());
    } catch {
      // Ignore unavailable cwd.
    }

    return candidates;
  };
}

export function createKanbanMcpServer(
  runtime: KanbanServerRuntime,
  options?: CreateKanbanMcpServerOptions,
): McpServer {
  const server = new McpServer({
    name: "kanban-gravity-v2",
    version: KANBAN_GRAVITY_VERSION,
  });

  server.registerResource(
    "kanban-app-ui",
    UI_APP_RESOURCE_URI,
    {
      title: "Kanban Gravity V2 UI",
      description: "Kanban Gravity V2 MCP App UI resource.",
      mimeType: "text/html;profile=mcp-app",
    },
    () => ({
      contents: [
        {
          uri: UI_APP_RESOURCE_URI,
          mimeType: "text/html;profile=mcp-app",
          text: runtime.getUiHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  );

  const resolveHostWorkspacePaths = createHostWorkspaceResolver(
    server,
    options,
  );

  registerModelTools(server, runtime, { resolveHostWorkspacePaths });
  registerUiTools(server, runtime);

  return server;
}
