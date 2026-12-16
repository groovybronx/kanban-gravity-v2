import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Idea,
  IdeaSearchResponse,
  IdeaStatus,
  ProjectOverviewData,
  Task,
  TaskSearchResponse,
  WorkflowColumn,
} from "../services/domainTypes";
import type { McpToolCaller, ProjectSummary } from "../services/mcpClient";
import { ColumnManagerModal } from "./ColumnManagerModal";
import { EntityKeyBadge } from "./EntityKeyBadge";
import { IdeaDetailDrawer } from "./IdeaDetailDrawer";
import { IncompleteChecklistModal } from "./IncompleteChecklistModal";
import type { TaskDrawerTab } from "./OverviewView";
import { TaskDetailDrawer } from "./TaskDetailDrawer";

export interface WorkViewProps {
  readonly client: McpToolCaller;
  readonly project: ProjectSummary;
  readonly initialTaskId?: string | null;
  readonly initialTaskTab?: TaskDrawerTab;
  readonly onClearInitialTask?: () => void;
  readonly initialIdeaId?: string | null;
  readonly onClearInitialIdea?: () => void;
  readonly onProjectMutated: () => Promise<void>;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

type WorkSubView = "board" | "ideas";
type BoardDisplayMode = "lanes" | "list" | "archived";
type IdeaFilter = "all" | IdeaStatus;

const TASK_PAGE_SIZE = 200;
const IDEA_PAGE_SIZE = 50;

const IDEA_FILTERS: ReadonlyArray<{
  readonly id: IdeaFilter;
  readonly label: string;
}> = [
  { id: "all", label: "All" },
  { id: "captured", label: "Captured" },
  { id: "exploring", label: "Exploring" },
  { id: "promoted", label: "Promoted" },
  { id: "archived", label: "Archived" },
];

export function WorkView({
  client,
  project,
  initialTaskId = null,
  initialTaskTab = "details",
  onClearInitialTask,
  initialIdeaId = null,
  onClearInitialIdea,
  onProjectMutated,
  onNotify,
}: WorkViewProps): React.ReactElement {
  const [subView, setSubView] = useState<WorkSubView>("board");
  const [boardMode, setBoardMode] = useState<BoardDisplayMode>("lanes");
  const [ideaFilter, setIdeaFilter] = useState<IdeaFilter>("all");
  const [ideaTagFilter, setIdeaTagFilter] = useState("");
  const [ideaPinnedOnly, setIdeaPinnedOnly] = useState(false);

  const [columns, setColumns] = useState<ReadonlyArray<WorkflowColumn>>([]);
  const [tasks, setTasks] = useState<ReadonlyArray<Task>>([]);
  const [archivedTasks, setArchivedTasks] = useState<ReadonlyArray<Task>>([]);
  const [archivedTasksLoading, setArchivedTasksLoading] = useState(false);
  const [archivedScanOffset, setArchivedScanOffset] = useState(0);
  const [archivedHasMore, setArchivedHasMore] = useState(false);
  const [ideas, setIdeas] = useState<ReadonlyArray<Idea>>([]);
  const [ideasTotal, setIdeasTotal] = useState(0);
  const [activeIdeasCount, setActiveIdeasCount] = useState(0);
  const [loadingIdeasMore, setLoadingIdeasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    initialTaskId,
  );
  const [selectedTaskTab, setSelectedTaskTab] =
    useState<TaskDrawerTab>(initialTaskTab);
  const [selectedIdea, setSelectedIdea] = useState<Idea | null>(null);
  const [columnsModalOpen, setColumnsModalOpen] = useState(false);

  const [newIdeaTitle, setNewIdeaTitle] = useState("");
  const [ideaSubmitting, setIdeaSubmitting] = useState(false);
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dropTargetColumnId, setDropTargetColumnId] = useState<string | null>(
    null,
  );
  const [pendingDoneMove, setPendingDoneMove] = useState<{
    readonly task: Task;
    readonly targetColumn: WorkflowColumn;
  } | null>(null);
  const [confirmingDoneMove, setConfirmingDoneMove] = useState(false);

  const draggedTaskIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const ideaSeqRef = useRef(0);
  const archivedSeqRef = useRef(0);
  const ideaFilterRef = useRef<IdeaFilter>(ideaFilter);
  ideaFilterRef.current = ideaFilter;
  const ideaTagFilterRef = useRef(ideaTagFilter);
  ideaTagFilterRef.current = ideaTagFilter;
  const ideaPinnedOnlyRef = useRef(ideaPinnedOnly);
  ideaPinnedOnlyRef.current = ideaPinnedOnly;
  const boardModeRef = useRef<BoardDisplayMode>(boardMode);
  boardModeRef.current = boardMode;

