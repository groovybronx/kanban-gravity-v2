import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ShellActionResult,
  TaskDetailData,
  TaskPriority,
  TimelineCursor,
  TimelineEvent,
  TimelineQueryResponse,
  WorkflowColumn,
} from "../services/domainTypes";
import type { McpToolCaller } from "../services/mcpClient";
import { EntityKeyBadge } from "./EntityKeyBadge";
import { IncompleteChecklistModal } from "./IncompleteChecklistModal";
import { ModalDialog } from "./ModalDialog";
import type { TaskDrawerTab } from "./OverviewView";

export interface TaskDetailDrawerProps {
  readonly client: McpToolCaller;
  readonly projectId: string;
  readonly taskId: string;
  readonly columns: ReadonlyArray<WorkflowColumn>;
  readonly initialTab?: TaskDrawerTab;
  readonly onClose: () => void;
  readonly onNavigateTask?: (taskId: string) => void;
  readonly onNavigateIdea?: (ideaId: string) => void;
  readonly onMutated: () => Promise<void>;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

const PRIORITIES: ReadonlyArray<TaskPriority> = [
  "low",
  "medium",
  "high",
  "critical",
];

export function TaskDetailDrawer({
  client,
  projectId,
  taskId,
  columns,
  initialTab = "details",
  onClose,
  onNavigateTask,
  onNavigateIdea,
  onMutated,
  onNotify,
}: TaskDetailDrawerProps): React.ReactElement {
  const [tab, setTab] = useState<TaskDrawerTab>(initialTab);
  const [detail, setDetail] = useState<TaskDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [acceptanceCriteria, setAcceptanceCriteria] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [blocked, setBlocked] = useState(false);
  const [blockerReason, setBlockerReason] = useState("");
  const [blockerError, setBlockerError] = useState<string | null>(null);
  const [newChecklistText, setNewChecklistText] = useState("");
  const [allowDoneOnApprove, setAllowDoneOnApprove] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [pendingIncompleteAction, setPendingIncompleteAction] = useState<
    | { readonly kind: "complete"; readonly targetColumnId?: string }
    | { readonly kind: "approve_run"; readonly runId: string }
    | null
  >(null);
  const [shellResult, setShellResult] = useState<ShellActionResult | null>(
    null,
  );
  const [timelineItems, setTimelineItems] = useState<
    ReadonlyArray<TimelineEvent>
  >([]);
  const [timelineCursor, setTimelineCursor] = useState<TimelineCursor | null>(
    null,
  );
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineLoadingMore, setTimelineLoadingMore] = useState(false);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [timelineAppendError, setTimelineAppendError] = useState<string | null>(
    null,
  );

  const loadSeqRef = useRef(0);
  const timelineSeqRef = useRef(0);

  const loadTaskTimeline = useCallback(
    async (cursor?: TimelineCursor | null) => {
      const seq = ++timelineSeqRef.current;
      const isAppend = cursor !== undefined && cursor !== null;
      if (isAppend) {
        setTimelineLoadingMore(true);
        setTimelineAppendError(null);
      } else {
        setTimelineLoading(true);
        setTimelineError(null);
        setTimelineAppendError(null);
      }

      try {
        const res = await client.callTool<TimelineQueryResponse>(
          "timeline_query",
          {
            projectId,
            entityType: "task",
            entityId: taskId,
            limit: 20,
            cursor: isAppend ? cursor : undefined,
          },
        );
        if (seq !== timelineSeqRef.current) return;
        const items = res?.items ?? [];
        const nextCursor = res?.nextCursor ?? null;
        if (isAppend) {
          setTimelineItems((prev) => [...prev, ...items]);
        } else {
          setTimelineItems(items);
        }
        setTimelineCursor(nextCursor);
      } catch (err) {
        if (seq !== timelineSeqRef.current) return;
        const message =
          err instanceof Error ? err.message : "Failed to load task history";
        if (isAppend) {
          setTimelineAppendError(message);
        } else {
          setTimelineError(message);
        }
      } finally {
        if (seq === timelineSeqRef.current) {
          setTimelineLoading(false);
          setTimelineLoadingMore(false);
        }
      }
    },
    [client, projectId, taskId],
  );

