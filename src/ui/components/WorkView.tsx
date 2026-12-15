import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { IdeaDetailDrawer } from "./IdeaDetailDrawer";
import type { TaskDrawerTab } from "./OverviewView";
import { TaskDetailDrawer } from "./TaskDetailDrawer";

export interface WorkViewProps {
  readonly client: McpToolCaller;
  readonly project: ProjectSummary;
  readonly initialTaskId?: string | null;
  readonly initialTaskTab?: TaskDrawerTab;
  readonly onClearInitialTask?: () => void;
  readonly onProjectMutated: () => Promise<void>;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

type WorkSubView = "board" | "ideas";
type BoardDisplayMode = "lanes" | "list";
type IdeaFilter = "all" | IdeaStatus;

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
  onProjectMutated,
  onNotify,
}: WorkViewProps): React.ReactElement {
  const [subView, setSubView] = useState<WorkSubView>("board");
  const [boardMode, setBoardMode] = useState<BoardDisplayMode>("lanes");
  const [ideaFilter, setIdeaFilter] = useState<IdeaFilter>("all");

  const [columns, setColumns] = useState<ReadonlyArray<WorkflowColumn>>([]);
  const [tasks, setTasks] = useState<ReadonlyArray<Task>>([]);
  const [ideas, setIdeas] = useState<ReadonlyArray<Idea>>([]);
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

  const draggedTaskIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    if (initialTaskId) {
      setSubView("board");
      setSelectedTaskId(initialTaskId);
      setSelectedTaskTab(initialTaskTab);
    }
  }, [initialTaskId, initialTaskTab]);

  const loadWorkData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [openData, taskData, ideaData] = await Promise.all([
        client.callTool<ProjectOverviewData>("project_open", {
          projectId: project.id,
        }),
        client.callTool<TaskSearchResponse>("task_search", {
          projectId: project.id,
          includeArchived: false,
          limit: 200,
        }),
        client.callTool<IdeaSearchResponse>("idea_search", {
          projectId: project.id,
          includeArchived: true,
          limit: 200,
        }),
      ]);
      if (seq !== loadSeqRef.current) return;
      const sortedColumns = [...(openData.columns ?? [])].sort(
        (a, b) => a.sortOrder - b.sortOrder,
      );
      setColumns(sortedColumns);
      setTasks(taskData.tasks ?? []);
      setIdeas(ideaData.ideas ?? []);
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
  }, [client, project.id]);

  useEffect(() => {
    void loadWorkData();
  }, [loadWorkData, project.projectRevision]);

  const handleMoveTask = useCallback(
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
        tasks: [
          {
            title: idea.title,
            description: idea.summary || undefined,
            columnId: defaultCol?.id,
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

  const filteredIdeas = ideas.filter((idea) => {
    if (ideaFilter === "all") return idea.archivedAt === null;
    if (ideaFilter === "archived") {
      return idea.status === "archived" || idea.archivedAt !== null;
    }
    return idea.status === ideaFilter && idea.archivedAt === null;
  });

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
              Ideas ({ideas.filter((i) => i.archivedAt === null).length})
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
                  className={`kanban-lane${wipExceeded ? " wip-exceeded" : ""}`}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const droppedId =
                      e.dataTransfer?.getData("text/plain") ||
                      draggedTaskIdRef.current;
                    draggedTaskIdRef.current = null;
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
                          className={`task-card${task.blocked ? " blocked" : ""}`}
                          onDragStart={(e) => {
                            draggedTaskIdRef.current = task.id;
                            e.dataTransfer?.setData("text/plain", task.id);
                          }}
                          onKeyDown={(e) =>
                            handleCardKeyDown(e, task, colIndex)
                          }
                          onClick={() => {
                            setSelectedTaskTab("details");
                            setSelectedTaskId(task.id);
                          }}
                        >
                          <div style={{ fontWeight: 500 }}>{task.title}</div>
                          <div className="row-wrap">
                            <span className={`badge ${task.priority}`}>
                              {task.priority}
                            </span>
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
        ) : (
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
                        <td>{task.title}</td>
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
        )
      ) : (
        <div className="stack-md" aria-label="Ideas Library">
          <div className="row-between">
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
            </div>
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

          {filteredIdeas.length === 0 ? (
            <div className="glass-panel" style={{ color: "var(--text-muted)" }}>
              No ideas in this view.
            </div>
          ) : (
            <div className="stack-sm">
              {filteredIdeas.map((idea) => (
                <div key={idea.id} className="glass-panel stack-sm">
                  <div className="row-between">
                    <div className="row-wrap">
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
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {selectedTaskId ? (
        <TaskDetailDrawer
          client={client}
          projectId={project.id}
          taskId={selectedTaskId}
          columns={columns}
          initialTab={selectedTaskTab}
          onClose={closeTaskDrawer}
          onMutated={async () => {
            await loadWorkData();
            await onProjectMutated();
          }}
          onNotify={onNotify}
        />
      ) : null}

      {selectedIdea ? (
        <IdeaDetailDrawer
          client={client}
          projectId={project.id}
          idea={selectedIdea}
          columns={columns}
          onClose={() => setSelectedIdea(null)}
          onMutated={async () => {
            await loadWorkData();
            await onProjectMutated();
          }}
          onNotify={onNotify}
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
