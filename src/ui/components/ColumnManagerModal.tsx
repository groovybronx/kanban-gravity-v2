import type React from "react";
import { useState } from "react";
import type {
  Task,
  WorkflowColumn,
  WorkflowColumnRole,
} from "../services/domainTypes";
import type { McpToolCaller } from "../services/mcpClient";
import { ModalDialog } from "./ModalDialog";

export interface ColumnManagerModalProps {
  readonly client: McpToolCaller;
  readonly projectId: string;
  readonly columns: ReadonlyArray<WorkflowColumn>;
  readonly tasks: ReadonlyArray<Task>;
  readonly onClose: () => void;
  readonly onSaved: (columns: ReadonlyArray<WorkflowColumn>) => void;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

interface EditableColumn {
  readonly key: string;
  readonly id?: string;
  readonly title: string;
  readonly role: WorkflowColumnRole;
  readonly originalRole?: WorkflowColumnRole;
  readonly color: string;
  readonly wipLimit: string;
  readonly confirmRoleChange: boolean;
}

const ROLES: ReadonlyArray<WorkflowColumnRole> = [
  "backlog",
  "active",
  "review",
  "done",
];

export function ColumnManagerModal({
  client,
  projectId,
  columns,
  tasks,
  onClose,
  onSaved,
  onNotify,
}: ColumnManagerModalProps): React.ReactElement {
  const [drafts, setDrafts] = useState<ReadonlyArray<EditableColumn>>(() =>
    [...columns]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((col) => ({
        key: col.id,
        id: col.id,
        title: col.title,
        role: col.role,
        originalRole: col.role,
        color: col.color,
        wipLimit: col.wipLimit !== null ? String(col.wipLimit) : "",
        confirmRoleChange: false,
      })),
  );
  const [deleteColumnIds, setDeleteColumnIds] = useState<ReadonlyArray<string>>(
    [],
  );
  const [reassignToColumnId, setReassignToColumnId] = useState<string>("");
  const [reassignArchivedToColumnId, setReassignArchivedToColumnId] =
    useState<string>("");
  const [saving, setSaving] = useState(false);

  const activeTasksInDeleted = tasks.filter(
    (t) => t.archivedAt === null && deleteColumnIds.includes(t.columnId),
  );
  const survivingPersisted = drafts.filter(
    (d): d is EditableColumn & { readonly id: string } =>
      typeof d.id === "string" && !deleteColumnIds.includes(d.id),
  );

  const hasUnconfirmedRoleChange = drafts.some(
    (d) =>
      d.id !== undefined &&
      d.originalRole !== undefined &&
      d.role !== d.originalRole &&
      !d.confirmRoleChange,
  );
  const needsActiveReassignment =
    deleteColumnIds.length > 0 && activeTasksInDeleted.length > 0;
  const missingReassignment =
    needsActiveReassignment &&
    !survivingPersisted.some((c) => c.id === reassignToColumnId);
  const hasBlankTitle = drafts.some((d) => d.title.trim().length === 0);
  const missingWorkflowRoles: ReadonlyArray<WorkflowColumnRole> = (
    ["backlog", "active", "done"] as const
  ).filter((role) => !drafts.some((d) => d.role === role));
  const canSave =
    !saving &&
    drafts.length > 0 &&
    !hasBlankTitle &&
    missingWorkflowRoles.length === 0 &&
    !hasUnconfirmedRoleChange &&
    !missingReassignment;

  const updateDraft = (key: string, patch: Partial<EditableColumn>): void => {
    setDrafts((prev) =>
      prev.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  };

  const moveDraft = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= drafts.length) return;
    setDrafts((prev) => {
      const next = [...prev];
      const moved = next[index];
      if (!moved) return prev;
      next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const addDraft = (): void => {
    const key = `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setDrafts((prev) => [
      ...prev,
      {
        key,
        title: "New Column",
        role: "active",
        color: "#4f8bff",
        wipLimit: "",
        confirmRoleChange: false,
      },
    ]);
  };

  const removeDraft = (draft: EditableColumn): void => {
    setDrafts((prev) => prev.filter((item) => item.key !== draft.key));
    if (draft.id) {
      setDeleteColumnIds((prev) =>
        prev.includes(draft.id!) ? prev : [...prev, draft.id!],
      );
      if (reassignToColumnId === draft.id) {
        setReassignToColumnId("");
      }
      if (reassignArchivedToColumnId === draft.id) {
        setReassignArchivedToColumnId("");
      }
    }
  };

  const handleSave = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        projectId,
        columns: drafts.map((d, idx) => {
          const parsedWip = d.wipLimit.trim();
          const wipLimit =
            parsedWip.length > 0 ? Number.parseInt(parsedWip, 10) : null;
          return {
            ...(d.id ? { id: d.id } : {}),
            title: d.title.trim(),
            role: d.role,
            color: d.color,
            sortOrder: idx,
            wipLimit: Number.isFinite(wipLimit) ? wipLimit : null,
            ...(d.id && d.originalRole && d.role !== d.originalRole
              ? { confirmRoleChange: d.confirmRoleChange }
              : {}),
          };
        }),
      };
      if (deleteColumnIds.length > 0) {
        payload.deleteColumnIds = deleteColumnIds;
      }
      if (needsActiveReassignment) {
        payload.reassignToColumnId = reassignToColumnId;
      }
      if (
        deleteColumnIds.length > 0 &&
        reassignArchivedToColumnId.trim().length > 0
      ) {
        payload.reassignArchivedToColumnId = reassignArchivedToColumnId;
      }

      const res = await client.callTool<{
        readonly columns: ReadonlyArray<WorkflowColumn>;
      }>("ui_workflow_save_columns", payload);
      onNotify("Workflow columns saved");
      onSaved(res.columns ?? []);
      onClose();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to save columns",
        true,
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      ariaLabel="Manage Workflow Columns"
      backdropClassName="modal-backdrop"
      disableEscape={saving}
      onClose={onClose}
    >
      <form
        className="modal-card wide stack-md"
        onSubmit={(e) => void handleSave(e)}
      >
        <div className="row-between">
          <strong>Manage Workflow Columns</strong>
          <button type="button" onClick={onClose} disabled={saving}>
            Close
          </button>
        </div>

        <div className="stack-sm">
          {drafts.map((draft, idx) => {
            const roleChanged =
              draft.id !== undefined &&
              draft.originalRole !== undefined &&
              draft.role !== draft.originalRole;
            const activeCount = draft.id
              ? tasks.filter(
                  (t) => t.archivedAt === null && t.columnId === draft.id,
                ).length
              : 0;

            return (
              <div key={draft.key} className="timeline-item stack-sm">
                <div className="row-wrap">
                  <input
                    type="text"
                    aria-label={`Column ${idx + 1} title`}
                    className="field-input"
                    style={{ flex: "1 1 140px" }}
                    value={draft.title}
                    onChange={(e) =>
                      updateDraft(draft.key, { title: e.target.value })
                    }
                  />
                  <select
                    aria-label={`Column ${idx + 1} role`}
                    className="app-select"
                    value={draft.role}
                    onChange={(e) =>
                      updateDraft(draft.key, {
                        role: e.target.value as WorkflowColumnRole,
                        confirmRoleChange: false,
                      })
                    }
                  >
                    {ROLES.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    aria-label={`Column ${idx + 1} WIP limit`}
                    placeholder="WIP"
                    className="field-input"
                    style={{ width: 72 }}
                    value={draft.wipLimit}
                    onChange={(e) =>
                      updateDraft(draft.key, { wipLimit: e.target.value })
                    }
                  />
                  <button
                    type="button"
                    aria-label={`Move ${draft.title} up`}
                    disabled={idx === 0}
                    onClick={() => moveDraft(idx, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${draft.title} down`}
                    disabled={idx === drafts.length - 1}
                    onClick={() => moveDraft(idx, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${draft.title}`}
                    disabled={drafts.length <= 1}
                    onClick={() => removeDraft(draft)}
                  >
                    Delete
                  </button>
                </div>

                {activeCount > 0 ? (
                  <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {activeCount} active task(s)
                  </div>
                ) : null}

                {roleChanged ? (
                  <div className="stack-sm">
                    <div
                      style={{
                        fontSize: 11,
                        color: "var(--accent-amber-soft)",
                      }}
                    >
                      Every task in this column will acquire the &ldquo;
                      {draft.role}&rdquo; business stage (was &ldquo;
                      {draft.originalRole}&rdquo;).
                      {draft.role === "done"
                        ? " Moving a column to Done marks its tasks as completed."
                        : ""}
                    </div>
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12,
                        color: "var(--accent-amber-soft)",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={draft.confirmRoleChange}
                        onChange={(e) =>
                          updateDraft(draft.key, {
                            confirmRoleChange: e.target.checked,
                          })
                        }
                      />
                      Confirm role change from {draft.originalRole} to{" "}
                      {draft.role} (POD-03)
                    </label>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        <button type="button" onClick={addDraft} disabled={saving}>
          + Add Column
        </button>

        {missingWorkflowRoles.length > 0 ? (
          <div
            role="alert"
            className="attention-item severity-red"
            style={{ fontSize: 12 }}
          >
            Workflow requires at least one column for each role:{" "}
            {missingWorkflowRoles.join(", ")}.
          </div>
        ) : null}

        {deleteColumnIds.length > 0 ? (
          <div
            className="attention-item severity-amber"
            style={{ flexDirection: "column", alignItems: "stretch" }}
          >
            <strong>Column Deletion Reassignment (POD-02)</strong>
            {needsActiveReassignment ? (
              <div className="stack-sm">
                <div style={{ fontSize: 12 }}>
                  {activeTasksInDeleted.length} active task(s) must be
                  reassigned to a surviving column before deletion.
                </div>
                <select
                  aria-label="Reassign active tasks to"
                  className="field-select"
                  value={reassignToColumnId}
                  onChange={(e) => setReassignToColumnId(e.target.value)}
                >
                  <option value="">Select destination column...</option>
                  {survivingPersisted.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.title} ({col.role})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="stack-sm">
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  No active tasks in deleted column(s). Any archived tasks will
                  preserve their legacyColumnTitle and legacyColumnRole via
                  guided fallback.
                </div>
                <select
                  aria-label="Reassign archived tasks to (optional)"
                  className="field-select"
                  value={reassignArchivedToColumnId}
                  onChange={(e) =>
                    setReassignArchivedToColumnId(e.target.value)
                  }
                >
                  <option value="">Default same-role / backlog fallback</option>
                  {survivingPersisted.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.title} ({col.role})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        ) : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!canSave}>
            {saving ? "Saving..." : "Save Columns"}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
