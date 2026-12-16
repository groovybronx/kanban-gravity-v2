import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import { createKanbanServerRuntime } from "../../src/server/mcp/runtime.js";
import { AppShell } from "../../src/ui/app/AppShell";
import {
  enrichUiToolArgs,
  parseEnvelope,
  type McpToolCaller,
  type ProjectSummary,
  type ToolCallEnvelope,
} from "../../src/ui/services/mcpClient";

const SAMPLE_PROJECT: ProjectSummary = {
  id: "proj-1",
  name: "Kanban V2",
  slug: "kanban-v2",
  status: "active",
  workspacePath: "/tmp/kanban-v2",
  keyPrefix: "KB",
  projectRevision: 3,
  archivedAt: null,
};

const cleanupDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createMockClient(
  override?: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<unknown> | undefined,
) {
  const spy = vi.fn(
    async (name: string, args?: Record<string, unknown>): Promise<unknown> => {
      if (override) {
        const res = await override(name, args);
        if (res !== undefined) return res;
      }
      if (name === "project_list") {
        return {
          activeProjectId: SAMPLE_PROJECT.id,
          projects: [SAMPLE_PROJECT],
        };
      }
      if (name === "project_open") {
        return {
          project: SAMPLE_PROJECT,
          columns: [],
          gitSnapshot: null,
          counts: { tasks: 0, ideas: 0, blockedTasks: 0 },
          attention: {
            blockedTasks: [],
            awaitingReviewRuns: [],
            proposedMemoryCount: 0,
            proposedMemoryIds: [],
            openConflictCount: 0,
            openConflictIds: [],
            attentionInstructions: [],
          },
        };
      }
      if (name === "task_search") {
        return { total: 0, tasks: [] };
      }
      if (name === "idea_search") {
        return { total: 0, ideas: [] };
      }
      if (name === "timeline_query") {
        return { items: [], nextCursor: null };
      }
      if (name === "memory_list_themes") {
        return { themes: [] };
      }
      if (name === "memory_query") {
        return {
          detail: "index",
          items: [],
          openConflicts: [],
          totalMatched: 0,
          estimatedTokens: 0,
          truncated: false,
        };
      }
      if (name === "conversation_read") {
        if (args?.listThreads === true) {
          return { threads: [], instructions: [] };
        }
        return {
          conversation: null,
          total: 0,
          messages: [],
          instructions: [],
        };
      }
      if (name === "task_create") {
        return { task: { id: "task-1", title: args?.title ?? "New Task" } };
      }
      return {};
    },
  );

  const client: McpToolCaller = {
    getHostMode: () => "aux_pane",
    callTool: <TResult,>(
      name: string,
      args?: Record<string, unknown>,
    ): Promise<TResult> => spy(name, args) as Promise<TResult>,
  };

  return { client, spy };
}

