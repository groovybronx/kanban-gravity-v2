import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { defaultMcpClient, type McpToolCaller } from "../services/mcpClient";
import { useProjectSync } from "../hooks/useProjectSync";
import { OverviewView, type TaskDrawerTab } from "../components/OverviewView";
import { WorkView } from "../components/WorkView";

export type AppTab = "overview" | "work" | "memory" | "chat";

type ActiveModal = "search" | "capture" | null;

export interface AppShellProps {
  readonly client?: McpToolCaller;
}

const TABS: ReadonlyArray<{ readonly id: AppTab; readonly label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "work", label: "Work" },
  { id: "memory", label: "Project Memory" },
  { id: "chat", label: "Chat" },
];

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `qc-${crypto.randomUUID()}`;
  }
  return `qc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function AppShell({
  client = defaultMcpClient,
}: AppShellProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<AppTab>("overview");
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [pendingTaskTarget, setPendingTaskTarget] = useState<{
    readonly projectId: string;
    readonly taskId: string;
    readonly tab: TaskDrawerTab;
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [captureTitle, setCaptureTitle] = useState("");
  const [captureSubmitting, setCaptureSubmitting] = useState(false);
  const [toast, setToast] = useState<{
    readonly message: string;
    readonly isError?: boolean;
  } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const captureInFlightRef = useRef(false);
  const captureIdempotencyKeyRef = useRef<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);

  const { projects, activeProject, loading, error, selectProject, refresh } =
    useProjectSync(client);

  const openModal = useCallback((modal: Exclude<ActiveModal, null>) => {
    const current = document.activeElement;
    if (current instanceof HTMLElement) {
      openerRef.current = current;
    }
    if (modal === "capture") {
      captureIdempotencyKeyRef.current = createIdempotencyKey();
    }
    setActiveModal(modal);
  }, []);

  const closeModal = useCallback(() => {
    setActiveModal(null);
    captureIdempotencyKeyRef.current = null;
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener && opener.isConnected) {
      opener.focus();
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (activeModal === "search") {
          closeModal();
        } else {
          openModal("search");
        }
        return;
      }

      if (event.key === "Escape" && activeModal !== null) {
        event.preventDefault();
        closeModal();
        return;
      }

      if (event.key === "Tab" && activeModal !== null && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = document.activeElement;

        if (!modalRef.current.contains(current)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
          return;
        }

        if (event.shiftKey && current === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && current === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeModal, closeModal, openModal]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const showToast = useCallback((message: string, isError = false) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ message, isError });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 3500);
  }, []);

  const handleQuickCapture = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedTitle = captureTitle.trim();
    if (!activeProject || !trimmedTitle || captureInFlightRef.current) return;

    captureInFlightRef.current = true;
    setCaptureSubmitting(true);
    const idempotencyKey =
      captureIdempotencyKeyRef.current ?? createIdempotencyKey();
    captureIdempotencyKeyRef.current = idempotencyKey;

    try {
      await client.callTool("task_create", {
        projectId: activeProject.id,
        title: trimmedTitle,
        idempotencyKey,
      });
      setCaptureTitle("");
      closeModal();
      showToast("Task captured");
      await refresh();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to create task",
        true,
      );
    } finally {
      captureInFlightRef.current = false;
      setCaptureSubmitting(false);
    }
  };

  const isModalOpen = activeModal !== null;

  return (
    <div className="app-shell">
      <div
        className="app-shell"
        aria-hidden={isModalOpen || undefined}
        inert={isModalOpen ? true : undefined}
      >
        <header className="app-header">
          <div className="app-header-left">
            <span className="app-brand">Kanban Gravity</span>
            <select
              aria-label="Active project"
              className="app-select"
              value={activeProject?.id ?? ""}
              onChange={(e) => {
                if (e.target.value) {
                  setPendingTaskTarget((prev) =>
                    prev && prev.projectId !== e.target.value ? null : prev,
                  );
                  void selectProject(e.target.value);
                }
              }}
            >
              {projects.length === 0 ? (
                <option value="">No projects</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))
              )}
            </select>
            {activeProject ? (
              <span style={{ color: "var(--text-muted)", fontSize: "11px" }}>
                {activeProject.keyPrefix} · rev {activeProject.projectRevision}
              </span>
            ) : null}
          </div>
          <div className="app-header-right">
            <button
              type="button"
              onClick={() => openModal("search")}
              title="Global Search (⌘K)"
            >
              ⌘K Search
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => openModal("capture")}
              disabled={!activeProject}
            >
              + New
            </button>
          </div>
        </header>

        <nav
          className="app-tabs"
          role="tablist"
          aria-label="Workspace sections"
        >
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="app-tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <main className="app-main">
          {loading && !activeProject ? (
            <div className="glass-panel">Loading workspace...</div>
          ) : error ? (
            <div
              className="glass-panel"
              role="alert"
              style={{ borderColor: "var(--accent-red)" }}
            >
              <strong>Connection error:</strong> {error}
            </div>
          ) : !activeProject ? (
            <div className="glass-panel">
              <strong>No active project</strong>
              <p style={{ color: "var(--text-muted)", marginTop: 6 }}>
                Create or open a project via MCP to begin.
              </p>
            </div>
          ) : activeTab === "overview" ? (
            <OverviewView
              key={activeProject.id}
              client={client}
              project={activeProject}
              onOpenTask={(taskId, initialTab = "details") => {
                setPendingTaskTarget({
                  projectId: activeProject.id,
                  taskId,
                  tab: initialTab,
                });
                setActiveTab("work");
              }}
              onNavigateTab={(tab) => setActiveTab(tab)}
            />
          ) : activeTab === "work" ? (
            <WorkView
              key={activeProject.id}
              client={client}
              project={activeProject}
              initialTaskId={
                pendingTaskTarget?.projectId === activeProject.id
                  ? pendingTaskTarget.taskId
                  : null
              }
              initialTaskTab={
                pendingTaskTarget?.projectId === activeProject.id
                  ? pendingTaskTarget.tab
                  : "details"
              }
              onClearInitialTask={() => setPendingTaskTarget(null)}
              onProjectMutated={refresh}
              onNotify={showToast}
            />
          ) : (
            <div className="glass-panel">
              <h2 style={{ margin: "0 0 8px", fontSize: 15 }}>
                {TABS.find((t) => t.id === activeTab)?.label} —{" "}
                {activeProject.name}
              </h2>
              <p style={{ margin: 0, color: "var(--text-muted)" }}>
                {activeTab === "memory" &&
                  "7-theme project memory, revisions, and governance."}
                {activeTab === "chat" &&
                  "General & scoped threads with instruction dispatch."}
              </p>
            </div>
          )}
        </main>
      </div>

      {activeModal === "search" ? (
        <div
          ref={modalRef}
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Global Search"
        >
          <div className="modal-card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginBottom: 10,
              }}
            >
              <strong>Global Search</strong>
              <button type="button" onClick={closeModal}>
                Close
              </button>
            </div>
            <input
              type="search"
              autoFocus
              placeholder="Search tasks, ideas, memory..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{
                width: "100%",
                padding: "8px 10px",
                background: "var(--bg-canvas)",
                border: "1px solid var(--border-strong)",
                borderRadius: "var(--radius-sm)",
              }}
            />
          </div>
        </div>
      ) : null}

      {activeModal === "capture" ? (
        <div
          ref={modalRef}
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Quick Capture"
        >
          <form
            className="modal-card"
            onSubmit={(e) => void handleQuickCapture(e)}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginBottom: 10,
              }}
            >
              <strong>Quick Capture Task</strong>
              <button
                type="button"
                onClick={closeModal}
                disabled={captureSubmitting}
              >
                Close
              </button>
            </div>
            <input
              type="text"
              autoFocus
              placeholder="Task title..."
              value={captureTitle}
              disabled={captureSubmitting}
              onChange={(e) => setCaptureTitle(e.target.value)}
              style={{
                width: "100%",
                padding: "8px 10px",
                marginBottom: 12,
                background: "var(--bg-canvas)",
                border: "1px solid var(--border-strong)",
                borderRadius: "var(--radius-sm)",
              }}
            />
            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}
            >
              <button
                type="button"
                onClick={closeModal}
                disabled={captureSubmitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="primary"
                disabled={captureSubmitting || !captureTitle.trim()}
              >
                {captureSubmitting ? "Creating..." : "Create Task"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {toast ? (
        <div className="toast-container">
          <div className={`toast-item${toast.isError ? " error" : ""}`}>
            {toast.message}
          </div>
        </div>
      ) : null}
    </div>
  );
}
