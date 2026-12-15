import type React from "react";
import { useState } from "react";
import type {
  Idea,
  IdeaStatus,
  TaskPriority,
  WorkflowColumn,
} from "../services/domainTypes";
import type { McpToolCaller } from "../services/mcpClient";

export interface IdeaDetailDrawerProps {
  readonly client: McpToolCaller;
  readonly projectId: string;
  readonly idea: Idea;
  readonly columns: ReadonlyArray<WorkflowColumn>;
  readonly onClose: () => void;
  readonly onMutated: () => Promise<void>;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

const IDEA_STATUSES: ReadonlyArray<IdeaStatus> = [
  "captured",
  "exploring",
  "promoted",
  "archived",
];

const PRIORITIES: ReadonlyArray<TaskPriority> = [
  "low",
  "medium",
  "high",
  "critical",
];

export function IdeaDetailDrawer({
  client,
  projectId,
  idea,
  columns,
  onClose,
  onMutated,
  onNotify,
}: IdeaDetailDrawerProps): React.ReactElement {
  const [title, setTitle] = useState(idea.title);
  const [summary, setSummary] = useState(idea.summary);
  const [explorationNotes, setExplorationNotes] = useState(
    idea.explorationNotes,
  );
  const [status, setStatus] = useState<IdeaStatus>(idea.status);
  const [priority, setPriority] = useState<TaskPriority>(idea.priority);
  const [pinned, setPinned] = useState(idea.pinned);
  const [promoteTitle, setPromoteTitle] = useState(idea.title);
  const [promoteColumnId, setPromoteColumnId] = useState<string>(
    columns.find((c) => c.role !== "done")?.id ?? "",
  );
  const [busy, setBusy] = useState(false);

  const nonDoneColumns = columns.filter((c) => c.role !== "done");

  const handleSave = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      await client.callTool("idea_update", {
        projectId,
        ideaId: idea.id,
        title: title.trim(),
        summary,
        explorationNotes,
        status,
        priority,
        pinned,
      });
      onNotify("Idea updated");
      await onMutated();
      onClose();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to update idea",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveToggle = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const archived = idea.archivedAt === null;
    try {
      await client.callTool("idea_update", {
        projectId,
        ideaId: idea.id,
        archived,
      });
      onNotify(archived ? "Idea archived" : "Idea restored");
      await onMutated();
      onClose();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to update idea",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePromote = async (): Promise<void> => {
    if (!promoteTitle.trim() || busy) return;
    setBusy(true);
    try {
      await client.callTool("idea_promote", {
        projectId,
        ideaId: idea.id,
        tasks: [
          {
            title: promoteTitle.trim(),
            description: summary || undefined,
            columnId: promoteColumnId || undefined,
            priority,
          },
        ],
      });
      onNotify("Idea promoted to task");
      await onMutated();
      onClose();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to promote idea",
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Idea Details"
    >
      <aside className="detail-drawer">
        <div className="row-between">
          <div>
            <strong>{idea.title}</strong>
            <div className="row-wrap" style={{ marginTop: 4 }}>
              <span className="badge indigo">{idea.status}</span>
              <span className={`badge ${idea.priority}`}>{idea.priority}</span>
            </div>
          </div>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <form className="stack-md" onSubmit={(e) => void handleSave(e)}>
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

          <div className="row-wrap">
            <label className="stack-sm" style={{ flex: 1 }}>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                Status
              </span>
              <select
                className="field-select"
                value={status}
                onChange={(e) => setStatus(e.target.value as IdeaStatus)}
              >
                {IDEA_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>

            <label className="stack-sm" style={{ flex: 1 }}>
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
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input
              type="checkbox"
              checked={pinned}
              onChange={(e) => setPinned(e.target.checked)}
            />
            Pinned
          </label>

          <label className="stack-sm">
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Summary
            </span>
            <textarea
              className="field-textarea"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
            />
          </label>

          <label className="stack-sm">
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Exploration Notes
            </span>
            <textarea
              className="field-textarea"
              value={explorationNotes}
              onChange={(e) => setExplorationNotes(e.target.value)}
            />
          </label>

          <div className="row-wrap">
            <button
              type="submit"
              className="primary"
              disabled={busy || !title.trim()}
            >
              Save Idea
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleArchiveToggle()}
            >
              {idea.archivedAt === null ? "Archive" : "Restore"}
            </button>
          </div>
        </form>

        <div className="timeline-item stack-sm">
          <strong style={{ fontSize: 12 }}>Promote to Task</strong>
          <input
            type="text"
            aria-label="Promoted task title"
            className="field-input"
            value={promoteTitle}
            onChange={(e) => setPromoteTitle(e.target.value)}
          />
          {nonDoneColumns.length > 0 ? (
            <select
              aria-label="Target column for promoted task"
              className="field-select"
              value={promoteColumnId}
              onChange={(e) => setPromoteColumnId(e.target.value)}
            >
              {nonDoneColumns.map((col) => (
                <option key={col.id} value={col.id}>
                  {col.title} ({col.role})
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            className="primary"
            disabled={busy || !promoteTitle.trim()}
            onClick={() => void handlePromote()}
          >
            Promote Idea
          </button>
        </div>
      </aside>
    </div>
  );
}
