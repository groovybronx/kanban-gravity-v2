import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import { createKanbanServerRuntime } from "../../src/server/mcp/runtime.js";
import { AppShell } from "../../src/ui/app/AppShell";
import { ProjectModal } from "../../src/ui/components/ProjectModal";
import {
  enrichUiToolArgs,
  KanbanUiError,
  parseEnvelope,
  type McpToolCaller,
  type ProjectSummary,
  type ToolCallEnvelope,
} from "../../src/ui/services/mcpClient";

const SAMPLE_PROJECT: ProjectSummary = {
  id: "proj-1",
  name: "Kanban V2",
  slug: "kanban-v2",
  description: "Existing project",
  status: "active",
  workspacePath: "/tmp/existing-workspace",
  keyPrefix: "KB",
  projectRevision: 2,
  archivedAt: null,
};

const cleanupDirs: string[] = [];

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createMockCaller(
  handler: (name: string, args?: Record<string, unknown>) => Promise<unknown>,
) {
  const spy = vi.fn(handler);
  const client: McpToolCaller = {
    callTool: async <TResult,>(
      name: string,
      args?: Record<string, unknown>,
    ): Promise<TResult> => (await spy(name, args)) as TResult,
    getHostMode: () => "aux_pane",
  };
  return { client, spy };
}

