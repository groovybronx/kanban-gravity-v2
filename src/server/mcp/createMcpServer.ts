import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { KANBAN_GRAVITY_VERSION } from "../../shared/version.js";
import {
  registerModelTools,
  UI_APP_RESOURCE_URI,
} from "./registerModelTools.js";
import { registerUiTools } from "./registerUiTools.js";
import type { KanbanServerRuntime } from "./runtime.js";

export function createKanbanMcpServer(runtime: KanbanServerRuntime): McpServer {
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

  registerModelTools(server, runtime);
  registerUiTools(server, runtime);

  return server;
}
