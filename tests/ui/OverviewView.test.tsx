import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { OverviewView } from "../../src/ui/components/OverviewView";
import type {
  ProjectOverviewData,
  Task,
  TimelineEvent,
} from "../../src/ui/services/domainTypes";
import type {
  McpToolCaller,
  ProjectSummary,
} from "../../src/ui/services/mcpClient";

const PROJECT: ProjectSummary = {
  id: "proj-1",
  slug: "kanban-v2",
  name: "Kanban V2",
  status: "active",
  workspacePath: "/repo/kanban-v2",
  keyPrefix: "KB",
  projectRevision: 5,
  archivedAt: null,
};

const OVERVIEW_DATA: ProjectOverviewData = {
  project: PROJECT,
  columns: [],
  gitSnapshot: {
    workspacePath: "/repo/kanban-v2",
    workspaceAccessible: true,
    isGitRepo: true,
    branch: "feat/m6-2",
    headSha: "abcdef1234567890",
    error: null,
  },
  counts: { tasks: 4, ideas: 2, blockedTasks: 1 },
  attention: {
    blockedTasks: [
      {
        id: "task-1",
        title: "Fix auth race",
        blockerReason: "Waiting on spec",
      },
    ],
    awaitingReviewRuns: [
      {
        id: "run-1",
        taskId: "task-2",
        sessionId: "sess-1",
        updatedAt: "2026-12-15T20:00:00Z",
      },
    ],
    proposedMemoryCount: 2,
    proposedMemoryIds: ["mem-1", "mem-2"],
    openConflictCount: 1,
    openConflictIds: ["mem-3"],
    attentionInstructions: [
      {
        id: "inst-1",
        projectId: "proj-1",
        conversationId: "conv-1",
        taskId: null,
        sessionId: null,
        content: "Run migration check",
        state: "delivery_unknown",
        attemptCount: 1,
        lastError: "Transport reset",
        updatedAt: "2026-12-15T20:01:00Z",
      },
    ],
  },
};

const TASKS: ReadonlyArray<Task> = [
  {
    id: "task-1",
    projectId: "proj-1",
    columnId: "col-active",
    stageRole: "active",
    sortOrder: 0,
    title: "Fix auth race",
    description: "",
    acceptanceCriteria: "",
    priority: "high",
    tags: [],
    linkedFiles: [],
    assignee: null,
    dueDate: null,
    blocked: true,
    blockerReason: "Waiting on spec",
    legacyColumnTitle: null,
    legacyColumnRole: null,
    checklist: [],
    createdAt: "2026-12-15T19:00:00Z",
    updatedAt: "2026-12-15T19:00:00Z",
    archivedAt: null,
  },
  {
    id: "task-2",
    projectId: "proj-1",
    columnId: "col-done",
    stageRole: "done",
    sortOrder: 0,
    title: "Ship M6-1",
    description: "",
    acceptanceCriteria: "",
    priority: "medium",
    tags: [],
    linkedFiles: [],
    assignee: null,
    dueDate: null,
    blocked: false,
    blockerReason: null,
    legacyColumnTitle: null,
    legacyColumnRole: null,
    checklist: [],
    createdAt: "2026-12-15T18:00:00Z",
    updatedAt: "2026-12-15T18:00:00Z",
    archivedAt: null,
  },
];

const PAGE_1_EVENTS: ReadonlyArray<TimelineEvent> = [
  {
    id: "evt-1",
    projectId: "proj-1",
    category: "task",
    eventType: "task.created",
    significance: "milestone",
    actorType: "human",
    actorId: "human",
    summary: "Created Fix auth race",
    entityType: "task",
    entityId: "task-1",
    createdAt: "2026-12-15T20:10:00Z",
  },
];

const PAGE_2_EVENTS: ReadonlyArray<TimelineEvent> = [
  {
    id: "evt-2",
    projectId: "proj-1",
    category: "git",
    eventType: "git.snapshot",
    significance: "normal",
    actorType: "system",
    actorId: "system",
    summary: "Synced git branch feat/m6-2",
    entityType: "project",
    entityId: "proj-1",
    createdAt: "2026-12-15T20:05:00Z",
  },
];