  const loadDetail = useCallback(
    async (options?: { readonly syncForm?: boolean }) => {
      const syncForm = options?.syncForm ?? true;
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const data = await client.callTool<TaskDetailData>("task_get", {
          projectId,
          taskId,
        });
        if (seq !== loadSeqRef.current) return;
        setDetail(data);
        if (syncForm) {
          setTitle(data.task.title);
          setDescription(data.task.description);
          setAcceptanceCriteria(data.task.acceptanceCriteria);
          setPriority(data.task.priority);
          setBlocked(data.task.blocked);
          setBlockerReason(data.task.blockerReason ?? "");
          setBlockerError(null);
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to load task");
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [client, projectId, taskId],
  );

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, taskId]);

  useEffect(() => {
    void loadDetail({ syncForm: true });
    void loadTaskTimeline();
  }, [loadDetail, loadTaskTimeline]);

  const canMutate =
    detail !== null &&
    detail.task.id === taskId &&
    detail.task.projectId === projectId &&
    !busy;

  const handleSaveDetails = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!title.trim() || !canMutate) return;
    if (blocked && !blockerReason.trim()) {
      setBlockerError(
        "A non-empty blocker reason is required when blocking a task.",
      );
      return;
    }
    setBlockerError(null);
    setBusy(true);
    try {
      await client.callTool("task_update", {
        projectId,
        taskId,
        title: title.trim(),
        description,
        acceptanceCriteria,
        priority,
        blocked,
        blockerReason: blocked ? blockerReason.trim() : null,
      });
      onNotify("Task updated");
      await Promise.all([loadDetail({ syncForm: true }), loadTaskTimeline()]);
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to update task",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleChecklist = async (itemId: string): Promise<void> => {
    if (!canMutate) return;
    setBusy(true);
    try {
      await client.callTool("task_update", {
        projectId,
        taskId,
        toggleChecklistItemIds: [itemId],
      });
      await loadDetail({ syncForm: false });
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to update checklist",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAddChecklist = async (): Promise<void> => {
    const text = newChecklistText.trim();
    if (!text || !canMutate) return;
    setBusy(true);
    try {
      await client.callTool("task_update", {
        projectId,
        taskId,
        addChecklistItems: [text],
      });
      setNewChecklistText("");
      await loadDetail({ syncForm: false });
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to add checklist item",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const executeCompleteTask = async (
    targetColumnId?: string,
  ): Promise<void> => {
    if (!canMutate) return;
    setBusy(true);
    try {
      await client.callTool("ui_task_complete", {
        projectId,
        taskId,
        targetColumnId,
      });
      onNotify("Task marked complete");
      await Promise.all([loadDetail({ syncForm: true }), loadTaskTimeline()]);
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to complete task",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteTask = async (targetColumnId?: string): Promise<void> => {
    if (!canMutate) return;
    if (detail && detail.checklist.some((item) => !item.done)) {
      setPendingIncompleteAction({ kind: "complete", targetColumnId });
      return;
    }
    await executeCompleteTask(targetColumnId);
  };

  const handleReopenTask = async (targetColumnId?: string): Promise<void> => {
    if (!canMutate) return;
    setBusy(true);
    try {
      await client.callTool("ui_task_complete", {
        projectId,
        taskId,
        targetColumnId,
        action: "reopen",
      });
      onNotify("Task reopened");
      await Promise.all([loadDetail({ syncForm: true }), loadTaskTimeline()]);
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to reopen task",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleMoveToColumn = async (targetColumnId: string): Promise<void> => {
    if (!detail || !canMutate || targetColumnId === detail.task.columnId) {
      return;
    }
    const targetCol = columns.find((c) => c.id === targetColumnId);
    if (!targetCol) return;
    if (targetCol.role === "done") {
      await handleCompleteTask(targetCol.id);
      return;
    }
    if (detail.stageRole === "done") {
      await handleReopenTask(targetCol.id);
      return;
    }
    setBusy(true);
    try {
      await client.callTool("task_move", {
        projectId,
        taskId,
        targetColumnId: targetCol.id,
      });
      onNotify(`Moved task to ${targetCol.title}`);
      await Promise.all([loadDetail({ syncForm: true }), loadTaskTimeline()]);
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to move task",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveToggle = async (): Promise<void> => {
    if (!detail || !canMutate) return;
    setBusy(true);
    const archived = detail.task.archivedAt === null;
    try {
      await client.callTool("task_update", {
        projectId,
        taskId,
        archived,
      });
      setConfirmDeleteOpen(false);
      onNotify(archived ? "Task archived" : "Task restored");
      await Promise.all([loadDetail({ syncForm: true }), loadTaskTimeline()]);
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to archive task",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTask = async (): Promise<void> => {
    if (!canMutate) return;
    setBusy(true);
    try {
      await client.callTool("ui_task_delete", { projectId, taskId });
      onNotify("Task deleted");
      await onMutated();
      onClose();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to delete task",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const executeApproveRun = async (runId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await client.callTool("ui_run_approve", {
        projectId,
        runId,
        allowDone: allowDoneOnApprove,
      });
      onNotify("Run approved");
      await loadDetail();
      await onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to approve run",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleApproveRun = async (runId: string): Promise<void> => {
    if (busy) return;
    if (
      allowDoneOnApprove &&
      detail &&
      detail.checklist.some((item) => !item.done)
    ) {
      setPendingIncompleteAction({ kind: "approve_run", runId });
      return;
    }
    await executeApproveRun(runId);
  };

  const handleConfirmIncompleteAction = async (): Promise<void> => {
    const action = pendingIncompleteAction;
    if (!action) return;
    setPendingIncompleteAction(null);
    if (action.kind === "complete") {
      await executeCompleteTask(action.targetColumnId);
    } else {
      await executeApproveRun(action.runId);
    }
  };

  const handleRunShellAction = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await client.callTool<ShellActionResult>(
        "ui_run_shell_action",
        {
          projectId,
          taskId,
        },
      );
      setShellResult(result);
      onNotify(
        result.ok
          ? "Shell action succeeded"
          : `Shell action exited (${result.exitCode ?? "timeout"})`,
        !result.ok,
      );
      await loadDetail();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to run shell action",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const currentColumn = detail
    ? columns.find((c) => c.id === detail.task.columnId)
    : undefined;
  const hasShellAction = currentColumn?.action?.type === "shell_command";

  return (
    <>
      <ModalDialog
        ariaLabel="Task Details"
        backdropClassName="drawer-backdrop"
        disableEscape={busy}
        onClose={onClose}
      >
        <aside className="detail-drawer">
          <div className="row-between">
            <div>
              <div
                className="row-wrap"
                style={{ gap: 6, alignItems: "center" }}
              >
                <EntityKeyBadge
                  id={detail?.task.id ?? taskId}
                  size="md"
                  stopPropagation={false}
                />
                <strong>{detail?.task.title ?? "Task Inspector"}</strong>
              </div>
              {detail ? (
                <div className="row-wrap" style={{ marginTop: 4 }}>
                  <span className="badge">{detail.stageRole}</span>
                  <span className={`badge ${detail.task.priority}`}>
                    {detail.task.priority}
                  </span>
                  {detail.task.blocked ? (
                    <span className="badge red">Blocked</span>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button type="button" onClick={onClose}>
              Close
            </button>
          </div>

          <div
            className="segmented"
            role="tablist"
            aria-label="Task drawer tabs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "details"}
              aria-pressed={tab === "details"}
              onClick={() => setTab("details")}
            >
              Details
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "links"}
              aria-pressed={tab === "links"}
              onClick={() => setTab("links")}
            >
              Links &amp; Git
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              aria-pressed={tab === "history"}
              onClick={() => setTab("history")}
            >
              History &amp; Agent
            </button>
          </div>

          {loading && !detail ? (
            <div style={{ color: "var(--text-muted)" }}>Loading task...</div>
          ) : error ? (
            <div role="alert" style={{ color: "var(--accent-red)" }}>
              {error}
            </div>
          ) : !detail ? null : tab === "details" ? (
            <form
              className="stack-md"
              onSubmit={(e) => void handleSaveDetails(e)}
            >
              <label className="stack-sm">
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Title
                </span>
                <input
                  type="text"
                  className="field-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Priority
                </span>
                <select
                  className="field-select"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as TaskPriority)}
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Description
                </span>
                <textarea
                  className="field-textarea"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Acceptance Criteria
                </span>
                <textarea
                  className="field-textarea"
                  value={acceptanceCriteria}
                  onChange={(e) => setAcceptanceCriteria(e.target.value)}
                />
              </label>

              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={blocked}
                  onChange={(e) => {
                    const nextBlocked = e.target.checked;
                    setBlocked(nextBlocked);
                    if (!nextBlocked) {
                      setBlockerError(null);
                    }
                  }}
                />
                Blocked
              </label>

              {blocked ? (
                <div className="stack-sm">
                  <input
                    type="text"
                    className="field-input"
                    placeholder="Blocker reason..."
                    aria-invalid={blockerError !== null}
                    value={blockerReason}
                    onChange={(e) => {
                      setBlockerReason(e.target.value);
                      if (e.target.value.trim()) {
                        setBlockerError(null);
                      }
                    }}
                  />
                  {blockerError ? (
                    <div
                      role="alert"
                      style={{ color: "var(--accent-red)", fontSize: 11 }}
                    >
                      {blockerError}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="stack-sm">
                <strong style={{ fontSize: 12 }}>Checklist</strong>
                {detail.checklist.map((item) => (
                  <label
                    key={item.id}
                    style={{ display: "flex", alignItems: "center", gap: 6 }}
                  >
                    <input
                      type="checkbox"
                      checked={item.done}
                      disabled={busy}
                      onChange={() => void handleToggleChecklist(item.id)}
                    />
                    <span
                      style={{
                        textDecoration: item.done ? "line-through" : undefined,
                      }}
                    >
                      {item.text}
                    </span>
                  </label>
                ))}
                <div className="row-wrap">
                  <input
                    type="text"
                    className="field-input"
                    style={{ flex: 1 }}
                    placeholder="Add checklist item..."
                    value={newChecklistText}
                    onChange={(e) => setNewChecklistText(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={busy || !newChecklistText.trim()}
                    onClick={() => void handleAddChecklist()}
                  >
                    Add
                  </button>
                </div>
              </div>

              {columns.length > 0 && detail.task.archivedAt === null ? (
                <label className="stack-sm">
                  <span
                    style={{ fontSize: 12, color: "var(--text-secondary)" }}
                  >
                    Column
                  </span>
                  <select
                    aria-label="Task column"
                    className="field-select"
                    value={detail.task.columnId}
                    disabled={busy}
                    onChange={(e) => void handleMoveToColumn(e.target.value)}
                  >
                    {columns.map((col) => (
                      <option key={col.id} value={col.id}>
                        {col.title} ({col.role})
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <div className="row-wrap">
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || !title.trim()}
                >
                  Save Changes
                </button>
                {detail.stageRole !== "done" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCompleteTask()}
                  >
                    Complete Task
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReopenTask()}
                  >
                    Reopen Task
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleArchiveToggle()}
                >
                  {detail.task.archivedAt === null ? "Archive" : "Restore"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDeleteOpen(true)}
                >
                  Delete
                </button>
              </div>

              {confirmDeleteOpen ? (
                <div
                  className="timeline-item stack-sm"
                  role="alertdialog"
                  aria-label="Confirm task deletion"
                  style={{ borderColor: "var(--accent-red)" }}
                >
                  <strong style={{ fontSize: 12, color: "var(--accent-red)" }}>
                    Permanently delete &ldquo;{detail.task.title}&rdquo;?
                  </strong>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    This action is permanent and removes the task and its entity
                    links. You can archive the task instead to keep it
                    recoverable.
                  </div>
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => void handleDeleteTask()}
                    >
                      Confirm Delete
                    </button>
                    {detail.task.archivedAt === null ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleArchiveToggle()}
                      >
                        Archive Instead
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteOpen(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </form>
          ) : tab === "links" ? (
            <div className="stack-md">
              <div className="stack-sm">
                <strong style={{ fontSize: 12 }}>Linked Files</strong>
                {detail.task.linkedFiles.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No linked files.
                  </div>
                ) : (
                  detail.task.linkedFiles.map((file) => (
                    <div key={file} className="timeline-item mono">
                      {file}
                    </div>
                  ))
                )}
              </div>

              <div className="stack-sm">
                <strong style={{ fontSize: 12 }}>Entity Links</strong>
                {detail.entityLinks.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No entity links.
                  </div>
                ) : (
                  detail.entityLinks.map((link) => {
                    const isSourceCurrent =
                      link.sourceType === "task" &&
                      link.sourceId === detail.task.id;
                    const peerType = isSourceCurrent
                      ? link.targetType
                      : link.sourceType;
                    const peerId = isSourceCurrent
                      ? link.targetId
                      : link.sourceId;
                    const canOpenPeer =
                      (peerType === "task" && onNavigateTask !== undefined) ||
                      (peerType === "idea" && onNavigateIdea !== undefined);
                    return (
                      <div
                        key={link.id}
                        className="timeline-item row-between"
                        style={{ gap: 8 }}
                      >
                        <div className="row-wrap" style={{ gap: 6 }}>
                          <span className="badge">{link.relation}</span>
                          <EntityKeyBadge id={link.sourceId} />
                          <span style={{ color: "var(--text-muted)" }}>→</span>
                          <EntityKeyBadge id={link.targetId} />
                        </div>
                        {canOpenPeer ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (peerType === "task") {
                                onNavigateTask?.(peerId);
                              } else if (peerType === "idea") {
                                onNavigateIdea?.(peerId);
                              }
                            }}
                          >
                            Open {peerId}
                          </button>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="stack-sm">
                <strong style={{ fontSize: 12 }}>Git Activity</strong>
                {detail.gitLinks.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No Git events recorded for this task.
                  </div>
                ) : (
                  detail.gitLinks.map((evt) => (
                    <div key={evt.id} className="timeline-item">
                      <div className="row-between">
                        <span className="badge teal">{evt.eventType}</span>
                        <span className="mono">{evt.createdAt}</span>
                      </div>
                      <div>{evt.summary}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="stack-md">
              {hasShellAction ? (
                <div className="timeline-item stack-sm">
                  <div className="row-between">
                    <strong>Column Shell Action</strong>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => void handleRunShellAction()}
                    >
                      Run Shell Action
                    </button>
                  </div>
                  <div className="mono" style={{ color: "var(--text-muted)" }}>
                    {currentColumn.action?.type === "shell_command"
                      ? currentColumn.action.command
                      : ""}
                  </div>
                  {shellResult ? (
                    <div className="stack-sm mono">
                      <div>
                        Exit: {shellResult.exitCode ?? "timeout"} (
                        {shellResult.durationMs}ms)
                      </div>
                      {shellResult.stdout ? (
                        <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                          {shellResult.stdout}
                        </pre>
                      ) : null}
                      {shellResult.stderr ? (
                        <pre
                          style={{
                            margin: 0,
                            whiteSpace: "pre-wrap",
                            color: "var(--accent-red)",
                          }}
                        >
                          {shellResult.stderr}
                        </pre>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="stack-sm">
                <strong style={{ fontSize: 12 }}>Latest Checkpoint</strong>
                {detail.latestCheckpoint ? (
                  <div className="timeline-item stack-sm">
                    <div className="row-between">
                      <span className="badge teal">
                        freshness: {detail.latestCheckpoint.freshness}
                      </span>
                      <span className="mono">
                        {detail.latestCheckpoint.createdAt}
                      </span>
                    </div>
                    <div>
                      <strong>Objective:</strong>{" "}
                      {detail.latestCheckpoint.objective}
                    </div>
                    <div>
                      <strong>Next action:</strong>{" "}
                      {detail.latestCheckpoint.nextAction}
                    </div>
                    {detail.latestCheckpoint.stalenessReasons.length > 0 ? (
                      <div style={{ color: "var(--accent-amber-soft)" }}>
                        Stale:{" "}
                        {detail.latestCheckpoint.stalenessReasons.join(", ")}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No session checkpoint recorded yet.
                  </div>
                )}
              </div>

              <div className="stack-sm">
                <strong style={{ fontSize: 12 }}>Task Lifecycle History</strong>
                {timelineLoading && timelineItems.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    Loading lifecycle events...
                  </div>
                ) : timelineError ? (
                  <div
                    role="alert"
                    style={{ color: "var(--accent-red)", fontSize: 12 }}
                  >
                    {timelineError}
                  </div>
                ) : timelineItems.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No lifecycle events recorded yet.
                  </div>
                ) : (
                  <div className="stack-sm">
                    {timelineItems.map((evt) => (
                      <div key={evt.id} className="timeline-item stack-sm">
                        <div className="row-between">
                          <span className="badge">{evt.eventType}</span>
                          <span className="mono">{evt.createdAt}</span>
                        </div>
                        <div>{evt.summary}</div>
                        <div
                          style={{ fontSize: 11, color: "var(--text-muted)" }}
                        >
                          {evt.actorType}:{evt.actorId}
                        </div>
                      </div>
                    ))}
                    {timelineAppendError ? (
                      <div
                        role="alert"
                        className="row-between"
                        style={{ color: "var(--accent-red)", fontSize: 12 }}
                      >
                        <span>{timelineAppendError}</span>
                        <button
                          type="button"
                          disabled={timelineLoadingMore}
                          onClick={() => void loadTaskTimeline(timelineCursor)}
                        >
                          Retry
                        </button>
                      </div>
                    ) : null}
                    {timelineCursor ? (
                      <button
                        type="button"
                        disabled={timelineLoadingMore}
                        onClick={() => void loadTaskTimeline(timelineCursor)}
                      >
                        {timelineLoadingMore
                          ? "Loading..."
                          : "Load More History"}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>

              <div className="stack-sm">
                <div className="row-between">
                  <strong style={{ fontSize: 12 }}>Execution Runs</strong>
                  <label
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 11,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={allowDoneOnApprove}
                      onChange={(e) => setAllowDoneOnApprove(e.target.checked)}
                    />
                    Move to Done on approve
                  </label>
                </div>
                {detail.runs.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No execution runs yet.
                  </div>
                ) : (
                  detail.runs.map((run) => (
                    <div key={run.id} className="timeline-item stack-sm">
                      <div className="row-between">
                        <span className="mono">{run.id}</span>
                        <span
                          className={`badge ${
                            run.status === "awaiting_review"
                              ? "amber"
                              : run.status === "failed"
                                ? "red"
                                : "blue"
                          }`}
                        >
                          {run.status}
                        </span>
                      </div>
                      {run.summary ? <div>{run.summary}</div> : null}
                      {run.status === "awaiting_review" ? (
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          onClick={() => void handleApproveRun(run.id)}
                        >
                          Approve Run
                        </button>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </aside>
      </ModalDialog>
      {pendingIncompleteAction && detail ? (
        <IncompleteChecklistModal
          taskId={detail.task.id}
          taskTitle={detail.task.title}
          uncheckedItems={detail.checklist.filter((item) => !item.done)}
          submitting={busy}
          onCancel={() => setPendingIncompleteAction(null)}
          onConfirm={() => void handleConfirmIncompleteAction()}
        />
      ) : null}
    </>
  );
}
