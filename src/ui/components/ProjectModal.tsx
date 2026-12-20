import type React from "react";
import { useEffect, useRef, useState } from "react";
import type { McpToolCaller, ProjectSummary } from "../services/mcpClient";
import type {
  ProjectCreateResponse,
  ProjectDeleteResponse,
  ProjectUpdateResponse,
  WorkspacePickResult,
} from "../services/domainTypes";
import { ModalDialog } from "./ModalDialog";

export type ProjectModalMode = "create" | "settings";

export interface ProjectModalProps {
  readonly mode: ProjectModalMode;
  readonly client: McpToolCaller;
  readonly project?: ProjectSummary | null;
  readonly canDelete?: boolean;
  readonly onClose: () => void;
  readonly onSaved: (
    projectId: string,
    mode: ProjectModalMode,
  ) => Promise<void>;
  readonly onDeleted?: (
    projectId: string,
    projectName: string,
  ) => Promise<void>;
}

const FALLBACK_REASON_LABELS: Readonly<Record<string, string>> = {
  ci_environment:
    "Native folder picker is disabled in CI environments. Enter a local workspace path manually.",
  ssh_remote_session:
    "Native folder picker is unavailable over SSH. Enter a local workspace path manually.",
  no_display_server:
    "No desktop display server detected. Enter a local workspace path manually.",
  picker_binary_not_found:
    "No native folder picker binary was found on this system. Enter a local workspace path manually.",
  unsupported_platform:
    "Native folder picker is not supported on this platform. Enter a local workspace path manually.",
  picker_timeout:
    "Native folder picker timed out. Enter a local workspace path manually.",
};

function formatFallbackReason(reason: string | null): string {
  if (!reason) {
    return "Native folder picker is unavailable. Enter a local workspace path manually.";
  }
  return (
    FALLBACK_REASON_LABELS[reason] ??
    `Native folder picker is unavailable (${reason}). Enter a local workspace path manually.`
  );
}