describe("ProjectModal & TU-3 Workspace Picker UI", () => {
  it("creates a project using a path selected from ui_pick_workspace", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn(async () => undefined);
    const { client, spy } = createMockCaller(async (name, args) => {
      if (name === "ui_pick_workspace") {
        return {
          supported: true,
          cancelled: false,
          fallbackRequired: false,
          path: "/tmp/picked-repo",
          reason: null,
        };
      }
      if (name === "ui_project_create") {
        return {
          project: {
            ...SAMPLE_PROJECT,
            id: "proj-new",
            name: typeof args?.name === "string" ? args.name : "",
            workspacePath:
              typeof args?.workspacePath === "string"
                ? args.workspacePath
                : null,
          },
          columns: [],
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    });

    const view = render(
      <ProjectModal
        mode="create"
        client={client}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    await user.type(view.getByLabelText("Project Name"), "Alpha Workspace");
    await user.clear(view.getByLabelText("Key Prefix"));
    await user.type(view.getByLabelText("Key Prefix"), "ALP");
    await user.click(view.getByRole("button", { name: "Browse Folder..." }));

    await waitFor(() => {
      expect(view.getByText("/tmp/picked-repo")).toBeInTheDocument();
    });

    await user.click(view.getByRole("button", { name: "Create Project" }));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith("ui_project_create", {
        name: "Alpha Workspace",
        keyPrefix: "ALP",
        description: undefined,
        workspacePath: "/tmp/picked-repo",
      });
    });
    expect(onSaved).toHaveBeenCalledWith("proj-new", "create");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("handles ui_pick_workspace { cancelled: true } silently without error and preserves existing path", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn(async () => undefined);
    const { client } = createMockCaller(async (name) => {
      if (name === "ui_pick_workspace") {
        return {
          supported: true,
          cancelled: true,
          fallbackRequired: false,
          path: null,
          reason: null,
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    });

    const view = render(
      <ProjectModal
        mode="settings"
        client={client}
        project={SAMPLE_PROJECT}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    expect(view.getByText("/tmp/existing-workspace")).toBeInTheDocument();
    await user.click(view.getByRole("button", { name: "Browse Folder..." }));

    await waitFor(() => {
      expect(
        view.getByRole("button", { name: "Browse Folder..." }),
      ).toBeEnabled();
    });

    expect(view.queryByRole("alert")).not.toBeInTheDocument();
    expect(view.queryByRole("status")).not.toBeInTheDocument();
    expect(view.getByText("/tmp/existing-workspace")).toBeInTheDocument();
  });

  it("automatically renders and focuses manual path input when ui_pick_workspace returns fallbackRequired", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn(async () => undefined);
    const { client, spy } = createMockCaller(async (name, args) => {
      if (name === "ui_pick_workspace") {
        return {
          supported: false,
          cancelled: false,
          fallbackRequired: true,
          path: null,
          reason: "ssh_remote_session",
        };
      }
      if (name === "ui_project_update") {
        return {
          project: {
            ...SAMPLE_PROJECT,
            workspacePath:
              typeof args?.workspacePath === "string"
                ? args.workspacePath
                : null,
          },
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    });

    const view = render(
      <ProjectModal
        mode="settings"
        client={client}
        project={SAMPLE_PROJECT}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    await user.click(view.getByRole("button", { name: "Browse Folder..." }));

    const manualInput = await view.findByLabelText("Workspace Path");
    expect(view.getByRole("status")).toHaveTextContent(/unavailable over SSH/i);
    await waitFor(() => {
      expect(document.activeElement).toBe(manualInput);
    });

    await user.clear(manualInput);
    await user.type(manualInput, "/srv/manual-repo");
    await user.click(view.getByRole("button", { name: "Save Settings" }));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith("ui_project_update", {
        projectId: "proj-1",
        name: "Kanban V2",
        description: "Existing project",
        workspacePath: "/srv/manual-repo",
      });
    });
    expect(onSaved).toHaveBeenCalledWith("proj-1", "settings");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("surfaces server-side directory validation errors inline without closing modal", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn(async () => undefined);
    const { client } = createMockCaller(async (name) => {
      if (name === "ui_project_update") {
        throw new KanbanUiError(
          "INVALID_INPUT",
          "Workspace path does not exist: /nonexistent/dir",
        );
      }
      throw new Error(`Unexpected tool ${name}`);
    });

    const view = render(
      <ProjectModal
        mode="settings"
        client={client}
        project={SAMPLE_PROJECT}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    await user.click(view.getByRole("button", { name: "Enter Path Manually" }));
    const manualInput = view.getByLabelText("Workspace Path");
    await user.clear(manualInput);
    await user.type(manualInput, "/nonexistent/dir");
    await user.click(view.getByRole("button", { name: "Save Settings" }));

    const alert = await view.findByRole("alert");
    expect(alert).toHaveTextContent("Workspace path does not exist");
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("creates and updates a project with real workspace validation through AppShell and InMemoryTransport", async () => {
    const user = userEvent.setup();
    const dir = mkdtempSync(join(tmpdir(), "kanban-m6-4-picker-"));
    const workspaceA = mkdtempSync(join(tmpdir(), "kanban-m6-4-ws-a-"));
    const workspaceB = mkdtempSync(join(tmpdir(), "kanban-m6-4-ws-b-"));
    cleanupDirs.push(dir, workspaceA, workspaceB);

    const runtime = await createKanbanServerRuntime({
      dbPath: join(dir, "kanban-v2.db"),
    });
    const mcpServer = createKanbanMcpServer(runtime);
    const mcpClient = new Client({ name: "m6-4-ui-test", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await mcpServer.connect(serverTransport);
    await mcpClient.connect(clientTransport);

    const caller: McpToolCaller = {
      callTool: async <TResult,>(
        name: string,
        args?: Record<string, unknown>,
      ): Promise<TResult> => {
        const res = await mcpClient.callTool({
          name,
          arguments: enrichUiToolArgs(name, args ?? {}),
        });
        return parseEnvelope<TResult>(res as unknown as ToolCallEnvelope);
      },
      getHostMode: () => "aux_pane",
    };

    try {
      const view = render(<AppShell client={caller} />);

      // Empty state should offer Create Project button
      const emptyCreateBtn = await view.findByRole("button", {
        name: "Create Project",
      });
      await user.click(emptyCreateBtn);

      await user.type(view.getByLabelText("Project Name"), "Release Project");
      await user.click(
        view.getByRole("button", { name: "Enter Path Manually" }),
      );
      await user.type(view.getByLabelText("Workspace Path"), workspaceA);
      await user.click(view.getByRole("button", { name: "Create Project" }));

      await waitFor(() => {
        expect(view.getByLabelText("Active project")).toHaveTextContent(
          "Release Project",
        );
      });

      // Open Project Settings and update workspace to workspaceB
      await user.click(view.getByRole("button", { name: "Settings" }));
      await user.click(
        view.getByRole("button", { name: "Enter Path Manually" }),
      );
      const pathInput = view.getByLabelText("Workspace Path");
      await user.clear(pathInput);
      await user.type(pathInput, workspaceB);
      await user.click(view.getByRole("button", { name: "Save Settings" }));

      await waitFor(() => {
        expect(view.getByText("Project settings saved")).toBeInTheDocument();
      });

      // Verify persisted via project_list
      const listed = await caller.callTool<{
        readonly projects: ReadonlyArray<ProjectSummary>;
      }>("project_list", { includeArchived: false });
      expect(listed.projects[0]?.workspacePath).toBe(workspaceB);
    } finally {
      await mcpClient.close();
      await mcpServer.close();
      runtime.close();
    }
  });

  it("enforces canonical KeyPrefixSchema regex (1-8 uppercase alphanumeric starting with A-Z)", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn(async () => undefined);
    const { client, spy } = createMockCaller(async (name) => {
      if (name === "ui_project_create") {
        return { project: { ...SAMPLE_PROJECT, keyPrefix: "A" } };
      }
      throw new Error(`Unexpected tool ${name}`);
    });

    const view = render(
      <ProjectModal
        mode="create"
        client={client}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    const nameInput = view.getByLabelText("Project Name");
    const prefixInput = view.getByLabelText("Key Prefix");
    await user.type(nameInput, "Alpha");

    // Reject leading digit
    await user.clear(prefixInput);
    await user.type(prefixInput, "1AB");
    await user.click(view.getByRole("button", { name: "Create Project" }));
    expect(view.getByRole("alert")).toHaveTextContent(
      /1 to 8 uppercase letters or digits starting with A-Z/i,
    );
    expect(spy).not.toHaveBeenCalled();

    // Accept single uppercase letter (minLength 1)
    await user.clear(prefixInput);
    await user.type(prefixInput, "A");
    await user.click(view.getByRole("button", { name: "Create Project" }));
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith("ui_project_create", {
        name: "Alpha",
        keyPrefix: "A",
        description: undefined,
        workspacePath: null,
      });
    });
  });
});
