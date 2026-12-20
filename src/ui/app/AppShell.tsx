import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { defaultMcpClient, type McpToolCaller } from "../services/mcpClient";
import { useProjectSync } from "../hooks/useProjectSync";
import { OverviewView, type TaskDrawerTab } from "../components/OverviewView";
import { WorkView } from "../components/WorkView";
import { ProjectMemoryView } from "../components/ProjectMemoryView";
import { ChatView } from "../components/ChatView";
import {
  ProjectModal,
  type ProjectModalMode,
} from "../components/ProjectModal";
import type {
  Idea,
  IdeaSearchResponse,
  MemoryIndexItem,
  MemoryQueryResponse,
  Task,
  TaskSearchResponse,
  TimelineEvent,
  TimelineQueryResponse,
} from "../services/domainTypes";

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
  const [projectModalMode, setProjectModalMode] =
    useState<ProjectModalMode | null>(null);
  const [pendingTaskTarget, setPendingTaskTarget] = useState<{
    readonly projectId: string;
    readonly taskId: string;
    readonly tab: TaskDrawerTab;
  } | null>(null);
  const [pendingIdeaTarget, setPendingIdeaTarget] = useState<{
    readonly projectId: string;
    readonly ideaId: string;
  } | null>(null);
  const [pendingMemoryTarget, setPendingMemoryTarget] = useState<{
    readonly projectId: string;
    readonly entryId: string;
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<{
    readonly tasks: ReadonlyArray<Task>;
    readonly ideas: ReadonlyArray<Idea>;
    readonly memory: ReadonlyArray<MemoryIndexItem>;
    readonly timeline: ReadonlyArray<TimelineEvent>;
  }>({ tasks: [], ideas: [], memory: [], timeline: [] });
  const searchSeqRef = useRef(0);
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

  const {
    projects,
    activeProject,
    loading,
    error,
    syncError,
    selectProject,
    refresh,
  } = useProjectSync(client);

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

  useEffect(() => {
    if (activeModal !== "search" || !activeProject) {
      return;
    }
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults({ tasks: [], ideas: [], memory: [], timeline: [] });
      setSearchError(null);
      setSearchLoading(false);
      return;
    }

    const seq = ++searchSeqRef.current;
    setSearchLoading(true);
    setSearchError(null);

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const [tasksRes, ideasRes, memoryRes, timelineRes] =
            await Promise.all([
              client.callTool<TaskSearchResponse>("task_search", {
                projectId: activeProject.id,
                query: trimmed,
                limit: 5,
              }),
              client.callTool<IdeaSearchResponse>("idea_search", {
                projectId: activeProject.id,
                query: trimmed,
                limit: 5,
              }),
              client.callTool<MemoryQueryResponse>("memory_query", {
                projectId: activeProject.id,
                query: trimmed,
                statuses: ["proposed", "active"],
                detail: "index",
                includeObserved: true,
                limit: 5,
              }),
              client.callTool<TimelineQueryResponse>("timeline_query", {
                projectId: activeProject.id,
                limit: 20,
              }),
            ]);

          if (seq !== searchSeqRef.current) return;

          const lower = trimmed.toLowerCase();
          const filteredTimeline = (timelineRes.items ?? [])
            .filter(
              (ev) =>
                ev.summary.toLowerCase().includes(lower) ||
                ev.eventType.toLowerCase().includes(lower),
            )
            .slice(0, 5);

          setSearchResults({
            tasks: tasksRes.tasks ?? [],
            ideas: ideasRes.ideas ?? [],
            memory: memoryRes.items ?? [],
            timeline: filteredTimeline,
          });
        } catch (err: unknown) {
          if (seq !== searchSeqRef.current) return;
          setSearchError(
            err instanceof Error ? err.message : "Global search failed.",
          );
        } finally {
          if (seq === searchSeqRef.current) {
            setSearchLoading(false);
          }
        }
      })();
    }, 150);

    return () => window.clearTimeout(timer);
  }, [activeModal, activeProject, client, searchQuery]);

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
                  setPendingMemoryTarget((prev) =>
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
            <button
              type="button"
              onClick={() => setProjectModalMode("create")}
              title="Create Project"
            >
              + Project
            </button>
            {activeProject ? (
              <button
                type="button"
                onClick={() => setProjectModalMode("settings")}
                title="Project Settings & Workspace"
              >
                Settings
              </button>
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

        {syncError !== null ? (
          <div
            className="attention-item severity-amber"
            role="status"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
              marginBottom: 8,
            }}
          >
            <span>
              <strong>Sync paused:</strong> {syncError}
            </span>
            <button type="button" onClick={() => void refresh()}>
              Retry
            </button>
          </div>
        ) : null}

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
                Create or open a project to begin.
              </p>
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="primary"
                  onClick={() => setProjectModalMode("create")}
                >
                  Create Project
                </button>
              </div>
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
              initialIdeaId={
                pendingIdeaTarget?.projectId === activeProject.id
                  ? pendingIdeaTarget.ideaId
                  : null
              }
              onClearInitialIdea={() => setPendingIdeaTarget(null)}
              onProjectMutated={refresh}
              onNotify={showToast}
            />
          ) : activeTab === "memory" ? (
            <ProjectMemoryView
              key={activeProject.id}
              client={client}
              project={activeProject}
              initialEntryId={
                pendingMemoryTarget?.projectId === activeProject.id
                  ? pendingMemoryTarget.entryId
                  : null
              }
              onClearInitialEntry={() => setPendingMemoryTarget(null)}
              onProjectMutated={refresh}
              onNotify={showToast}
            />
          ) : (
            <ChatView
              key={activeProject.id}
              client={client}
              project={activeProject}
              onProjectMutated={refresh}
              onNotify={showToast}
            />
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
            {searchQuery.trim() ? (
              <div className="search-results-container">
                {searchLoading ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    Searching...
                  </div>
                ) : searchError ? (
                  <div role="alert" style={{ color: "var(--accent-red)" }}>
                    {searchError}
                  </div>
                ) : (
                  <>
                    {searchResults.tasks.length > 0 ? (
                      <div className="search-group">
                        <div className="search-group-label">Tasks</div>
                        {searchResults.tasks.map((task) => (
                          <button
                            key={task.id}
                            type="button"
                            className="search-result-item"
                            onClick={() => {
                              if (activeProject) {
                                setPendingTaskTarget({
                                  projectId: activeProject.id,
                                  taskId: task.id,
                                  tab: "details",
                                });
                                setActiveTab("work");
                              }
                              closeModal();
                            }}
                          >
                            <span className="mono">{task.id}</span> {task.title}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {searchResults.memory.length > 0 ? (
                      <div className="search-group">
                        <div className="search-group-label">Project Memory</div>
                        {searchResults.memory.map((mem) => (
                          <button
                            key={mem.id}
                            type="button"
                            className="search-result-item"
                            onClick={() => {
                              if (activeProject) {
                                setPendingMemoryTarget({
                                  projectId: activeProject.id,
                                  entryId: mem.id,
                                });
                                setActiveTab("memory");
                              }
                              closeModal();
                            }}
                          >
                            <span className="badge mono">{mem.themeId}</span>{" "}
                            {mem.title}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {searchResults.ideas.length > 0 ? (
                      <div className="search-group">
                        <div className="search-group-label">Ideas</div>
                        {searchResults.ideas.map((idea) => (
                          <button
                            key={idea.id}
                            type="button"
                            className="search-result-item"
                            onClick={() => {
                              if (activeProject) {
                                setPendingIdeaTarget({
                                  projectId: activeProject.id,
                                  ideaId: idea.id,
                                });
                              }
                              setActiveTab("work");
                              closeModal();
                            }}
                          >
                            <span className="mono">{idea.id}</span>{" "}
                            <span className="badge">{idea.status}</span>{" "}
                            {idea.title}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {searchResults.timeline.length > 0 ? (
                      <div className="search-group">
                        <div className="search-group-label">Timeline</div>
                        {searchResults.timeline.map((ev) => (
                          <button
                            key={ev.id}
                            type="button"
                            className="search-result-item"
                            onClick={() => {
                              setActiveTab("overview");
                              closeModal();
                            }}
                          >
                            <span className="mono">{ev.eventType}</span>{" "}
                            {ev.summary}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {searchResults.tasks.length === 0 &&
                    searchResults.memory.length === 0 &&
                    searchResults.ideas.length === 0 &&
                    searchResults.timeline.length === 0 ? (
                      <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                        No matches for &ldquo;{searchQuery.trim()}&rdquo;.
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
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

      {projectModalMode ? (
        <ProjectModal
          mode={projectModalMode}
          client={client}
          project={projectModalMode === "settings" ? activeProject : null}
          canDelete={projects.length > 1}
          onClose={() => setProjectModalMode(null)}
          onSaved={async (projectId, savedMode) => {
            if (savedMode === "create") {
              await selectProject(projectId);
            }
            await refresh();
            showToast(
              savedMode === "create"
                ? "Project created"
                : "Project settings saved",
            );
          }}
          onDeleted={async (deletedProjectId, deletedProjectName) => {
            setPendingTaskTarget((prev) =>
              prev && prev.projectId === deletedProjectId ? null : prev,
            );
            setPendingMemoryTarget((prev) =>
              prev && prev.projectId === deletedProjectId ? null : prev,
            );
            const fallback = projects.find((p) => p.id !== deletedProjectId);
            if (fallback) {
              await selectProject(fallback.id);
            }
            await refresh();
            showToast(`Project "${deletedProjectName}" deleted`);
          }}
        />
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
