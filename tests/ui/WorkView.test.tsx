import { fireEvent, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WorkView } from "../../src/ui/components/WorkView";
import type {
  Idea,
  ProjectOverviewData,
  Task,
  TaskDetailData,
  WorkflowColumn,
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
  projectRevision: 4,
  archivedAt: null,
};

const COLUMNS: ReadonlyArray<WorkflowColumn> = [
  {
    id: "col-backlog",
    projectId: "proj-1",
    title: "Backlog",
    role: "backlog",
    color: "#64748b",
    sortOrder: 0,
    wipLimit: null,
    action: null,
  },
  {
    id: "col-active",
    projectId: "proj-1",
    title: "In Progress",
    role: "active",
    color: "#4f8bff",
    sortOrder: 1,
    wipLimit: 1,
    action: {
      type: "shell_command",
      command: "npm test",
    },
  },
  {
    id: "col-done",
    projectId: "proj-1",
    title: "Done",
    role: "done",
    color: "#2dd4bf",
    sortOrder: 2,
    wipLimit: null,
    action: null,
  },
];

const TASKS: ReadonlyArray<Task> = [
  {
    id: "task-1",
    projectId: "proj-1",
    columnId: "col-active",
    stageRole: "active",
    sortOrder: 0,
    title: "Build Board",
    description: "Implement lanes and list",
    acceptanceCriteria: "All tests green",
    priority: "high",
    tags: ["ui"],
    linkedFiles: ["src/ui/components/WorkView.tsx"],
    assignee: null,
    dueDate: null,
    blocked: false,
    blockerReason: null,
    legacyColumnTitle: null,
    legacyColumnRole: null,
    checklist: [
      {
        id: "chk-1",
        projectId: "proj-1",
        taskId: "task-1",
        text: "Wire keyboard move",
        done: false,
        sortOrder: 0,
      },
    ],
    createdAt: "2026-12-15T19:00:00Z",
    updatedAt: "2026-12-15T19:00:00Z",
    archivedAt: null,
  },
  {
    id: "task-2",
    projectId: "proj-1",
    columnId: "col-active",
    stageRole: "active",
    sortOrder: 1,
    title: "Wire POD-02",
    description: "",
    acceptanceCriteria: "",
    priority: "critical",
    tags: [],
    linkedFiles: [],
    assignee: null,
    dueDate: null,
    blocked: true,
    blockerReason: "Need modal",
    legacyColumnTitle: null,
    legacyColumnRole: null,
    checklist: [],
    createdAt: "2026-12-15T19:05:00Z",
    updatedAt: "2026-12-15T19:05:00Z",
    archivedAt: null,
  },
];

const IDEAS: ReadonlyArray<Idea> = [
  {
    id: "idea-1",
    projectId: "proj-1",
    title: "Keyboard shortcuts overlay",
    summary: "Quick reference for board navigation",
    explorationNotes: "Check conflict with browser shortcuts",
    status: "exploring",
    priority: "medium",
    tags: ["ux"],
    pinned: true,
    createdAt: "2026-12-15T18:00:00Z",
    updatedAt: "2026-12-15T18:00:00Z",
    archivedAt: null,
  },
];

const TASK_DETAIL: TaskDetailData = {
  task: TASKS[0]!,
  stageRole: "active",
  checklist: TASKS[0]!.checklist,
  entityLinks: [],
  activeRun: null,
  runs: [
    {
      id: "run-9",
      projectId: "proj-1",
      sessionId: "sess-1",
      taskId: "task-1",
      status: "awaiting_review",
      startedAt: "2026-12-15T19:10:00Z",
      lastActivityAt: "2026-12-15T19:15:00Z",
      completedAt: null,
      summary: "Board implementation complete",
      result: null,
      error: null,
      blockerReason: null,
      touchedFiles: ["src/ui/components/WorkView.tsx"],
      gitBranch: "feat/m6-2",
      gitCommitSha: null,
    },
  ],
  latestCheckpoint: {
    id: "cp-1",
    projectId: "proj-1",
    sessionId: "sess-1",
    taskId: "task-1",
    runId: "run-9",
    objective: "Implement WorkView",
    currentState: "Tests written",
    nextAction: "Run CI",
    freshness: "fresh",
    stalenessReasons: [],
    gitBranch: "feat/m6-2",
    gitHeadSha: "abcdef1",
    createdAt: "2026-12-15T19:15:00Z",
  },
  gitLinks: [],
};

