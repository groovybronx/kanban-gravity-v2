import type React from "react";
import type { TaskChecklistItem } from "../services/domainTypes.js";
import { EntityKeyBadge } from "./EntityKeyBadge.js";
import { ModalDialog } from "./ModalDialog.js";

interface IncompleteChecklistModalProps {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly uncheckedItems: ReadonlyArray<TaskChecklistItem>;
  readonly submitting?: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

const MAX_PREVIEW_ITEMS = 5;

export const IncompleteChecklistModal: React.FC<
  IncompleteChecklistModalProps
> = ({
  taskId,
  taskTitle,
  uncheckedItems,
  submitting = false,
  onCancel,
  onConfirm,
}) => {
  const preview = uncheckedItems.slice(0, MAX_PREVIEW_ITEMS);
  const remaining = uncheckedItems.length - preview.length;

  return (
    <ModalDialog
      ariaLabel="Incomplete checklist warning"
      disableEscape={submitting}
      onClose={onCancel}
    >
      <div className="modal-card">
        <div className="row-between" style={{ marginBottom: 10 }}>
          <strong style={{ color: "var(--accent-amber)" }}>
            Incomplete Checklist ({uncheckedItems.length} remaining)
          </strong>
          <EntityKeyBadge id={taskId} stopPropagation={false} />
        </div>

        <p style={{ fontSize: 13, marginBottom: 10 }}>
          <strong>{taskTitle}</strong> still has{" "}
          <strong>
            {uncheckedItems.length}{" "}
            {uncheckedItems.length === 1 ? "unchecked item" : "unchecked items"}
          </strong>
          . Are you sure you want to mark it as Done?
        </p>

        <ul className="checklist-warning-list">
          {preview.map((item) => (
            <li key={item.id}>{item.text}</li>
          ))}
          {remaining > 0 && (
            <li style={{ color: "var(--text-muted)", fontStyle: "italic" }}>
              +{remaining} more unchecked {remaining === 1 ? "item" : "items"}
            </li>
          )}
        </ul>

        <div
          className="row-gap"
          style={{ justifyContent: "flex-end", marginTop: 14 }}
        >
          <button
            type="button"
            className="btn-secondary"
            disabled={submitting}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={submitting}
            onClick={onConfirm}
          >
            {submitting ? "Completing..." : "Complete Anyway"}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
};
