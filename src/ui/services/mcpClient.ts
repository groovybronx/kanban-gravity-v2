import { App } from "@modelcontextprotocol/ext-apps";

export interface KanbanUiErrorData {
  readonly code: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export class KanbanUiError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "KanbanUiError";
    this.code = code;
    this.details = details;
  }
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly rootPath: string;
  readonly archived: boolean;
  readonly supervisionMode: "manual" | "assisted" | "autonomous";
  readonly projectRevision: number;
}

export interface McpToolCaller {
  callTool<TResult>(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<TResult>;
  getHostMode(): "aux_pane" | "global" | "standalone";
}

interface ToolCallEnvelope {
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: ReadonlyArray<{
    readonly type?: string;
    readonly text?: string;
  }>;
}

function parseEnvelope<TResult>(envelope: ToolCallEnvelope): TResult {
  if (envelope.structuredContent !== undefined) {
    if (envelope.isError) {
      const errObj = envelope.structuredContent as Partial<KanbanUiErrorData>;
      throw new KanbanUiError(
        typeof errObj.code === "string" ? errObj.code : "MCP_TOOL_ERROR",
        typeof errObj.message === "string"
          ? errObj.message
          : "Tool call failed",
        errObj.details,
      );
    }
    return envelope.structuredContent as TResult;
  }

  const textPart = envelope.content?.find(
    (c) => c.type === "text" && typeof c.text === "string",
  );
  if (textPart?.text) {
    try {
      const parsed = JSON.parse(textPart.text) as Record<string, unknown>;
      if (envelope.isError) {
        throw new KanbanUiError(
          typeof parsed.code === "string" ? parsed.code : "MCP_TOOL_ERROR",
          typeof parsed.message === "string" ? parsed.message : textPart.text,
        );
      }
      return parsed as TResult;
    } catch (err) {
      if (err instanceof KanbanUiError) {
        throw err;
      }
      if (envelope.isError) {
        throw new KanbanUiError("MCP_TOOL_ERROR", textPart.text);
      }
    }
  }

  if (envelope.isError) {
    throw new KanbanUiError("MCP_TOOL_ERROR", "Unknown MCP tool error");
  }

  return {} as TResult;
}

export class ExtAppsMcpClient implements McpToolCaller {
  private readonly app: App;
  private connected = false;
  private connectPromise: Promise<void> | null = null;

  constructor(app?: App) {
    this.app = app ?? new App({ name: "kanban-gravity-v2", version: "0.1.0" });
  }

  private async ensureConnected(): Promise<void> {
    if (this.connected) return;
    if (!this.connectPromise) {
      this.connectPromise = this.app.connect().then(() => {
        this.connected = true;
      });
    }
    await this.connectPromise;
  }

  getHostMode(): "aux_pane" | "global" | "standalone" {
    const caps = this.app.getHostCapabilities();
    if (!caps) return "standalone";
    return caps.message ? "aux_pane" : "global";
  }

  async callTool<TResult>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<TResult> {
    await this.ensureConnected();
    const result = await this.app.callServerTool({ name, arguments: args });
    return parseEnvelope<TResult>(result);
  }
}

export const defaultMcpClient = new ExtAppsMcpClient();
