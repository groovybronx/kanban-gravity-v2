import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AppShell } from "../../src/ui/app/AppShell";
import type {
  McpToolCaller,
  ProjectSummary,
} from "../../src/ui/services/mcpClient";

const SAMPLE_PROJECT: ProjectSummary = {
  id: "proj-1",
  name: "Kanban V2",
  slug: "kanban-v2",
  rootPath: "/tmp/kanban-v2",
  archived: false,
  supervisionMode: "assisted",
  projectRevision: 3,
};

function createMockClient() {
  const spy = vi.fn(
    async (name: string, _args?: Record<string, unknown>): Promise<unknown> => {
      if (name === "project_list") {
        return { projects: [SAMPLE_PROJECT] };
      }
      if (name === "project_open") {
        return { project: SAMPLE_PROJECT };
      }
      if (name === "ui_task_create") {
        return { task: { id: "task-1", title: "New Task" } };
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
  it("renders 4-tab navigation and switches tabs", async () => {
    const user = userEvent.setup();
    const { client } = createMockClient();

    const view = render(<AppShell client={client} />);

    expect(await view.findByText(/Overview — Kanban V2/)).toBeInTheDocument();

    await user.click(view.getByRole("tab", { name: "Work" }));
    expect(view.getByText(/Work — Kanban V2/)).toBeInTheDocument();

    await user.click(view.getByRole("tab", { name: "Project Memory" }));
    expect(view.getByText(/Project Memory — Kanban V2/)).toBeInTheDocument();

    await user.click(view.getByRole("tab", { name: "Chat" }));
    expect(view.getByText(/Chat — Kanban V2/)).toBeInTheDocument();
  });

  it("opens Global Search and Quick Capture modals", async () => {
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
    expect(spy).toHaveBeenCalledWith("ui_task_create", {
      projectId: "proj-1",
      title: "Build M6-2",
    });
  });
});