export function ProjectModal({
  mode,
  client,
  project = null,
  canDelete = true,
  onClose,
  onSaved,
  onDeleted,
}: ProjectModalProps): React.ReactElement {
  const [name, setName] = useState<string>(
    mode === "settings" ? (project?.name ?? "") : "",
  );
  const [keyPrefix, setKeyPrefix] = useState<string>(
    mode === "settings" ? (project?.keyPrefix ?? "PRJ") : "PRJ",
  );
  const [description, setDescription] = useState<string>(
    mode === "settings" ? (project?.description ?? "") : "",
  );
  const [workspacePath, setWorkspacePath] = useState<string>(
    mode === "settings" ? (project?.workspacePath ?? "") : "",
  );
  const [showManualPath, setShowManualPath] = useState<boolean>(false);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [pickingWorkspace, setPickingWorkspace] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [confirmingDelete, setConfirmingDelete] = useState<boolean>(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState<string>("");
  const [deleting, setDeleting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const manualInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (showManualPath && fallbackReason !== null) {
      manualInputRef.current?.focus();
    }
  }, [showManualPath, fallbackReason]);

  const handleBrowseWorkspace = async (): Promise<void> => {
    if (pickingWorkspace || submitting) return;
    setPickingWorkspace(true);
    setError(null);
    try {
      const result = await client.callTool<WorkspacePickResult>(
        "ui_pick_workspace",
        {
          prompt:
            mode === "create"
              ? "Select workspace directory for new project"
              : "Select project workspace directory",
        },
      );

      if (result.cancelled) {
        // TU-3 contract: silent cancellation, no error, preserve current value.
        return;
      }

      if (result.fallbackRequired) {
        setShowManualPath(true);
        setFallbackReason(result.reason ?? "picker_unavailable");
        return;
      }

      if (result.path) {
        setWorkspacePath(result.path);
        setFallbackReason(null);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to invoke workspace picker",
      );
    } finally {
      setPickingWorkspace(false);
    }
  };

  const handleSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (submitting || pickingWorkspace) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Project name is required.");
      return;
    }

    const trimmedPrefix = keyPrefix.trim().toUpperCase();
    if (mode === "create" && !/^[A-Z][A-Z0-9]{0,7}$/.test(trimmedPrefix)) {
      setError(
        "Key prefix must be 1 to 8 uppercase letters or digits starting with A-Z.",
      );
      return;
    }

    const normalizedPath = workspacePath.trim();
    const resolvedWorkspacePath: string | null =
      normalizedPath.length > 0 ? normalizedPath : null;

    setSubmitting(true);
    setError(null);
    try {
      if (mode === "create") {
        const created = await client.callTool<ProjectCreateResponse>(
          "ui_project_create",
          {
            name: trimmedName,
            keyPrefix: trimmedPrefix,
            description: description.trim() || undefined,
            workspacePath: resolvedWorkspacePath,
          },
        );
        await onSaved(created.project.id, "create");
        onClose();
      } else if (project) {
        const updated = await client.callTool<ProjectUpdateResponse>(
          "ui_project_update",
          {
            projectId: project.id,
            name: trimmedName,
            description: description.trim(),
            workspacePath: resolvedWorkspacePath,
          },
        );
        await onSaved(updated.project.id, "settings");
        onClose();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : mode === "create"
            ? "Failed to create project"
            : "Failed to update project settings",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteProject = async (): Promise<void> => {
    if (!project || deleting || submitting || pickingWorkspace) return;
    if (deleteConfirmText.trim() !== project.name) return;

    setDeleting(true);
    setError(null);
    try {
      const result = await client.callTool<ProjectDeleteResponse>(
        "ui_project_delete",
        { projectId: project.id },
      );
      if (onDeleted) {
        await onDeleted(result.deletedProjectId, result.deletedProjectName);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete project");
    } finally {
      setDeleting(false);
    }
  };

  const isBusy = submitting || pickingWorkspace || deleting;

  return (
    <ModalDialog
      ariaLabel={mode === "create" ? "Create Project" : "Project Settings"}
      disableEscape={isBusy}
      onClose={onClose}
    >
      <form className="modal-card wide" onSubmit={(e) => void handleSubmit(e)}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 14,
          }}
        >
          <strong>
            {mode === "create" ? "Create Project" : "Project Settings"}
          </strong>
          <button type="button" onClick={onClose} disabled={isBusy}>
            Close
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              Project Name
            </span>
            <input
              type="text"
              aria-label="Project Name"
              placeholder="e.g. Kanban Gravity V2"
              value={name}
              disabled={submitting}
              onChange={(e) => setName(e.target.value)}
              style={{
                width: "100%",
                padding: "8px 10px",
                background: "var(--bg-canvas)",
                border: "1px solid var(--border-strong)",
                borderRadius: "var(--radius-sm)",
              }}
            />
          </label>

          {mode === "create" ? (
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Key Prefix (2–10 uppercase alphanumeric)
              </span>
              <input
                type="text"
                aria-label="Key Prefix"
                placeholder="PRJ"
                value={keyPrefix}
                maxLength={8}
                disabled={submitting}
                onChange={(e) => setKeyPrefix(e.target.value.toUpperCase())}
                style={{
                  width: "100%",
                  padding: "8px 10px",
                  background: "var(--bg-canvas)",
                  border: "1px solid var(--border-strong)",
                  borderRadius: "var(--radius-sm)",
                }}
              />
            </label>
          ) : null}

          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              Description
            </span>
            <textarea
              aria-label="Project Description"
              rows={2}
              placeholder="Optional project description..."
              value={description}
              disabled={submitting}
              onChange={(e) => setDescription(e.target.value)}
              style={{
                width: "100%",
                padding: "8px 10px",
                background: "var(--bg-canvas)",
                border: "1px solid var(--border-strong)",
                borderRadius: "var(--radius-sm)",
                resize: "vertical",
              }}
            />
          </label>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              padding: 10,
              background: "var(--surface-control)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-sm)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Workspace Directory
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => void handleBrowseWorkspace()}
                  disabled={pickingWorkspace || submitting}
                >
                  {pickingWorkspace ? "Opening Picker..." : "Browse Folder..."}
                </button>
                {workspacePath ? (
                  <button
                    type="button"
                    onClick={() => setWorkspacePath("")}
                    disabled={pickingWorkspace || submitting}
                  >
                    Clear
                  </button>
                ) : null}
                {!showManualPath ? (
                  <button
                    type="button"
                    onClick={() => setShowManualPath(true)}
                    disabled={pickingWorkspace || submitting}
                  >
                    Enter Path Manually
                  </button>
                ) : null}
              </div>
            </div>

            {!showManualPath ? (
              <div
                style={{
                  fontSize: 12,
                  color: workspacePath
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                  fontFamily: "var(--font-mono)",
                  wordBreak: "break-all",
                }}
              >
                {workspacePath || "No workspace directory linked"}
              </div>
            ) : null}

            {fallbackReason !== null ? (
              <div
                role="status"
                style={{
                  fontSize: 12,
                  padding: "6px 8px",
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--accent-amber)",
                  color: "var(--text-primary)",
                  background: "var(--bg-canvas)",
                }}
              >
                {formatFallbackReason(fallbackReason)}
              </div>
            ) : null}

            {showManualPath ? (
              <label
                style={{ display: "flex", flexDirection: "column", gap: 4 }}
              >
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Manual Workspace Path (validated on save)
                </span>
                <input
                  ref={manualInputRef}
                  type="text"
                  aria-label="Workspace Path"
                  placeholder="/absolute/path/to/workspace"
                  value={workspacePath}
                  disabled={submitting}
                  onChange={(e) => setWorkspacePath(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "8px 10px",
                    fontFamily: "var(--font-mono)",
                    fontSize: 12,
                    background: "var(--bg-canvas)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: "var(--radius-sm)",
                  }}
                />
              </label>
            ) : null}
          </div>

          {error ? (
            <div
              role="alert"
              style={{
                fontSize: 12,
                padding: "8px 10px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--accent-red)",
                color: "var(--accent-red)",
              }}
            >
              {error}
            </div>
          ) : null}

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              marginTop: 4,
            }}
          >
            <button type="button" onClick={onClose} disabled={isBusy}>
              Cancel
            </button>
            <button
              type="submit"
              className="primary"
              disabled={isBusy || !name.trim()}
            >
              {submitting
                ? mode === "create"
                  ? "Creating..."
                  : "Saving..."
                : mode === "create"
                  ? "Create Project"
                  : "Save Settings"}
            </button>
          </div>

          {mode === "settings" && project ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                marginTop: 8,
                padding: 10,
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--accent-red)",
                background: "var(--surface-control)",
              }}
            >
              <strong style={{ fontSize: 12, color: "var(--accent-red)" }}>
                Danger Zone
              </strong>
              {!canDelete ? (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  Cannot delete the last remaining active project. Create
                  another active project first.
                </div>
              ) : !confirmingDelete ? (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <span
                    style={{ fontSize: 12, color: "var(--text-secondary)" }}
                  >
                    Permanently delete this project and all its tasks, ideas,
                    memory, sessions, and history.
                  </span>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setConfirmingDelete(true);
                      setDeleteConfirmText("");
                      setError(null);
                    }}
                    style={{
                      borderColor: "var(--accent-red)",
                      color: "var(--accent-red)",
                      flexShrink: 0,
                    }}
                  >
                    Delete Project
                  </button>
                </div>
              ) : (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 8 }}
                >
                  <span
                    style={{ fontSize: 12, color: "var(--text-secondary)" }}
                  >
                    Type <strong>{project.name}</strong> to confirm permanent
                    deletion:
                  </span>
                  <input
                    type="text"
                    aria-label="Confirm Project Name"
                    placeholder={project.name}
                    value={deleteConfirmText}
                    disabled={deleting}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    style={{
                      width: "100%",
                      padding: "8px 10px",
                      background: "var(--bg-canvas)",
                      border: "1px solid var(--accent-red)",
                      borderRadius: "var(--radius-sm)",
                    }}
                  />
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "flex-end",
                      gap: 8,
                    }}
                  >
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => {
                        setConfirmingDelete(false);
                        setDeleteConfirmText("");
                      }}
                    >
                      Keep Project
                    </button>
                    <button
                      type="button"
                      disabled={
                        isBusy || deleteConfirmText.trim() !== project.name
                      }
                      onClick={() => void handleDeleteProject()}
                      style={{
                        borderColor: "var(--accent-red)",
                        color: "var(--accent-red)",
                      }}
                    >
                      {deleting ? "Deleting..." : "Confirm Delete"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </form>
    </ModalDialog>
  );
}