describe("AppShell", () => {
  it("renders 4-tab navigation, real server metadata, and switches tabs", async () => {
    const user = userEvent.setup();
    const { client } = createMockClient();

    const view = render(<AppShell client={client} />);

    expect(await view.findByText(/Overview — Kanban V2/)).toBeInTheDocument();
    expect(view.getByText("KB · rev 3")).toBeInTheDocument();

    await user.click(view.getByRole("tab", { name: "Work" }));
    expect(
      await view.findByRole("button", { name: "Manage Columns" }),
    ).toBeInTheDocument();

    await user.click(view.getByRole("tab", { name: "Project Memory" }));
    expect(
      await view.findByRole("tab", { name: /Theme Explorer/i }),
    ).toBeInTheDocument();

    await user.click(view.getByRole("tab", { name: "Chat" }));
    expect(
      await view.findByRole("button", { name: "Project General" }),
    ).toBeInTheDocument();
  });

  it("opens Global Search and Quick Capture modals and calls registered task_create", async () => {
    const user = userEvent.setup();
    const { client, spy } = createMockClient();

    const view = render(<AppShell client={client} />);

    expect(await view.findByText(/Overview — Kanban V2/)).toBeInTheDocument();

    await user.click(view.getByRole("button", { name: /Search/i }));
    expect(
      view.getByRole("dialog", { name: "Global Search" }),
    ).toBeInTheDocument();
    await user.click(view.getByRole("button", { name: "Close" }));

    await user.click(view.getByRole("button", { name: "+ New" }));
    expect(
      view.getByRole("dialog", { name: "Quick Capture" }),
    ).toBeInTheDocument();
    await user.type(view.getByPlaceholderText("Task title..."), "Build M6-2");
    await user.click(view.getByRole("button", { name: "Create Task" }));

    expect(await view.findByText("Task captured")).toBeInTheDocument();
    const createCall = spy.mock.calls.find(
      ([toolName]) => toolName === "task_create",
    );
    expect(createCall).toBeDefined();
    expect(createCall?.[1]).toMatchObject({
      projectId: "proj-1",
      title: "Build M6-2",
    });
    expect(typeof createCall?.[1]?.idempotencyKey).toBe("string");
    expect(String(createCall?.[1]?.idempotencyKey)).toMatch(/^qc-/);
  });

  it("persists Quick Capture tasks against the real MCP server registry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanban-appshell-e2e-"));
    cleanupDirs.push(dir);
    const runtime = await createKanbanServerRuntime({
      dbPath: join(dir, "kanban-v2.db"),
    });
    const { project } = await runtime.projectService.createProject({
      slug: "real-proj",
      name: "Real Project",
      keyPrefix: "REAL",
      workspacePath: null,
    });
    const server = createKanbanMcpServer(runtime);
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    const sdkClient = new Client({
      name: "appshell-e2e-test",
      version: "1.0.0",
    });
    await sdkClient.connect(clientTransport);

    try {
      const tools = await sdkClient.listTools();
      expect(tools.tools.some((t) => t.name === "task_create")).toBe(true);

      const bridgeClient: McpToolCaller = {
        getHostMode: () => "aux_pane",
        callTool: async <TResult,>(
          name: string,
          args?: Record<string, unknown>,
        ): Promise<TResult> => {
          const result = await sdkClient.callTool({
            name,
            arguments: enrichUiToolArgs(name, args ?? {}),
          });
          return parseEnvelope<TResult>(result as ToolCallEnvelope);
        },
      };

      const user = userEvent.setup();
      const view = render(<AppShell client={bridgeClient} />);

      expect(
        await view.findByText(/Overview — Real Project/),
      ).toBeInTheDocument();
      const currentProject = runtime.projectService.getProject(project.id);
      expect(
        view.getByText(`REAL · rev ${currentProject.projectRevision}`),
      ).toBeInTheDocument();

      await user.click(view.getByRole("button", { name: "+ New" }));
      await user.type(
        view.getByPlaceholderText("Task title..."),
        "Persisted via MCP",
      );
      await user.click(view.getByRole("button", { name: "Create Task" }));

      expect(await view.findByText("Task captured")).toBeInTheDocument();

      const persisted = runtime.taskService.listTasks(project.id, {});
      expect(persisted).toHaveLength(1);
      expect(persisted[0]?.title).toBe("Persisted via MCP");
    } finally {
      await sdkClient.close();
      await server.close();
      runtime.close();
    }
  });

  it("prevents duplicate Quick Capture requests while submission is in flight", async () => {
    let resolveCreate!: (value: unknown) => void;
    const createPromise = new Promise((resolve) => {
      resolveCreate = resolve;
    });

    const { client, spy } = createMockClient((name) => {
      if (name === "task_create") return createPromise;
      return undefined;
    });

    const user = userEvent.setup();
    const view = render(<AppShell client={client} />);
    expect(await view.findByText(/Overview — Kanban V2/)).toBeInTheDocument();

    await user.click(view.getByRole("button", { name: "+ New" }));
    const input = view.getByPlaceholderText("Task title...");
    await user.type(input, "No duplicates");

    const submitBtn = view.getByRole("button", { name: "Create Task" });
    await user.click(submitBtn);

    expect(view.getByRole("button", { name: "Creating..." })).toBeDisabled();
    fireEvent.submit(input.closest("form")!);

    const taskCreateCalls = spy.mock.calls.filter(
      ([toolName]) => toolName === "task_create",
    );
    expect(taskCreateCalls).toHaveLength(1);

    resolveCreate({ task: { id: "task-1", title: "No duplicates" } });
    expect(await view.findByText("Task captured")).toBeInTheDocument();
  });

  it("traps keyboard focus inside modals and restores focus to opener on close", async () => {
    const user = userEvent.setup();
    const { client } = createMockClient();

    const view = render(<AppShell client={client} />);
    expect(await view.findByText(/Overview — Kanban V2/)).toBeInTheDocument();

    const searchTrigger = view.getByRole("button", { name: /Search/i });
    searchTrigger.focus();
    await user.click(searchTrigger);

    const dialog = view.getByRole("dialog", { name: "Global Search" });
    const closeBtn = view.getByRole("button", { name: "Close" });
    const searchInput = view.getByPlaceholderText(
      "Search tasks, ideas, memory...",
    );

    expect(dialog.contains(document.activeElement)).toBe(true);
    searchInput.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(searchInput);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(
        view.queryByRole("dialog", { name: "Global Search" }),
      ).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(searchTrigger);
  });

  it("replaces previous toast timer and clears timer on unmount", async () => {
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");
    const { client } = createMockClient((name) => {
      if (name === "task_create") {
        return Promise.reject(new Error("Validation failed"));
      }
      return undefined;
    });

    const user = userEvent.setup();
    const view = render(<AppShell client={client} />);
    expect(await view.findByText(/Overview — Kanban V2/)).toBeInTheDocument();

    await user.click(view.getByRole("button", { name: "+ New" }));
    await user.type(view.getByPlaceholderText("Task title..."), "First");
    await user.click(view.getByRole("button", { name: "Create Task" }));
    expect(await view.findByText("Validation failed")).toBeInTheDocument();

    await user.click(view.getByRole("button", { name: "Create Task" }));
    expect(clearTimeoutSpy).toHaveBeenCalled();

    const countBeforeUnmount = clearTimeoutSpy.mock.calls.length;
    view.unmount();
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(
      countBeforeUnmount,
    );
    clearTimeoutSpy.mockRestore();
  });
});
