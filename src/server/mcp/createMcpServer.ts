import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { KANBAN_GRAVITY_VERSION } from "../../shared/version.js";
import {
  parseFileUriToPath,
} from "../services/workspaceMatcher.js";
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

export const KANBAN_MCP_SERVER_INSTRUCTIONS = [
  "Kanban Gravity V2 — Local-first task board, 7-theme project memory, and resumable session engine.",
  "1. Orientation (frugal <= 2 calls): Pass projectId (or workspacePath on project_open/project_get_context/session_start). Never omit projectId when multiple projects exist. Keep default TOON output and detail='index'; inspect ContextSnapshot v2 before searching.",
  "2. Tracked task work: Call session_start({ projectId, taskId, agentIdentity, externalConversationId }) — always bind taskId so ExecutionRuns and checkpoints populate the task's History & Agent tab. Chain tasks with session_end({ keepSessionActive: true }).",
  "3. Single stage authority: WorkflowColumn.role (backlog | active | review | done) is the sole business stage. Never guess columnId — inspect columns via project_open first.",
  "4. Human-in-the-loop boundaries: Never move a task into a done-role column, never overwrite approved memory (use memory_propose or memory_mutate op='correct'), and never call privileged ui_* tools.",
  "5. Clean handoff: Before pausing or finishing, call session_checkpoint, move completed tasks to a review column via task_move, and close with session_end (awaiting_review | paused | blocked | failed).",
  "6. UI instructions: Acknowledge pending human Chat instructions immediately via instruction_acknowledge.",
].join("\n");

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
  const server = new McpServer(
    {
      name: "kanban-gravity-v2",
      version: KANBAN_GRAVITY_VERSION,
    },
    {
      instructions: KANBAN_MCP_SERVER_INSTRUCTIONS,
    },
  );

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
