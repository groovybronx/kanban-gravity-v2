import type React from "react";
import { useEffect, useState } from "react";
import { defaultMcpClient, type McpToolCaller } from "../services/mcpClient";
import { useProjectSync } from "../hooks/useProjectSync";

export type AppTab = "overview" | "work" | "memory" | "chat";

export interface AppShellProps {
  readonly client?: McpToolCaller;
}

const TABS: ReadonlyArray<{ readonly id: AppTab; readonly label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "work", label: "Work" },
  { id: "memory", label: "Project Memory" },
  { id: "chat", label: "Chat" },
];

export function AppShell({
  client = defaultMcpClient,
}: AppShellProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<AppTab>("overview");
  const [searchOpen, setSearchOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [captureTitle, setCaptureTitle] = useState("");
  const [toast, setToast] = useState<{
    readonly message: string;
    readonly isError?: boolean;
  } | null>(null);

  const { projects, activeProject, loading, error, selectProject, refresh } =
    useProjectSync(client);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if (event.key === "Escape") {
        setSearchOpen(false);
        setCaptureOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const showToast = (message: string, isError = false) => {
    setToast({ message, isError });
    window.setTimeout(() => setToast(null), 3500);
  };

  const handleQuickCapture = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeProject || !captureTitle.trim()) return;
    try {
      await client.callTool("ui_task_create", {
        projectId: activeProject.id,
        title: captureTitle.trim(),
      });
      setCaptureTitle("");
      setCaptureOpen(false);
      showToast("Task captured");
      await refresh();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to create task",
        true,
      );
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-left">
          <span className="app-brand">Kanban Gravity</span>
          <select
            aria-label="Active project"
            className="app-select"
            value={activeProject?.id ?? ""}
            onChange={(e) => {
              if (e.target.value) void selectProject(e.target.value);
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
              {activeProject.supervisionMode} · rev{" "}
              {activeProject.projectRevision}
            </span>
          ) : null}
        </div>
        <div className="app-header-right">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            title="Global Search (⌘K)"
          >
            ⌘K Search
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => setCaptureOpen(true)}
            disabled={!activeProject}
          >
            + New
          </button>
        </div>
      </header>

      <nav className="app-tabs" role="tablist" aria-label="Workspace sections">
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
        ) : (
          <div className="glass-panel">
            <h2 style={{ margin: "0 0 8px", fontSize: 15 }}>
              {TABS.find((t) => t.id === activeTab)?.label} —{" "}
              {activeProject.name}
            </h2>
            <p style={{ margin: 0, color: "var(--text-muted)" }}>
              {activeTab === "overview" &&
                "Project health, attention queue, and timeline."}
              {activeTab === "work" &&
                "Kanban board lanes, list view, and ideas library."}
              {activeTab === "memory" &&
                "7-theme project memory, revisions, and governance."}
              {activeTab === "chat" &&
                "General & scoped threads with instruction dispatch."}
            </p>
          </div>
        )}
      </main>

      {searchOpen ? (
        <div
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
              <button type="button" onClick={() => setSearchOpen(false)}>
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

      {captureOpen ? (
        <div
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
              <button type="button" onClick={() => setCaptureOpen(false)}>
                Close
              </button>
            </div>
            <input
              type="text"
              autoFocus
              placeholder="Task title..."
              value={captureTitle}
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
              <button type="button" onClick={() => setCaptureOpen(false)}>
                Cancel
              </button>
              <button
                type="submit"
                className="primary"
                disabled={!captureTitle.trim()}
              >
                Create Task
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
