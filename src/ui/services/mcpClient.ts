import { App } from "@modelcontextprotocol/ext-apps";
import { KANBAN_GRAVITY_VERSION } from "../../shared/version.js";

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
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly status: "active" | "archived";
  readonly workspacePath: string | null;
  readonly keyPrefix: string;
  readonly projectRevision: number;
  readonly archivedAt: string | null;
}

export interface McpToolCaller {
  callTool<TResult>(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<TResult>;
  getHostMode(): "aux_pane" | "global" | "standalone";
  sendMessage?(text: string): Promise<{ readonly isError?: boolean }>;
  getInitialProjectId?(): string | null;
  subscribeInitialProjectId?(listener: (projectId: string) => void): () => void;
}

export interface ToolCallEnvelope {
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: ReadonlyArray<{
    readonly type?: string;
    readonly text?: string;
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractErrorData(payload: unknown): Partial<KanbanUiErrorData> | null {
  if (!isRecord(payload)) return null;
  const source = isRecord(payload.error) ? payload.error : payload;
  const code = typeof source.code === "string" ? source.code : undefined;
  const message =
    typeof source.message === "string" ? source.message : undefined;
  const details = isRecord(source.details) ? source.details : undefined;
  if (code === undefined && message === undefined && details === undefined) {
    return null;
  }
  return { code, message, details };
}

export function parseEnvelope<TResult>(envelope: ToolCallEnvelope): TResult {
  if (envelope.structuredContent !== undefined) {
    if (envelope.isError) {
      const errObj = extractErrorData(envelope.structuredContent);
      throw new KanbanUiError(
        errObj?.code ?? "MCP_TOOL_ERROR",
        errObj?.message ?? "Tool call failed",
        errObj?.details,
      );
    }
    return envelope.structuredContent as TResult;
  }

  const textPart = envelope.content?.find(
    (c) => c.type === "text" && typeof c.text === "string",
  );
  if (textPart?.text) {
    try {
      const parsed: unknown = JSON.parse(textPart.text);
      if (envelope.isError) {
        const errObj = extractErrorData(parsed);
        throw new KanbanUiError(
          errObj?.code ?? "MCP_TOOL_ERROR",
          errObj?.message ?? textPart.text,
          errObj?.details,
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

function extractProjectIdFromArgs(args: unknown): string | null {
  if (!isRecord(args)) return null;
  const projectId = args.projectId;
  if (typeof projectId === "string" && projectId.trim().length > 0) {
    return projectId.trim();
  }
  return null;
}

function extractProjectIdFromResult(envelope: ToolCallEnvelope): string | null {
  if (envelope.isError) return null;
  try {
    const parsed = parseEnvelope<unknown>(envelope);
    if (!isRecord(parsed)) return null;
    if (isRecord(parsed.project) && typeof parsed.project.id === "string") {
      const id = parsed.project.id.trim();
      return id.length > 0 ? id : null;
    }
  } catch {
    return null;
  }
  return null;
}

export class ExtAppsMcpClient implements McpToolCaller {
  private readonly app: App;
  private connected = false;
  private connectPromise: Promise<void> | null = null;
  private initialProjectId: string | null = null;
  private readonly initialProjectListeners = new Set<
    (projectId: string) => void
  >();

  constructor(app?: App) {
    this.app =
      app ??
      new App({ name: "kanban-gravity-v2", version: KANBAN_GRAVITY_VERSION });
    this.registerLaunchHandlers();
  }

  private registerLaunchHandlers(): void {
    this.app.ontoolinput = (params) => {
      const projectId = extractProjectIdFromArgs(params.arguments);
      if (projectId !== null) {
        this.recordInitialProjectId(projectId);
      }
    };

    this.app.ontoolresult = (params) => {
      const projectId = extractProjectIdFromResult(params);
      if (projectId !== null) {
        this.recordInitialProjectId(projectId);
      }
    };
  }

  private recordInitialProjectId(projectId: string): void {
    if (this.initialProjectId === projectId) return;
    this.initialProjectId = projectId;
    for (const listener of this.initialProjectListeners) {
      listener(projectId);
    }
  }

  getInitialProjectId(): string | null {
    return this.initialProjectId;
  }

  subscribeInitialProjectId(listener: (projectId: string) => void): () => void {
    this.initialProjectListeners.add(listener);
    return () => {
      this.initialProjectListeners.delete(listener);
    };
  }

  private async ensureConnected(): Promise<void> {
    if (this.connected) return;
    if (!this.connectPromise) {
      this.connectPromise = this.app
        .connect()
        .then(() => {
          this.connected = true;
        })
        .catch((err: unknown) => {
          this.connectPromise = null;
          throw err;
        });
    }
    await this.connectPromise;
  }

  getHostMode(): "aux_pane" | "global" | "standalone" {
    const caps = this.app.getHostCapabilities();
    if (!caps) return "standalone";
    return caps.message ? "aux_pane" : "global";
  }

  private static readonly UI_AUDITED_SHARED_TOOLS = new Set<string>([
    "task_create",
    "task_update",
    "task_move",
    "idea_capture",
    "idea_update",
    "idea_promote",
  ]);

  async callTool<TResult>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<TResult> {
    await this.ensureConnected();
    const effectiveArgs =
      ExtAppsMcpClient.UI_AUDITED_SHARED_TOOLS.has(name) &&
      args["callerOrigin"] === undefined
        ? { ...args, callerOrigin: "human_ui" }
        : args;
    const result = await this.app.callServerTool({
      name,
      arguments: effectiveArgs,
    });
    return parseEnvelope<TResult>(result);
  }

  async sendMessage(text: string): Promise<{ readonly isError?: boolean }> {
    await this.ensureConnected();
    if (this.getHostMode() !== "aux_pane") {
      throw new KanbanUiError(
        "HOST_MESSAGE_UNAVAILABLE",
        "Host chat bridge is unavailable in global or standalone mode.",
      );
    }
    const result = await this.app.sendMessage({
      role: "user",
      content: [{ type: "text", text }],
    });
    return { isError: result.isError };
  }
}

export const defaultMcpClient = new ExtAppsMcpClient();