function createWorkClient() {
  const spy = vi.fn(
    async (name: string, _args?: Record<string, unknown>): Promise<unknown> => {
      if (name === "project_open") {
        const data: ProjectOverviewData = {
          project: PROJECT,
          columns: COLUMNS,
          gitSnapshot: null,
          counts: { tasks: TASKS.length, ideas: IDEAS.length, blockedTasks: 1 },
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
        return data;
      }
      if (name === "task_search") return { total: TASKS.length, tasks: TASKS };
      if (name === "idea_search") return { total: IDEAS.length, ideas: IDEAS };
      if (name === "task_get") return TASK_DETAIL;
      if (name === "timeline_query") {
        return {
          items: [
            {
              id: "evt-task-1",
              projectId: "proj-1",
              category: "task",
              eventType: "TaskMoved",
              significance: "normal",
              actorType: "human",
              actorId: "human",
              summary: "Moved task to In Progress",
              entityType: "task",
              entityId: "task-1",
              createdAt: "2026-12-15T19:05:00Z",
            },
          ],
          nextCursor: null,
        };
      }
      if (name === "ui_workflow_save_columns") return { columns: COLUMNS };
      if (name === "ui_run_shell_action") {
        return {
          ok: true,
          command: "npm test",
          exitCode: 0,
          timedOut: false,
          durationMs: 120,
          stdout: "All tests passed",
          stderr: "",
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

  return { client, spy };
}

describe("WorkView", () => {
  it("renders WIP warning, toggles Lanes/List, and uses keyboard ArrowLeft/ArrowRight for task_move and ui_task_complete", async () => {
    const { client, spy } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    expect(
      await view.findByText("WIP limit exceeded (2/1)"),
    ).toBeInTheDocument();

    const card = view.getByRole("button", { name: "Task Build Board" });
    card.focus();
    // Move left (In Progress -> Backlog): uses task_move
    fireEvent.keyDown(card, { key: "ArrowLeft" });
    expect(spy).toHaveBeenCalledWith("task_move", {
      projectId: "proj-1",
      taskId: "task-1",
      targetColumnId: "col-backlog",
    });

    // Move right (In Progress -> Done): task-1 has 1 unchecked checklist item,
    // so IncompleteChecklistModal prompts before calling ui_task_complete.
    fireEvent.keyDown(card, { key: "ArrowRight" });
    const warnDialog = await view.findByRole("dialog", {
      name: "Incomplete checklist warning",
    });
    expect(
      within(warnDialog).getByText(/Incomplete Checklist \(1 remaining\)/),
    ).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalledWith("ui_task_complete", expect.anything());
    await user.click(
      within(warnDialog).getByRole("button", { name: "Complete Anyway" }),
    );
    expect(spy).toHaveBeenCalledWith("ui_task_complete", {
      projectId: "proj-1",
      taskId: "task-1",
      targetColumnId: "col-done",
    });

    // Switch to List view
    await user.click(view.getByRole("button", { name: "List" }));
    expect(view.getByRole("table", { name: "Tasks List" })).toBeInTheDocument();
  });

  it("enforces POD-02 mandatory reassignment on active column deletion and POD-03 role-change confirmation", async () => {
    const { client, spy } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    await view.findByText("Build Board");
    await user.click(view.getByRole("button", { name: "Manage Columns" }));

    const dialog = view.getByRole("dialog", {
      name: "Manage Workflow Columns",
    });

    // Delete "In Progress" which has 2 active tasks -> Save must be disabled until reassignToColumnId is chosen
    await user.click(
      within(dialog).getByRole("button", { name: "Delete In Progress" }),
    );
    const saveBtn = within(dialog).getByRole("button", {
      name: "Save Columns",
    });
    expect(saveBtn).toBeDisabled();

    await user.selectOptions(
      within(dialog).getByLabelText("Reassign active tasks to"),
      "col-backlog",
    );
    // Deleting the only active column leaves the workflow invalid until an active column exists
    expect(saveBtn).toBeDisabled();
    expect(
      within(dialog).getByText(
        /Workflow requires at least one column for each role: active/,
      ),
    ).toBeInTheDocument();

    // Add an active column so the final workflow has backlog, active, and done
    await user.click(
      within(dialog).getByRole("button", { name: "+ Add Column" }),
    );
    expect(saveBtn).toBeEnabled();

    // Change Backlog role to review -> missing backlog role + POD-03 confirmation
    await user.selectOptions(
      within(dialog).getByLabelText("Column 1 role"),
      "review",
    );
    expect(saveBtn).toBeDisabled();
    expect(
      within(dialog).getByText(/Every task in this column will acquire/),
    ).toBeInTheDocument();

    await user.click(
      within(dialog).getByLabelText(
        /Confirm role change from backlog to review/,
      ),
    );
    // Still disabled because backlog role is missing; set new column (Column 3) to backlog and add another active column
    await user.selectOptions(
      within(dialog).getByLabelText("Column 3 role"),
      "backlog",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "+ Add Column" }),
    );
    expect(saveBtn).toBeEnabled();

    await user.click(saveBtn);
    expect(spy).toHaveBeenCalledWith(
      "ui_workflow_save_columns",
      expect.objectContaining({
        projectId: "proj-1",
        deleteColumnIds: ["col-active"],
        reassignToColumnId: "col-backlog",
      }),
    );
  });

  it("opens TaskDetailDrawer with History & Agent controls (ui_run_approve and ui_run_shell_action)", async () => {
    const { client, spy } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    const card = await view.findByRole("button", { name: "Task Build Board" });
    await user.click(card);

    const drawer = await view.findByRole("dialog", { name: "Task Details" });
    await user.click(
      within(drawer).getByRole("tab", { name: "History & Agent" }),
    );

    expect(
      await within(drawer).findByText("Implement WorkView"),
    ).toBeInTheDocument();

    await user.click(
      within(drawer).getByRole("button", { name: "Run Shell Action" }),
    );
    expect(spy).toHaveBeenCalledWith("ui_run_shell_action", {
      projectId: "proj-1",
      taskId: "task-1",
    });
    expect(
      await within(drawer).findByText("All tests passed"),
    ).toBeInTheDocument();

    await user.click(
      within(drawer).getByRole("button", { name: "Approve Run" }),
    );
    expect(spy).toHaveBeenCalledWith("ui_run_approve", {
      projectId: "proj-1",
      runId: "run-9",
      allowDone: false,
    });
  });

  it("supports Ideas Library capture and one-click idea_promote", async () => {
    const { client, spy } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    await view.findByText("Build Board");
    await user.click(view.getByRole("button", { name: /Ideas/i }));

    expect(
      await view.findByText("Keyboard shortcuts overlay"),
    ).toBeInTheDocument();

    await user.type(
      view.getByPlaceholderText("Capture a new idea..."),
      "Add theme presets",
    );
    await user.click(view.getByRole("button", { name: "+ Capture Idea" }));
    expect(spy).toHaveBeenCalledWith("idea_capture", {
      projectId: "proj-1",
      title: "Add theme presets",
    });

    await user.click(view.getByRole("button", { name: "Promote" }));
    expect(spy).toHaveBeenCalledWith(
      "idea_promote",
      expect.objectContaining({
        projectId: "proj-1",
        ideaId: "idea-1",
        targetColumnId: "col-backlog",
      }),
    );
    const promoteCall = spy.mock.calls.find(
      ([name]) => name === "idea_promote",
    );
    const promotePayload = promoteCall?.[1] as
      { readonly tasks?: ReadonlyArray<Record<string, unknown>> } | undefined;
    expect(promotePayload?.tasks?.[0]).not.toHaveProperty("columnId");
  });

  it("requires explicit confirmation before deleting a task and preserves unsaved edits during checklist updates", async () => {
    const { client, spy } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    const card = await view.findByRole("button", { name: /Build Board/ });
    await user.click(card);

    const dialog = await view.findByRole("dialog", { name: "Task Details" });
    await within(dialog).findByDisplayValue("Build Board");

    // Edit title without saving, then add a checklist item -> unsaved title must remain
    const titleInput = within(dialog).getByLabelText("Title");
    await user.clear(titleInput);
    await user.type(titleInput, "Unsaved Board Title");

    await user.type(
      within(dialog).getByPlaceholderText("Add checklist item..."),
      "Check focus trap",
    );
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(within(dialog).getByLabelText("Title")).toHaveValue(
      "Unsaved Board Title",
    );

    // Blank blocker reason shows inline error and does not call task_update
    const callsBeforeSave = spy.mock.calls.length;
    await user.click(within(dialog).getByLabelText("Blocked"));
    await user.click(
      within(dialog).getByRole("button", { name: "Save Changes" }),
    );
    expect(
      within(dialog).getByText(/non-empty blocker reason is required/i),
    ).toBeInTheDocument();
    expect(spy.mock.calls.length).toBe(callsBeforeSave);

    // Delete requires confirmation
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(
      within(dialog).getByRole("alertdialog", {
        name: "Confirm task deletion",
      }),
    ).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalledWith("ui_task_delete", expect.anything());

    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Delete" }),
    );
    expect(spy).toHaveBeenCalledWith("ui_task_delete", {
      projectId: "proj-1",
      taskId: "task-1",
    });
  });

  it("renders task lifecycle history from timeline_query and supports Escape/inert modal focus", async () => {
    const { client } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    const card = await view.findByRole("button", { name: /Build Board/ });
    card.focus();
    await user.click(card);

    const dialog = await view.findByRole("dialog", { name: "Task Details" });
    await within(dialog).findByDisplayValue("Build Board");

    await user.click(
      within(dialog).getByRole("tab", { name: "History & Agent" }),
    );
    expect(
      await within(dialog).findByText("Moved task to In Progress"),
    ).toBeInTheDocument();

    // Pressing Escape closes the drawer and restores focus to the opener card
    await user.keyboard("{Escape}");
    expect(
      view.queryByRole("dialog", { name: "Task Details" }),
    ).not.toBeInTheDocument();
    expect(card).toHaveFocus();
  });

  it("supports Archived tasks mode in WorkView and IdeaDetailDrawer status/archive rules", async () => {
    const archivedTask: Task = {
      ...TASKS[0]!,
      id: "task-arch",
      title: "Archived Legacy Task",
      archivedAt: "2026-12-14T10:00:00Z",
    };
    const archivedIdea: Idea = {
      ...IDEAS[0]!,
      id: "idea-arch",
      title: "Archived Idea",
      status: "archived",
      archivedAt: "2026-12-14T10:00:00Z",
    };

    const spy = vi.fn(
      async (
        name: string,
        args?: Record<string, unknown>,
      ): Promise<unknown> => {
        if (name === "project_open") {
          return {
            project: PROJECT,
            columns: COLUMNS,
            gitSnapshot: null,
            counts: {
              tasks: TASKS.length,
              ideas: IDEAS.length,
              blockedTasks: 0,
            },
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
          if (args?.includeArchived) {
            return { total: 2, tasks: [...TASKS, archivedTask] };
          }
          return { total: TASKS.length, tasks: TASKS };
        }
        if (name === "idea_search") {
          if (args?.status === "archived") {
            return { total: 1, ideas: [archivedIdea] };
          }
          return { total: IDEAS.length, ideas: IDEAS };
        }
        if (name === "task_get") {
          return { ...TASK_DETAIL, task: archivedTask };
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
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    await view.findByText("Build Board");
    await user.click(view.getByRole("button", { name: "Archived" }));
    expect(await view.findByText("Archived Legacy Task")).toBeInTheDocument();

    // Open archived task drawer and verify Restore is available
    await user.click(view.getByText("Archived Legacy Task"));
    const taskDialog = await view.findByRole("dialog", {
      name: "Task Details",
    });
    expect(
      await within(taskDialog).findByRole("button", { name: "Restore" }),
    ).toBeInTheDocument();
    await user.click(within(taskDialog).getByRole("button", { name: "Close" }));

    // Check Ideas -> Archived idea disables promotion
    await user.click(view.getByRole("button", { name: /Ideas/i }));
    await user.click(view.getByRole("button", { name: "Archived" }));
    expect(await view.findByText("Archived Idea")).toBeInTheDocument();
    await user.click(view.getByRole("button", { name: "Inspect" }));
    const ideaDialog = await view.findByRole("dialog", {
      name: "Idea Details",
    });
    expect(
      within(ideaDialog).getByText(
        /Restore this archived idea before promoting it to a task/,
      ),
    ).toBeInTheDocument();
    expect(
      within(ideaDialog).queryByRole("button", { name: "Promote Idea" }),
    ).not.toBeInTheDocument();
  });

  it("supports drag-and-drop between lanes, key ID badges, and Ideas tag/pinned filters (Lot 3)", async () => {
    const { client, spy } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    const card = await view.findByRole("button", { name: "Task Build Board" });
    // KBVT-16: Key ID badge is rendered on the Board card
    expect(view.getByTestId("entity-key-task-1")).toHaveTextContent("task-1");

    // KBVT-10: Drag-and-drop card from In Progress to Backlog lane
    const backlogLane = view.getByRole("region", { name: "Column Backlog" });
    const dataStore: Record<string, string> = {};
    const dataTransfer = {
      effectAllowed: "none",
      dropEffect: "none",
      setData: (type: string, value: string) => {
        dataStore[type] = value;
      },
      getData: (type: string) => dataStore[type] ?? "",
    };

    fireEvent.dragStart(card, { dataTransfer });
    expect(card.className).toContain("dragging");
    fireEvent.dragEnter(backlogLane, { dataTransfer });
    fireEvent.dragOver(backlogLane, { dataTransfer });
    expect(backlogLane.className).toContain("drop-target");
    fireEvent.drop(backlogLane, { dataTransfer });
    expect(backlogLane.className).not.toContain("drop-target");
    expect(spy).toHaveBeenCalledWith("task_move", {
      projectId: "proj-1",
      taskId: "task-1",
      targetColumnId: "col-backlog",
    });

    // KBVT-12: Cancelling incomplete checklist warning does NOT call ui_task_complete
    const doneLane = view.getByRole("region", { name: "Column Done" });
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.drop(doneLane, { dataTransfer });
    const warnDialog = await view.findByRole("dialog", {
      name: "Incomplete checklist warning",
    });
    await user.click(
      within(warnDialog).getByRole("button", { name: "Cancel" }),
    );
    expect(spy).not.toHaveBeenCalledWith("ui_task_complete", expect.anything());

    // KBVT-12: Task with empty checklist completes directly without warning modal
    const task2Card = view.getByRole("button", { name: "Task Wire POD-02" });
    fireEvent.dragStart(task2Card, { dataTransfer });
    fireEvent.drop(doneLane, { dataTransfer });
    expect(
      view.queryByRole("dialog", { name: "Incomplete checklist warning" }),
    ).not.toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith("ui_task_complete", {
      projectId: "proj-1",
      taskId: "task-2",
      targetColumnId: "col-done",
    });

    // KBVT-17: Ideas view tag + pinnedOnly filters wire through to idea_search
    await user.click(view.getByRole("button", { name: /Ideas/i }));
    expect(await view.findByTestId("entity-key-idea-1")).toHaveTextContent(
      "idea-1",
    );

    await user.click(view.getByRole("button", { name: "Pinned only" }));
    expect(spy).toHaveBeenCalledWith(
      "idea_search",
      expect.objectContaining({
        projectId: "proj-1",
        pinnedOnly: true,
      }),
    );

    const tagInput = view.getByLabelText("Filter ideas by tag");
    await user.type(tagInput, "ui");
    expect(spy).toHaveBeenCalledWith(
      "idea_search",
      expect.objectContaining({
        projectId: "proj-1",
        pinnedOnly: true,
        tag: "ui",
      }),
    );
  });

  it("routes reopening a Done task through ui_task_complete(action='reopen') (KBVT-11)", async () => {
    const doneTask: Task = {
      ...TASKS[1]!,
      id: "task-done",
      columnId: "col-done",
      stageRole: "done",
      title: "Shipped Feature",
    };
    const spy = vi.fn(
      async (
        name: string,
        _args?: Record<string, unknown>,
      ): Promise<unknown> => {
        if (name === "project_open") {
          return {
            project: PROJECT,
            columns: COLUMNS,
            counts: { tasks: 1, ideas: 0, blockedTasks: 0 },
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
          return { total: 1, tasks: [doneTask] };
        }
        if (name === "idea_search") {
          return { total: 0, ideas: [] };
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        spy(name, args) as Promise<T>,
    };

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    const doneCard = await view.findByRole("button", {
      name: "Task Shipped Feature",
    });
    const activeLane = view.getByRole("region", { name: "Column In Progress" });
    const dataStore: Record<string, string> = {};
    const dataTransfer = {
      effectAllowed: "none",
      dropEffect: "none",
      setData: (type: string, value: string) => {
        dataStore[type] = value;
      },
      getData: (type: string) => dataStore[type] ?? "",
    };

    fireEvent.dragStart(doneCard, { dataTransfer });
    fireEvent.drop(activeLane, { dataTransfer });

    expect(spy).toHaveBeenCalledWith("ui_task_complete", {
      projectId: "proj-1",
      taskId: "task-done",
      targetColumnId: "col-active",
      action: "reopen",
    });
  });

  it("populates History & Agent with Latest Checkpoint and Execution Runs for a task-bound session (KBG-34)", async () => {
    const { client } = createWorkClient();
    const user = userEvent.setup();

    const view = render(
      <WorkView
        client={client}
        project={PROJECT}
        onProjectMutated={vi.fn(async () => undefined)}
        onNotify={vi.fn()}
      />,
    );

    const card = await view.findByRole("button", { name: "Task Build Board" });
    await user.click(card);

    const drawer = await view.findByRole("dialog", { name: "Task Details" });
    await user.click(
      within(drawer).getByRole("tab", { name: "History & Agent" }),
    );

    expect(
      await within(drawer).findByText("Implement WorkView"),
    ).toBeInTheDocument();
    expect(within(drawer).getByText("Run CI")).toBeInTheDocument();
    expect(within(drawer).getByText("freshness: fresh")).toBeInTheDocument();
    expect(within(drawer).getByText("run-9")).toBeInTheDocument();
    expect(within(drawer).getByText("awaiting_review")).toBeInTheDocument();
    expect(
      within(drawer).getByText("Board implementation complete"),
    ).toBeInTheDocument();
    expect(
      within(drawer).getByRole("button", { name: "Approve Run" }),
    ).toBeInTheDocument();
    expect(
      within(drawer).queryByText("No session checkpoint recorded yet."),
    ).not.toBeInTheDocument();
    expect(
      within(drawer).queryByText("No execution runs yet."),
    ).not.toBeInTheDocument();
  });
});
