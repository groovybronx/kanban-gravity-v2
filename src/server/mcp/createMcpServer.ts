import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { KANBAN_GRAVITY_VERSION } from "../../shared/version.js";
import {
  registerModelTools,
  UI_APP_RESOURCE_URI,
} from "./registerModelTools.js";
import { registerUiTools } from "./registerUiTools.js";
import type { KanbanServerRuntime } from "./runtime.js";

export const KANBAN_MCP_SERVER_INSTRUCTIONS = [
  "Kanban Gravity V2 — Local-first task board, 7-theme project memory, and resumable session engine.",
  "1. Orientation (frugal <= 2 calls): Pass projectId (or workspacePath on project_open/project_get_context/session_start). Never omit projectId when multiple projects exist. Keep default TOON output and detail='index'; inspect ContextSnapshot v2 before searching.",
  "2. Tracked task work: Call session_start({ projectId, taskId, agentIdentity, externalConversationId }) — always bind taskId so ExecutionRuns and checkpoints populate the task's History & Agent tab. Chain tasks with session_end({ keepSessionActive: true }).",
  "3. Single stage authority: WorkflowColumn.role (backlog | active | review | done) is the sole business stage. Never guess columnId — inspect columns via project_open first.",
  "4. Human-in-the-loop boundaries: Never move a task into a done-role column, never overwrite approved memory (use memory_propose or memory_mutate op='correct'), and never call privileged ui_* tools.",
  "5. Clean handoff: Before pausing or finishing, call session_checkpoint, move completed tasks to a review column via task_move, and close with session_end (awaiting_review | paused | blocked | failed).",
  "6. UI instructions: Acknowledge pending human Chat instructions immediately via instruction_acknowledge.",
].join("\n");

export function createKanbanMcpServer(runtime: KanbanServerRuntime): McpServer {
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

  registerModelTools(server, runtime);
  registerUiTools(server, runtime);

  return server;
}
