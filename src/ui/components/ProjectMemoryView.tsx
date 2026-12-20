import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MemoryConflict,
  MemoryConflictResolution,
  MemoryIndexItem,
  MemoryQueryResponse,
  MemoryReliability,
  MemoryStatus,
  MemoryThemeRecord,
  MemoryThemesResponse,
} from "../services/domainTypes";
import type { McpToolCaller, ProjectSummary } from "../services/mcpClient";
import { MemoryEntryDrawer } from "./MemoryEntryDrawer";

export interface ProjectMemoryViewProps {
  readonly client: McpToolCaller;
  readonly project: ProjectSummary;
  readonly initialEntryId?: string | null;
  readonly onClearInitialEntry?: () => void;
  readonly onProjectMutated: () => Promise<void>;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

type MemorySubView = "explorer" | "queue";

function reliabilityLabel(reliability: MemoryReliability): string {
  if (reliability === "approved") return "Approved";
  if (reliability === "verified") return "Verified";
  return "Observed";
}

export function ProjectMemoryView({
  client,
  project,
  initialEntryId = null,
  onClearInitialEntry,
  onProjectMutated,
  onNotify,
}: ProjectMemoryViewProps): React.ReactElement {
  const [subView, setSubView] = useState<MemorySubView>("explorer");
  const [themes, setThemes] = useState<ReadonlyArray<MemoryThemeRecord>>([]);
  const [selectedThemeId, setSelectedThemeId] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "all">("all");
  const [reliabilityFilter, setReliabilityFilter] = useState<
    MemoryReliability | "all"
  >("all");
  const [includeObserved, setIncludeObserved] = useState(true);

  const [entries, setEntries] = useState<ReadonlyArray<MemoryIndexItem>>([]);
  const [queueProposedEntries, setQueueProposedEntries] = useState<
    ReadonlyArray<MemoryIndexItem>
  >([]);
  const [openConflicts, setOpenConflicts] = useState<
    ReadonlyArray<MemoryConflict>
  >([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const themesSeqRef = useRef(0);
  const memorySeqRef = useRef(0);
  const queueSeqRef = useRef(0);
  const [debouncedQuery, setDebouncedQuery] = useState(searchQuery);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length === 0) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(
    initialEntryId,
  );
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [conflictResolution, setConflictResolution] = useState<
    Record<string, MemoryConflictResolution>
  >({});

  useEffect(() => {
    if (initialEntryId) {
      setSelectedEntryId(initialEntryId);
      onClearInitialEntry?.();
    }
  }, [initialEntryId, onClearInitialEntry]);

  const loadThemes = useCallback(async () => {
    const reqId = ++themesSeqRef.current;
    try {
      const result = await client.callTool<MemoryThemesResponse>(
        "memory_list_themes",
        { projectId: project.id },
      );
      if (reqId !== themesSeqRef.current) return;
      setThemes(result.themes ?? []);
    } catch (err: unknown) {
      if (reqId !== themesSeqRef.current) return;
      onNotify(
        err instanceof Error ? err.message : "Failed to load memory themes.",
        true,
      );
    }
  }, [client, onNotify, project.id]);

  const loadQueue = useCallback(async () => {
    const reqId = ++queueSeqRef.current;
    const pageSize = 50;
    try {
      const collected: MemoryIndexItem[] = [];
      let allConflicts: ReadonlyArray<MemoryConflict> = [];
      let offset = 0;

      while (true) {
        const result = await client.callTool<MemoryQueryResponse>(
          "memory_query",
          {
            projectId: project.id,
            detail: "index",
            includeObserved: true,
            includeConflicts: offset === 0,
            includeAllOpenConflicts: offset === 0,
            statuses: ["proposed"],
            limit: pageSize,
            offset,
          },
        );
        if (reqId !== queueSeqRef.current) return;

        const batch = result.items ?? [];
        if (offset === 0) {
          allConflicts = result.openConflicts ?? [];
        }
        collected.push(...batch);

        const total = result.totalMatched ?? collected.length;
        if (
          batch.length === 0 ||
          collected.length >= total ||
          (!result.truncated && batch.length < pageSize)
        ) {
          break;
        }
        offset += batch.length;
      }

      setQueueProposedEntries(collected);
      setOpenConflicts(allConflicts);
    } catch (err: unknown) {
      if (reqId !== queueSeqRef.current) return;
      onNotify(
        err instanceof Error ? err.message : "Failed to load approval queue.",
        true,
      );
    }
  }, [client, onNotify, project.id]);

  const loadMemory = useCallback(async () => {
    const reqId = ++memorySeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const args: Record<string, unknown> = {
        projectId: project.id,
        detail: "index",
        includeObserved,
        includeConflicts: false,
        limit: 50,
      };
      if (debouncedQuery.length > 0) {
        args.query = debouncedQuery;
      }
      if (selectedThemeId !== "all") {
        args.themes = [selectedThemeId];
      }
      if (statusFilter !== "all") {
        args.statuses = [statusFilter];
      } else {
        args.statuses = [
          "proposed",
          "active",
          "deprecated",
          "superseded",
          "rejected",
        ];
      }
      if (reliabilityFilter !== "all") {
        args.reliabilities = [reliabilityFilter];
      }

      const result = await client.callTool<MemoryQueryResponse>(
        "memory_query",
        args,
      );
      if (reqId !== memorySeqRef.current) return;
      setEntries(result.items ?? []);
      setTotalMatched(result.totalMatched ?? 0);
    } catch (err: unknown) {
      if (reqId !== memorySeqRef.current) return;
      setError(
        err instanceof Error ? err.message : "Failed to query project memory.",
      );
    } finally {
      if (reqId === memorySeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    client,
    debouncedQuery,
    includeObserved,
    project.id,
    reliabilityFilter,
    selectedThemeId,
    statusFilter,
  ]);

  useEffect(() => {
    void loadThemes();
  }, [loadThemes]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue, project.projectRevision]);

  useEffect(() => {
    void loadMemory();
  }, [loadMemory, project.projectRevision]);

  const proposedEntries = queueProposedEntries;
  const queueCount = proposedEntries.length + openConflicts.length;

  const handleQuickReview = async (
    entryId: string,
    action: "approve" | "reject",
  ) => {
    if (actionBusyId !== null) return;
    setActionBusyId(entryId);
    try {
      await client.callTool("ui_memory_review", {
        projectId: project.id,
        action,
        entryId,
      });
      onNotify(
        action === "approve"
          ? "Memory entry approved."
          : "Memory entry rejected.",
      );
      await Promise.all([loadMemory(), loadQueue()]);
      await onProjectMutated();
    } catch (err: unknown) {
      onNotify(
        err instanceof Error ? err.message : "Failed to review memory entry.",
        true,
      );
    } finally {
      setActionBusyId(null);
    }
  };

  const handleQueueResolveConflict = async (conflict: MemoryConflict) => {
    if (actionBusyId !== null) return;
    const resolution = conflictResolution[conflict.id] ?? "supersede_a";
    if (resolution === "merge") {
      setSelectedEntryId(conflict.entryAId);
      onNotify("Open entry inspector Conflicts tab to provide merged JSON.");
      return;
    }
    setActionBusyId(conflict.id);
    try {
      await client.callTool("ui_memory_review", {
        projectId: project.id,
        action: "resolve_conflict",
        conflictId: conflict.id,
        resolution,
      });
      onNotify(`Conflict resolved (${resolution}).`);
      await Promise.all([loadMemory(), loadQueue()]);
      await onProjectMutated();
    } catch (err: unknown) {
      onNotify(
        err instanceof Error ? err.message : "Failed to resolve conflict.",
        true,
      );
    } finally {
      setActionBusyId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div
          className="subview-tabs"
          role="tablist"
          aria-label="Project Memory views"
        >
          <button
            type="button"
            role="tab"
            className="subview-tab"
            aria-selected={subView === "explorer"}
            onClick={() => setSubView("explorer")}
          >
            Theme Explorer ({totalMatched})
          </button>
          <button
            type="button"
            role="tab"
            className="subview-tab"
            aria-selected={subView === "queue"}
            onClick={() => setSubView("queue")}
          >
            Approval &amp; Conflicts ({queueCount})
          </button>
        </div>
        <button type="button" onClick={() => void loadMemory()}>
          Refresh
        </button>
      </div>

      {subView === "explorer" ? (
        <>
          <section className="glass-panel">
            <div
              className="theme-pills"
              role="group"
              aria-label="Memory themes"
            >
              <button
                type="button"
                className={`theme-pill${selectedThemeId === "all" ? " active" : ""}`}
                onClick={() => setSelectedThemeId("all")}
              >
                All Themes ({themes.length})
              </button>
              {themes.map((theme) => (
                <button
                  key={theme.themeId}
                  type="button"
                  className={`theme-pill${selectedThemeId === theme.themeId ? " active" : ""}`}
                  title={theme.description}
                  onClick={() => setSelectedThemeId(theme.themeId)}
                >
                  {theme.displayName}
                </button>
              ))}
            </div>

            <div className="memory-filters">
              <input
                type="search"
                className="field-input"
                aria-label="Search project memory"
                placeholder="FTS5 search memory (title, canonical key, payload)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <select
                className="field-select"
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as MemoryStatus | "all")
                }
              >
                <option value="all">All statuses</option>
                <option value="proposed">Proposed</option>
                <option value="active">Active</option>
                <option value="deprecated">Deprecated</option>
                <option value="superseded">Superseded</option>
                <option value="rejected">Rejected</option>
              </select>
              <select
                className="field-select"
                aria-label="Filter by reliability"
                value={reliabilityFilter}
                onChange={(e) =>
                  setReliabilityFilter(
                    e.target.value as MemoryReliability | "all",
                  )
                }
              >
                <option value="all">All reliability</option>
                <option value="observed">Observed</option>
                <option value="verified">Verified</option>
                <option value="approved">Approved</option>
              </select>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  whiteSpace: "nowrap",
                }}
              >
                <input
                  type="checkbox"
                  checked={includeObserved}
                  onChange={(e) => setIncludeObserved(e.target.checked)}
                />
                Include Observed
              </label>
            </div>
          </section>

          {loading ? (
            <div className="glass-panel">Loading project memory...</div>
          ) : error ? (
            <div
              className="glass-panel"
              role="alert"
              style={{ borderColor: "var(--accent-red)" }}
            >
              {error}
            </div>
          ) : entries.length === 0 ? (
            <div className="glass-panel" style={{ color: "var(--text-muted)" }}>
              No memory entries match the current filters.
            </div>
          ) : (
            <div className="memory-entry-list">
              {entries.map((entry) => (
                <article
                  key={entry.id}
                  className={`memory-card${entry.openConflictCount > 0 ? " has-conflict" : ""}`}
                  tabIndex={0}
                  role="button"
                  onClick={() => setSelectedEntryId(entry.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedEntryId(entry.id);
                    }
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
                    <strong style={{ fontSize: 13 }}>{entry.title}</strong>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <span
                        className={`badge reliability-${entry.reliability}`}
                      >
                        {reliabilityLabel(entry.reliability)}
                      </span>
                      <span className="badge">{entry.status}</span>
                      <span className="badge mono">
                        rev {entry.currentRevision}
                      </span>
                      {entry.openConflictCount > 0 ? (
                        <span className="badge conflict-badge">
                          {entry.openConflictCount} conflict
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div
                    className="mono"
                    style={{ color: "var(--text-muted)", fontSize: 11 }}
                  >
                    {entry.themeId} · {entry.canonicalKey}
                  </div>
                  {entry.oneLineSummary ? (
                    <p
                      style={{
                        margin: 0,
                        fontSize: 12,
                        color: "var(--text-primary)",
                      }}
                    >
                      {entry.oneLineSummary}
                    </p>
                  ) : null}
                  {entry.tags.length > 0 ? (
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {entry.tags.map((tag) => (
                        <span key={tag} className="badge">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <section className="glass-panel">
            <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
              Proposed Memory Awaiting Approval ({proposedEntries.length})
            </h3>
            {proposedEntries.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                No proposed entries awaiting human approval.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {proposedEntries.map((entry) => (
                  <div key={entry.id} className="attention-item">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <strong>{entry.title}</strong>
                        <div
                          className="mono"
                          style={{ color: "var(--text-muted)", fontSize: 11 }}
                        >
                          {entry.themeId} · {entry.canonicalKey}
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => setSelectedEntryId(entry.id)}
                        >
                          Inspect
                        </button>
                        <button
                          type="button"
                          className="primary"
                          disabled={actionBusyId === entry.id}
                          onClick={() =>
                            void handleQuickReview(entry.id, "approve")
                          }
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === entry.id}
                          onClick={() =>
                            void handleQuickReview(entry.id, "reject")
                          }
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="glass-panel">
            <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
              Open Contradictions &amp; Conflicts ({openConflicts.length})
            </h3>
            {openConflicts.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                No open memory conflicts.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {openConflicts.map((conflict) => {
                  const resolution =
                    conflictResolution[conflict.id] ?? "supersede_a";
                  return (
                    <div
                      key={conflict.id}
                      className="attention-item severity-amber"
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                          marginBottom: 4,
                        }}
                      >
                        <strong>{conflict.conflictType}</strong>
                        <span className="mono" style={{ fontSize: 11 }}>
                          {conflict.entryAId} vs {conflict.entryBId}
                        </span>
                      </div>
                      <p style={{ margin: "0 0 8px", fontSize: 12 }}>
                        {conflict.reason}
                      </p>
                      <div
                        style={{
                          display: "flex",
                          gap: 8,
                          flexWrap: "wrap",
                          alignItems: "center",
                        }}
                      >
                        <select
                          className="field-select"
                          style={{ width: "auto" }}
                          aria-label={`Queue resolution for ${conflict.id}`}
                          value={resolution}
                          onChange={(e) =>
                            setConflictResolution((prev) => ({
                              ...prev,
                              [conflict.id]: e.target
                                .value as MemoryConflictResolution,
                            }))
                          }
                        >
                          <option value="supersede_a">
                            Keep B (Supersede A)
                          </option>
                          <option value="supersede_b">
                            Keep A (Supersede B)
                          </option>
                          <option value="merge">Merge (in Inspector)</option>
                          <option value="dismiss_false_positive">
                            Dismiss False Positive
                          </option>
                        </select>
                        <button
                          type="button"
                          className="primary"
                          disabled={actionBusyId === conflict.id}
                          onClick={() =>
                            void handleQueueResolveConflict(conflict)
                          }
                        >
                          Resolve
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedEntryId(conflict.entryAId)}
                        >
                          Inspect A
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedEntryId(conflict.entryBId)}
                        >
                          Inspect B
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {selectedEntryId ? (
        <MemoryEntryDrawer
          client={client}
          projectId={project.id}
          entryId={selectedEntryId}
          onClose={() => setSelectedEntryId(null)}
          onMutated={async () => {
            await loadMemory();
            await onProjectMutated();
          }}
          onNotify={onNotify}
        />
      ) : null}
    </div>
  );
}