describe("OverviewView", () => {
  it("renders telemetry card, Git status, Attention Queue deep-links, and paginated/filtered timeline", async () => {
    const spy = vi.fn(
      async (
        name: string,
        args?: Record<string, unknown>,
      ): Promise<unknown> => {
        if (name === "project_open") return OVERVIEW_DATA;
        if (name === "task_search")
          return { total: TASKS.length, tasks: TASKS };
        if (name === "timeline_query") {
          if (args?.cursor) {
            return { items: PAGE_2_EVENTS, nextCursor: null };
          }
          return {
            items: PAGE_1_EVENTS,
            nextCursor: { createdAt: "2026-12-15T20:10:00Z", id: "evt-1" },
          };
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        spy(name, args) as Promise<T>,
    };

    const onOpenTask = vi.fn();
    const onNavigateTab = vi.fn();
    const user = userEvent.setup();

    const view = render(
      <OverviewView
        client={client}
        project={PROJECT}
        onOpenTask={onOpenTask}
        onNavigateTab={onNavigateTab}
      />,
    );

    expect(
      await view.findByText("git:feat/m6-2 @ abcdef1"),
    ).toBeInTheDocument();
    expect(view.getByText("Fix auth race")).toBeInTheDocument();
    expect(view.getByText("Created Fix auth race")).toBeInTheDocument();

    // Deep-links for implemented Work views
    await user.click(view.getByRole("button", { name: "Inspect" }));
    expect(onOpenTask).toHaveBeenCalledWith("task-1", "details");

    await user.click(view.getByRole("button", { name: "Review Run" }));
    expect(onOpenTask).toHaveBeenCalledWith("task-2", "history");

    // Memory and Chat attention items now navigate directly to their tabs (P1-3)
    const reviewButtons = view.getAllByRole("button", {
      name: "Review Memory",
    });
    expect(reviewButtons).toHaveLength(2);
    await user.click(reviewButtons[0]!);
    expect(onNavigateTab).toHaveBeenCalledWith("memory");
    await user.click(view.getByRole("button", { name: "Open Chat" }));
    expect(onNavigateTab).toHaveBeenCalledWith("chat");

    // Cursor pagination
    await user.click(view.getByRole("button", { name: "Load more" }));
    expect(
      await view.findByText("Synced git branch feat/m6-2"),
    ).toBeInTheDocument();

    // Timeline filter triggers filtered query
    await user.selectOptions(
      view.getByLabelText("Filter significance"),
      "milestone",
    );
    expect(spy).toHaveBeenCalledWith(
      "timeline_query",
      expect.objectContaining({
        projectId: "proj-1",
        significance: "milestone",
      }),
    );
  });

  it("uses server-side stageRole totals above 200 tasks and handles attention unavailable state", async () => {
    let failProjectOpen = false;
    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      callTool: async <T,>(
        name: string,
        args?: Record<string, unknown>,
      ): Promise<T> => {
        if (name === "project_open") {
          if (failProjectOpen) {
            throw new Error("DB locked");
          }
          return {
            ...OVERVIEW_DATA,
            counts: { tasks: 300, ideas: 2, blockedTasks: 0 },
          } as T;
        }
        if (name === "task_search") {
          const role = args?.stageRole as string;
          const totals: Record<string, number> = {
            backlog: 100,
            active: 120,
            review: 30,
            done: 50,
          };
          return { total: totals[role] ?? 0, tasks: [] } as T;
        }
        if (name === "timeline_query") {
          return { items: [], nextCursor: null } as T;
        }
        return {} as T;
      },
    };

    const view = render(
      <OverviewView
        client={client}
        project={PROJECT}
        onOpenTask={vi.fn()}
        onNavigateTab={vi.fn()}
      />,
    );

    expect(await view.findByText("backlog: 100")).toBeInTheDocument();
    expect(view.getByText("active: 120")).toBeInTheDocument();
    expect(view.getByText("done: 50")).toBeInTheDocument();

    failProjectOpen = true;
    view.rerender(
      <OverviewView
        client={client}
        project={{ ...PROJECT, projectRevision: PROJECT.projectRevision + 1 }}
        onOpenTask={vi.fn()}
        onNavigateTab={vi.fn()}
      />,
    );

    expect(
      await view.findByText(/Attention queue unavailable: DB locked/),
    ).toBeInTheDocument();
    expect(
      view.queryByText(/All clear — no items need attention/),
    ).not.toBeInTheDocument();
  });

  it("keeps loaded timeline rows on append error with retry and invalidates cursor on filter change", async () => {
    let failAppend = true;
    let resolveFilteredPage: ((val: unknown) => void) | null = null;
    const spy = vi.fn(
      async (
        name: string,
        args?: Record<string, unknown>,
      ): Promise<unknown> => {
        if (name === "project_open") return OVERVIEW_DATA;
        if (name === "task_search") return { total: 0, tasks: [] };
        if (name === "timeline_query") {
          if (args?.significance === "milestone") {
            return new Promise((resolve) => {
              resolveFilteredPage = resolve;
            });
          }
          if (args?.cursor) {
            if (failAppend) {
              throw new Error("Network timeout");
            }
            return { items: PAGE_2_EVENTS, nextCursor: null };
          }
          return {
            items: PAGE_1_EVENTS,
            nextCursor: { createdAt: "2026-12-15T20:10:00Z", id: "evt-1" },
          };
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        spy(name, args) as Promise<T>,
    };

    const user = userEvent.setup();
    const view = render(
      <OverviewView
        client={client}
        project={PROJECT}
        onOpenTask={vi.fn()}
        onNavigateTab={vi.fn()}
      />,
    );

    expect(await view.findByText("Created Fix auth race")).toBeInTheDocument();
    await user.click(view.getByRole("button", { name: "Load more" }));

    expect(await view.findByText("Network timeout")).toBeInTheDocument();
    expect(view.getByText("Created Fix auth race")).toBeInTheDocument();

    failAppend = false;
    await user.click(view.getByRole("button", { name: "Retry" }));
    expect(
      await view.findByText("Synced git branch feat/m6-2"),
    ).toBeInTheDocument();

    // Change filter while response is held pending -> Load more button must not be active with stale cursor
    await user.selectOptions(
      view.getByLabelText("Filter significance"),
      "milestone",
    );
    expect(
      view.queryByRole("button", { name: "Load more" }),
    ).not.toBeInTheDocument();

    (resolveFilteredPage as ((val: unknown) => void) | null)?.({
      items: PAGE_1_EVENTS,
      nextCursor: null,
    });
    expect(await view.findByText("Created Fix auth race")).toBeInTheDocument();
  });
});