  useEffect(() => {
    if (initialTaskId) {
      setSubView("board");
      setSelectedTaskId(initialTaskId);
      setSelectedTaskTab(initialTaskTab);
    }
  }, [initialTaskId, initialTaskTab]);

  useEffect(() => {
    if (!initialIdeaId) return;
    setSubView("ideas");
    const match = ideas.find((i) => i.id === initialIdeaId);
    if (match) {
      setSelectedIdea(match);
    }
  }, [initialIdeaId, ideas]);

  const availableIdeaTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const idea of ideas) {
      for (const t of idea.tags) {
        if (t.trim().length > 0) tagSet.add(t);
      }
    }
    const trimmedActive = ideaTagFilter.trim();
    if (trimmedActive.length > 0) {
      tagSet.add(trimmedActive);
    }
    return [...tagSet].sort((a, b) => a.localeCompare(b));
  }, [ideas, ideaTagFilter]);

  const fetchAllActiveTasks = useCallback(async (): Promise<
    ReadonlyArray<Task>
  > => {
    const collected: Task[] = [];
    let offset = 0;
    while (true) {
      const page = await client.callTool<TaskSearchResponse>("task_search", {
        projectId: project.id,
        includeArchived: false,
        limit: TASK_PAGE_SIZE,
        offset,
      });
      const batch = page.tasks ?? [];
      collected.push(...batch);
      const total = page.total ?? collected.length;
      if (
        batch.length === 0 ||
        collected.length >= total ||
        batch.length < TASK_PAGE_SIZE
      ) {
        break;
      }
      offset += batch.length;
    }
    return collected;
  }, [client, project.id]);

  const loadIdeas = useCallback(
    async (
      filter: IdeaFilter,
      tag: string,
      pinnedOnly: boolean,
      offset: number,
      append: boolean,
    ) => {
      const seq = ++ideaSeqRef.current;
      if (append) {
        setLoadingIdeasMore(true);
      }
      try {
        const trimmedTag = tag.trim();
        const res = await client.callTool<IdeaSearchResponse>("idea_search", {
          projectId: project.id,
          includeArchived: filter === "archived",
          status: filter === "all" ? undefined : filter,
          tag: trimmedTag.length > 0 ? trimmedTag : undefined,
          pinnedOnly: pinnedOnly ? true : undefined,
          limit: IDEA_PAGE_SIZE,
          offset,
        });
        if (seq !== ideaSeqRef.current) return;
        const incoming = res.ideas ?? [];
        setIdeas((prev) => (append ? [...prev, ...incoming] : incoming));
        setIdeasTotal(res.total ?? incoming.length);
        setSelectedIdea((prev) => {
          if (!prev) return null;
          return incoming.find((i) => i.id === prev.id) ?? prev;
        });
      } catch (err) {
        if (seq !== ideaSeqRef.current) return;
        onNotify(
          err instanceof Error ? err.message : "Failed to load ideas",
          true,
        );
      } finally {
        if (seq === ideaSeqRef.current) {
          setLoadingIdeasMore(false);
        }
      }
    },
    [client, project.id, onNotify],
  );

  const loadArchivedTasks = useCallback(
    async (startOffset: number, append: boolean) => {
      const seq = ++archivedSeqRef.current;
      setArchivedTasksLoading(true);
      try {
        const collected: Task[] = [];
        let offset = startOffset;
        let hasMore = false;
        while (true) {
          const res = await client.callTool<TaskSearchResponse>("task_search", {
            projectId: project.id,
            includeArchived: true,
            limit: TASK_PAGE_SIZE,
            offset,
          });
          if (seq !== archivedSeqRef.current) return;
          const batch = res.tasks ?? [];
          const total = res.total ?? offset + batch.length;
          collected.push(...batch.filter((t) => t.archivedAt !== null));
          offset += batch.length;
          hasMore = batch.length === TASK_PAGE_SIZE && offset < total;
          if (!hasMore || collected.length > 0) {
            break;
          }
        }
        if (seq !== archivedSeqRef.current) return;
        setArchivedTasks((prev) =>
          append ? [...prev, ...collected] : collected,
        );
        setArchivedScanOffset(offset);
        setArchivedHasMore(hasMore);
      } catch (err) {
        if (seq !== archivedSeqRef.current) return;
        onNotify(
          err instanceof Error ? err.message : "Failed to load archived tasks",
          true,
        );
      } finally {
        if (seq === archivedSeqRef.current) {
          setArchivedTasksLoading(false);
        }
      }
    },
    [client, project.id, onNotify],
  );

  const loadWorkData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [openData, allTasks, activeIdeaCountData] = await Promise.all([
        client.callTool<ProjectOverviewData>("project_open", {
          projectId: project.id,
        }),
        fetchAllActiveTasks(),
        client.callTool<IdeaSearchResponse>("idea_search", {
          projectId: project.id,
          includeArchived: false,
          limit: 1,
        }),
      ]);
      if (seq !== loadSeqRef.current) return;
      const sortedColumns = [...(openData.columns ?? [])].sort(
        (a, b) => a.sortOrder - b.sortOrder,
      );
      setColumns(sortedColumns);
      setTasks(allTasks);
      setActiveIdeasCount(
        activeIdeaCountData.total ?? openData.counts?.ideas ?? 0,
      );
      await loadIdeas(
        ideaFilterRef.current,
        ideaTagFilterRef.current,
        ideaPinnedOnlyRef.current,
        0,
        false,
      );
      if (boardModeRef.current === "archived") {
        await loadArchivedTasks(0, false);
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(
        err instanceof Error ? err.message : "Failed to load work items",
      );
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [client, project.id, fetchAllActiveTasks, loadIdeas, loadArchivedTasks]);

  useEffect(() => {
    void loadWorkData();
  }, [loadWorkData, project.projectRevision]);

  useEffect(() => {
    void loadIdeas(ideaFilter, ideaTagFilter, ideaPinnedOnly, 0, false);
  }, [ideaFilter, ideaTagFilter, ideaPinnedOnly, loadIdeas]);

  useEffect(() => {
    if (boardMode === "archived") {
      void loadArchivedTasks(0, false);
    }
  }, [boardMode, loadArchivedTasks]);

  const executeMoveTask = useCallback(
    async (task: Task, targetColumn: WorkflowColumn): Promise<void> => {
      if (task.columnId === targetColumn.id) return;
      try {
        if (targetColumn.role === "done") {
          await client.callTool("ui_task_complete", {
            projectId: project.id,
            taskId: task.id,
            targetColumnId: targetColumn.id,
          });
          onNotify(`Completed "${task.title}"`);
        } else if (task.stageRole === "done") {
          await client.callTool("ui_task_complete", {
            projectId: project.id,
            taskId: task.id,
            targetColumnId: targetColumn.id,
            action: "reopen",
          });
          onNotify(`Reopened "${task.title}" to ${targetColumn.title}`);
        } else {
          await client.callTool("task_move", {
            projectId: project.id,
            taskId: task.id,
            targetColumnId: targetColumn.id,
          });
          onNotify(`Moved "${task.title}" to ${targetColumn.title}`);
        }
        await loadWorkData();
        await onProjectMutated();
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : "Failed to move task",
          true,
        );
      }
    },
    [client, project.id, loadWorkData, onProjectMutated, onNotify],
  );

  const handleMoveTask = useCallback(
    async (task: Task, targetColumn: WorkflowColumn): Promise<void> => {
      if (task.columnId === targetColumn.id) return;
      if (
        targetColumn.role === "done" &&
        task.checklist.some((item) => !item.done)
      ) {
        setPendingDoneMove({ task, targetColumn });
        return;
      }
      await executeMoveTask(task, targetColumn);
    },
    [executeMoveTask],
  );

  const handleConfirmIncompleteDoneMove = async (): Promise<void> => {
    if (!pendingDoneMove || confirmingDoneMove) return;
    setConfirmingDoneMove(true);
    try {
      await executeMoveTask(pendingDoneMove.task, pendingDoneMove.targetColumn);
      setPendingDoneMove(null);
    } finally {
      setConfirmingDoneMove(false);
    }
  };

  const handleCardKeyDown = (
    event: React.KeyboardEvent,
    task: Task,
    colIndex: number,
  ): void => {
    if (event.key === "ArrowLeft" && colIndex > 0) {
      event.preventDefault();
      const target = columns[colIndex - 1];
      if (target) void handleMoveTask(task, target);
    } else if (event.key === "ArrowRight" && colIndex < columns.length - 1) {
      event.preventDefault();
      const target = columns[colIndex + 1];
      if (target) void handleMoveTask(task, target);
    } else if (event.key === "Enter") {
      event.preventDefault();
      setSelectedTaskTab("details");
      setSelectedTaskId(task.id);
    }
  };

  const handleCaptureIdea = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = newIdeaTitle.trim();
    if (!trimmed || ideaSubmitting) return;
    setIdeaSubmitting(true);
    try {
      await client.callTool("idea_capture", {
        projectId: project.id,
        title: trimmed,
      });
      setNewIdeaTitle("");
      onNotify("Idea captured");
      await loadWorkData();
      await onProjectMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to capture idea",
        true,
      );
    } finally {
      setIdeaSubmitting(false);
    }
  };

  const handleQuickPromoteIdea = async (idea: Idea): Promise<void> => {
    try {
      const defaultCol = columns.find((c) => c.role !== "done");
      await client.callTool("idea_promote", {
        projectId: project.id,
        ideaId: idea.id,
        targetColumnId: defaultCol?.id,
        tasks: [
          {
            title: idea.title,
            description: idea.summary || undefined,
            priority: idea.priority,
          },
        ],
      });
      onNotify(`Promoted "${idea.title}" to task`);
      await loadWorkData();
      await onProjectMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to promote idea",
        true,
      );
    }
  };

  const handleToggleIdeaArchive = async (idea: Idea): Promise<void> => {
    const archived = idea.archivedAt === null;
    try {
      await client.callTool("idea_update", {
        projectId: project.id,
        ideaId: idea.id,
        archived,
      });
      onNotify(archived ? "Idea archived" : "Idea restored");
      await loadWorkData();
      await onProjectMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to update idea",
        true,
      );
    }
  };

  const closeTaskDrawer = (): void => {
    setSelectedTaskId(null);
    onClearInitialTask?.();
  };

  return (
    <div className="stack-md">
      <div className="row-between">
        <div className="row-wrap">
          <div className="segmented" role="group" aria-label="Work sub-views">
            <button
              type="button"
              aria-pressed={subView === "board"}
              onClick={() => setSubView("board")}
            >
              Board
            </button>
            <button
              type="button"
              aria-pressed={subView === "ideas"}
              onClick={() => setSubView("ideas")}
            >
              Ideas ({activeIdeasCount})
            </button>
          </div>

          {subView === "board" ? (
            <div
              className="segmented"
              role="group"
              aria-label="Board display mode"
            >
              <button
                type="button"
                aria-pressed={boardMode === "lanes"}
                onClick={() => setBoardMode("lanes")}
              >
                Lanes
              </button>
              <button
                type="button"
                aria-pressed={boardMode === "list"}
                onClick={() => setBoardMode("list")}
              >
                List
              </button>
              <button
                type="button"
                aria-pressed={boardMode === "archived"}
                onClick={() => setBoardMode("archived")}
              >
                Archived
              </button>
            </div>
          ) : null}
        </div>

        {subView === "board" ? (
          <button type="button" onClick={() => setColumnsModalOpen(true)}>
            Manage Columns
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="glass-panel" role="alert">
          {error}
        </div>
      ) : loading && columns.length === 0 ? (
        <div className="glass-panel">Loading workspace...</div>
      ) : subView === "board" ? (
        boardMode === "lanes" ? (
          <div className="kanban-lanes" aria-label="Kanban Board Lanes">
            {columns.map((col, colIndex) => {
              const laneTasks = tasks
                .filter((t) => t.columnId === col.id)
                .sort((a, b) => a.sortOrder - b.sortOrder);
              const wipExceeded =
                col.wipLimit !== null && laneTasks.length > col.wipLimit;

              return (
                <section
                  key={col.id}
                  aria-label={`Column ${col.title}`}
                  className={`kanban-lane${wipExceeded ? " wip-exceeded" : ""}${dropTargetColumnId === col.id ? " drop-target" : ""}`}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    setDropTargetColumnId(col.id);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (e.dataTransfer) {
                      e.dataTransfer.dropEffect = "move";
                    }
                    if (dropTargetColumnId !== col.id) {
                      setDropTargetColumnId(col.id);
                    }
                  }}
                  onDragLeave={(e) => {
                    const related = e.relatedTarget as Node | null;
                    if (!e.currentTarget.contains(related)) {
                      setDropTargetColumnId((prev) =>
                        prev === col.id ? null : prev,
                      );
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const droppedId =
                      e.dataTransfer?.getData("text/plain") ||
                      draggedTaskIdRef.current;
                    draggedTaskIdRef.current = null;
                    setDraggedTaskId(null);
                    setDropTargetColumnId(null);
                    if (!droppedId) return;
                    const task = tasks.find((t) => t.id === droppedId);
                    if (task) void handleMoveTask(task, col);
                  }}
                >
                  <div className="row-between">
                    <strong>{col.title}</strong>
                    <div className="row-wrap">
                      <span className="badge">{col.role}</span>
                      <span className={`badge${wipExceeded ? " amber" : ""}`}>
                        {laneTasks.length}
                        {col.wipLimit !== null ? `/${col.wipLimit}` : ""}
                      </span>
                    </div>
                  </div>

                  {wipExceeded ? (
                    <div
                      role="status"
                      style={{
                        fontSize: 11,
                        color: "var(--accent-amber-soft)",
                      }}
                    >
                      WIP limit exceeded ({laneTasks.length}/{col.wipLimit})
                    </div>
                  ) : null}

                  {laneTasks.length === 0 ? (
                    <div
                      style={{
                        color: "var(--text-dim)",
                        fontSize: 11,
                        padding: "6px 0",
                      }}
                    >
                      No tasks
                    </div>
                  ) : (
                    laneTasks.map((task) => {
                      const doneChecks = task.checklist.filter(
                        (c) => c.done,
                      ).length;
                      return (
                        <div
                          key={task.id}
                          role="button"
                          tabIndex={0}
                          draggable
                          aria-label={`Task ${task.title}`}
                          className={`task-card${task.blocked ? " blocked" : ""}${draggedTaskId === task.id ? " dragging" : ""}`}
                          onDragStart={(e) => {
                            draggedTaskIdRef.current = task.id;
                            setDraggedTaskId(task.id);
                            if (e.dataTransfer) {
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", task.id);
                            }
                          }}
                          onDragEnd={() => {
                            draggedTaskIdRef.current = null;
                            setDraggedTaskId(null);
                            setDropTargetColumnId(null);
                          }}
                          onKeyDown={(e) =>
                            handleCardKeyDown(e, task, colIndex)
                          }
                          onClick={() => {
                            setSelectedTaskTab("details");
                            setSelectedTaskId(task.id);
                          }}
                        >
                          <div className="row-between" style={{ gap: 6 }}>
                            <EntityKeyBadge id={task.id} />
                            <span className={`badge ${task.priority}`}>
                              {task.priority}
                            </span>
                          </div>
                          <div style={{ fontWeight: 500 }}>{task.title}</div>
                          <div className="row-wrap">
                            {task.blocked ? (
                              <span className="badge red">Blocked</span>
                            ) : null}
                            {task.checklist.length > 0 ? (
                              <span className="badge">
                                {doneChecks}/{task.checklist.length}
                              </span>
                            ) : null}
                            {task.tags.map((tag) => (
                              <span key={tag} className="badge">
                                #{tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })
                  )}
                </section>
              );
            })}
          </div>
        ) : boardMode === "list" ? (
          <div className="glass-panel">
            <table className="data-table" aria-label="Tasks List">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Column</th>
                  <th>Priority</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {tasks.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: "var(--text-muted)" }}>
                      No active tasks.
                    </td>
                  </tr>
                ) : (
                  tasks.map((task) => {
                    const col = columns.find((c) => c.id === task.columnId);
                    return (
                      <tr
                        key={task.id}
                        onClick={() => {
                          setSelectedTaskTab("details");
                          setSelectedTaskId(task.id);
                        }}
                      >
                        <td>
                          <div className="row-wrap" style={{ gap: 6 }}>
                            <EntityKeyBadge id={task.id} />
                            <span>{task.title}</span>
                          </div>
                        </td>
                        <td>
                          {col?.title ?? task.stageRole}{" "}
                          <span className="badge">{task.stageRole}</span>
                        </td>
                        <td>
                          <span className={`badge ${task.priority}`}>
                            {task.priority}
                          </span>
                        </td>
                        <td>
                          {task.blocked ? (
                            <span className="badge red">Blocked</span>
                          ) : (
                            <span className="badge teal">Active</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="glass-panel stack-sm" aria-label="Archived Tasks">
            <table className="data-table" aria-label="Archived Tasks List">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Column</th>
                  <th>Priority</th>
                  <th>Archived</th>
                </tr>
              </thead>
              <tbody>
                {archivedTasksLoading && archivedTasks.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: "var(--text-muted)" }}>
                      Loading archived tasks...
                    </td>
                  </tr>
                ) : archivedTasks.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: "var(--text-muted)" }}>
                      No archived tasks.
                    </td>
                  </tr>
                ) : (
                  archivedTasks.map((task) => {
                    const col = columns.find((c) => c.id === task.columnId);
                    return (
                      <tr
                        key={task.id}
                        onClick={() => {
                          setSelectedTaskTab("details");
                          setSelectedTaskId(task.id);
                        }}
                      >
                        <td>
                          <div className="row-wrap" style={{ gap: 6 }}>
                            <EntityKeyBadge id={task.id} />
                            <span>{task.title}</span>
                          </div>
                        </td>
                        <td>
                          {col?.title ??
                            task.legacyColumnTitle ??
                            task.stageRole}{" "}
                          <span className="badge">{task.stageRole}</span>
                        </td>
                        <td>
                          <span className={`badge ${task.priority}`}>
                            {task.priority}
                          </span>
                        </td>
                        <td className="mono">{task.archivedAt}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            {archivedHasMore ? (
              <button
                type="button"
                disabled={archivedTasksLoading}
                onClick={() => void loadArchivedTasks(archivedScanOffset, true)}
              >
                {archivedTasksLoading ? "Loading..." : "Load More Archived"}
              </button>
            ) : null}
          </div>
        )
      ) : (
        <div className="stack-md" aria-label="Ideas Library">
          <div className="stack-sm">
            <div className="row-between ideas-filter-bar">
              <div className="row-wrap" role="group" aria-label="Idea filters">
                {IDEA_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={ideaFilter === f.id}
                    className={ideaFilter === f.id ? "primary" : undefined}
                    onClick={() => setIdeaFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={ideaPinnedOnly}
                  className={ideaPinnedOnly ? "primary" : undefined}
                  onClick={() => setIdeaPinnedOnly((prev) => !prev)}
                >
                  Pinned only
                </button>
              </div>
              <div className="row-wrap" style={{ gap: 6 }}>
                <input
                  type="text"
                  className="field-input"
                  style={{ width: 170 }}
                  aria-label="Filter ideas by tag"
                  placeholder="Filter by tag..."
                  value={ideaTagFilter}
                  onChange={(e) => setIdeaTagFilter(e.target.value)}
                />
                {ideaTagFilter.trim().length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setIdeaTagFilter("")}
                    aria-label="Clear tag filter"
                  >
                    Clear tag
                  </button>
                ) : null}
              </div>
            </div>
            {availableIdeaTags.length > 0 ? (
              <div
                className="row-wrap"
                role="group"
                aria-label="Idea tag chips"
                style={{ gap: 6 }}
              >
                {availableIdeaTags.map((tag) => {
                  const active =
                    ideaTagFilter.trim().toLowerCase() === tag.toLowerCase();
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={active}
                      className={`tag-chip${active ? " active" : ""}`}
                      onClick={() => setIdeaTagFilter(active ? "" : tag)}
                    >
                      #{tag}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          <form
            className="glass-panel row-wrap"
            onSubmit={(e) => void handleCaptureIdea(e)}
          >
            <input
              type="text"
              className="field-input"
              style={{ flex: 1 }}
              placeholder="Capture a new idea..."
              value={newIdeaTitle}
              disabled={ideaSubmitting}
              onChange={(e) => setNewIdeaTitle(e.target.value)}
            />
            <button
              type="submit"
              className="primary"
              disabled={ideaSubmitting || !newIdeaTitle.trim()}
            >
              {ideaSubmitting ? "Capturing..." : "+ Capture Idea"}
            </button>
          </form>

          {ideas.length === 0 ? (
            <div className="glass-panel" style={{ color: "var(--text-muted)" }}>
              No ideas in this view.
            </div>
          ) : (
            <div className="stack-sm">
              {ideas.map((idea) => (
                <div key={idea.id} className="glass-panel stack-sm">
                  <div className="row-between">
                    <div className="row-wrap">
                      <EntityKeyBadge id={idea.id} />
                      <strong>{idea.title}</strong>
                      <span className="badge indigo">{idea.status}</span>
                      <span className={`badge ${idea.priority}`}>
                        {idea.priority}
                      </span>
                      {idea.pinned ? (
                        <span className="badge amber">Pinned</span>
                      ) : null}
                    </div>
                    <div className="row-wrap">
                      <button
                        type="button"
                        onClick={() => setSelectedIdea(idea)}
                      >
                        Inspect
                      </button>
                      {idea.archivedAt === null &&
                      idea.status !== "promoted" ? (
                        <button
                          type="button"
                          className="primary"
                          onClick={() => void handleQuickPromoteIdea(idea)}
                        >
                          Promote
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void handleToggleIdeaArchive(idea)}
                      >
                        {idea.archivedAt === null ? "Archive" : "Restore"}
                      </button>
                    </div>
                  </div>
                  {idea.summary ? (
                    <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                      {idea.summary}
                    </div>
                  ) : null}
                  {idea.tags.length > 0 ? (
                    <div className="row-wrap" style={{ gap: 4 }}>
                      {idea.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className={`tag-chip${ideaTagFilter.trim().toLowerCase() === tag.toLowerCase() ? " active" : ""}`}
                          onClick={() =>
                            setIdeaTagFilter((prev) =>
                              prev.trim().toLowerCase() === tag.toLowerCase()
                                ? ""
                                : tag,
                            )
                          }
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
              {ideas.length < ideasTotal ? (
                <button
                  type="button"
                  disabled={loadingIdeasMore}
                  onClick={() =>
                    void loadIdeas(
                      ideaFilter,
                      ideaTagFilter,
                      ideaPinnedOnly,
                      ideas.length,
                      true,
                    )
                  }
                >
                  {loadingIdeasMore ? "Loading..." : "Load More Ideas"}
                </button>
              ) : null}
            </div>
          )}
        </div>
      )}

      {selectedTaskId ? (
        <TaskDetailDrawer
          key={`${project.id}:${selectedTaskId}`}
          client={client}
          projectId={project.id}
          taskId={selectedTaskId}
          columns={columns}
          initialTab={selectedTaskTab}
          onClose={closeTaskDrawer}
          onNavigateTask={(targetTaskId) => {
            setSelectedIdea(null);
            setSubView("board");
            setSelectedTaskTab("details");
            setSelectedTaskId(targetTaskId);
          }}
          onNavigateIdea={(targetIdeaId) => {
            closeTaskDrawer();
            setSubView("ideas");
            const match = ideas.find((i) => i.id === targetIdeaId);
            if (match) {
              setSelectedIdea(match);
            } else {
              onNotify(`Idea ${targetIdeaId} is not in the current filter.`);
            }
          }}
          onMutated={async () => {
            await loadWorkData();
            await onProjectMutated();
          }}
          onNotify={onNotify}
        />
      ) : null}

      {selectedIdea ? (
        <IdeaDetailDrawer
          key={`${project.id}:${selectedIdea.id}`}
          client={client}
          projectId={project.id}
          idea={selectedIdea}
          columns={columns}
          onClose={() => {
            setSelectedIdea(null);
            onClearInitialIdea?.();
          }}
          onNavigateTask={(targetTaskId) => {
            setSelectedIdea(null);
            onClearInitialIdea?.();
            setSubView("board");
            setSelectedTaskTab("details");
            setSelectedTaskId(targetTaskId);
          }}
          onMutated={async () => {
            await loadWorkData();
            await onProjectMutated();
          }}
          onNotify={onNotify}
        />
      ) : null}

      {pendingDoneMove ? (
        <IncompleteChecklistModal
          taskId={pendingDoneMove.task.id}
          taskTitle={pendingDoneMove.task.title}
          uncheckedItems={pendingDoneMove.task.checklist.filter(
            (item) => !item.done,
          )}
          submitting={confirmingDoneMove}
          onCancel={() => setPendingDoneMove(null)}
          onConfirm={() => void handleConfirmIncompleteDoneMove()}
        />
      ) : null}

      {columnsModalOpen ? (
        <ColumnManagerModal
          client={client}
          projectId={project.id}
          columns={columns}
          tasks={tasks}
          onClose={() => setColumnsModalOpen(false)}
          onSaved={(savedCols) => {
            setColumns(
              [...savedCols].sort((a, b) => a.sortOrder - b.sortOrder),
            );
            void loadWorkData();
            void onProjectMutated();
          }}
          onNotify={onNotify}
        />
      ) : null}
    </div>
  );
}
