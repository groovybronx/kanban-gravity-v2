import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ActorType,
  ProjectOverviewData,
  TaskSearchResponse,
  TimelineCategory,
  TimelineCursor,
  TimelineEvent,
  TimelineQueryResponse,
  TimelineSignificance,
  WorkflowColumnRole,
} from "../services/domainTypes";
import type { McpToolCaller, ProjectSummary } from "../services/mcpClient";
import { EntityKeyBadge } from "./EntityKeyBadge";

export type TaskDrawerTab = "details" | "links" | "history";

export interface OverviewViewProps {
  readonly client: McpToolCaller;
  readonly project: ProjectSummary;
  readonly onOpenTask: (taskId: string, initialTab?: TaskDrawerTab) => void;
  readonly onNavigateTab: (tab: "work" | "memory" | "chat") => void;
}

const ROLE_COLORS: Record<WorkflowColumnRole, string> = {
  backlog: "var(--text-dim)",
  active: "var(--accent-blue)",
  review: "var(--accent-amber)",
  done: "var(--accent-teal)",
};

const ROLE_ORDER: ReadonlyArray<WorkflowColumnRole> = [
  "backlog",
  "active",
  "review",
  "done",
];

function formatShortSha(sha: string | null): string {
  return sha ? sha.slice(0, 7) : "";
}

export function OverviewView({
  client,
  project,
  onOpenTask,
  onNavigateTab,
}: OverviewViewProps): React.ReactElement {
  const [overview, setOverview] = useState<ProjectOverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [roleCounts, setRoleCounts] = useState<
    Record<WorkflowColumnRole, number>
  >({
    backlog: 0,
    active: 0,
    review: 0,
    done: 0,
  });
  const [roleCountsLoading, setRoleCountsLoading] = useState(true);
  const [roleCountsError, setRoleCountsError] = useState<string | null>(null);

  const [timelineItems, setTimelineItems] = useState<
    ReadonlyArray<TimelineEvent>
  >([]);
  const [cursorState, setCursorState] = useState<{
    readonly cursor: TimelineCursor;
    readonly queryKey: string;
  } | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(true);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [timelineAppendError, setTimelineAppendError] = useState<string | null>(
    null,
  );
  const [loadingMore, setLoadingMore] = useState(false);

  const [significanceFilter, setSignificanceFilter] = useState<
    TimelineSignificance | "all"
  >("all");
  const [categoryFilter, setCategoryFilter] = useState<
    TimelineCategory | "all"
  >("all");
  const [actorFilter, setActorFilter] = useState<ActorType | "all">("all");

  const overviewSeqRef = useRef(0);
  const roleCountsSeqRef = useRef(0);
  const timelineSeqRef = useRef(0);
  const activeQueryKeyRef = useRef("");

  const currentQueryKey = `${project.id}:${project.projectRevision}:${significanceFilter}:${categoryFilter}:${actorFilter}`;

  useEffect(() => {
    const seq = ++overviewSeqRef.current;
    setOverviewLoading(true);
    setOverviewError(null);

    void client
      .callTool<ProjectOverviewData>("project_open", {
        projectId: project.id,
      })
      .then((openData) => {
        if (seq !== overviewSeqRef.current) return;
        setOverview(openData);
      })
      .catch((err: unknown) => {
        if (seq !== overviewSeqRef.current) return;
        setOverview(null);
        setOverviewError(
          err instanceof Error ? err.message : "Failed to load overview",
        );
      })
      .finally(() => {
        if (seq === overviewSeqRef.current) {
          setOverviewLoading(false);
        }
      });
  }, [client, project.id, project.projectRevision]);

  useEffect(() => {
    const seq = ++roleCountsSeqRef.current;
    setRoleCountsLoading(true);
    setRoleCountsError(null);

    void Promise.all(
      ROLE_ORDER.map(async (role) => {
        const res = await client.callTool<TaskSearchResponse>("task_search", {
          projectId: project.id,
          stageRole: role,
          includeArchived: false,
          limit: 1,
        });
        return [role, res.total ?? res.tasks?.length ?? 0] as const;
      }),
    )
      .then((entries) => {
        if (seq !== roleCountsSeqRef.current) return;
        const nextCounts: Record<WorkflowColumnRole, number> = {
          backlog: 0,
          active: 0,
          review: 0,
          done: 0,
        };
        for (const [role, count] of entries) {
          nextCounts[role] = count;
        }
        setRoleCounts(nextCounts);
      })
      .catch((err: unknown) => {
        if (seq !== roleCountsSeqRef.current) return;
        setRoleCountsError(
          err instanceof Error
            ? err.message
            : "Failed to load workflow stage counts",
        );
      })
      .finally(() => {
        if (seq === roleCountsSeqRef.current) {
          setRoleCountsLoading(false);
        }
      });
  }, [client, project.id, project.projectRevision]);

  const fetchTimeline = useCallback(
    async (
      cursor: TimelineCursor | null,
      append: boolean,
      expectedQueryKey: string,
    ) => {
      if (append && expectedQueryKey !== activeQueryKeyRef.current) {
        return;
      }

      const seq = ++timelineSeqRef.current;
      if (append) {
        setLoadingMore(true);
        setTimelineAppendError(null);
      } else {
        activeQueryKeyRef.current = expectedQueryKey;
        setCursorState(null);
        setTimelineLoading(true);
        setTimelineError(null);
        setTimelineAppendError(null);
      }

      const args: Record<string, unknown> = {
        projectId: project.id,
        limit: 20,
      };
      if (significanceFilter !== "all") args.significance = significanceFilter;
      if (categoryFilter !== "all") args.category = categoryFilter;
      if (actorFilter !== "all") args.actorType = actorFilter;
      if (cursor !== null) args.cursor = cursor;

      try {
        const res = await client.callTool<TimelineQueryResponse>(
          "timeline_query",
          args,
        );
        if (
          seq !== timelineSeqRef.current ||
          expectedQueryKey !== activeQueryKeyRef.current
        ) {
          return;
        }
        const incoming = res.items ?? [];
        setTimelineItems((prev) =>
          append ? [...prev, ...incoming] : incoming,
        );
        setCursorState(
          res.nextCursor
            ? { cursor: res.nextCursor, queryKey: expectedQueryKey }
            : null,
        );
      } catch (err: unknown) {
        if (
          seq !== timelineSeqRef.current ||
          expectedQueryKey !== activeQueryKeyRef.current
        ) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Failed to load timeline";
        if (append) {
          setTimelineAppendError(message);
        } else {
          setTimelineError(message);
        }
      } finally {
        if (
          seq === timelineSeqRef.current &&
          expectedQueryKey === activeQueryKeyRef.current
        ) {
          setTimelineLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [client, project.id, significanceFilter, categoryFilter, actorFilter],
  );

  useEffect(() => {
    void fetchTimeline(null, false, currentQueryKey);
  }, [fetchTimeline, currentQueryKey]);

  const summedRoleTasks =
    roleCounts.backlog +
    roleCounts.active +
    roleCounts.review +
    roleCounts.done;
  const totalTasks = overview?.counts.tasks ?? summedRoleTasks;
  const donePercent =
    totalTasks > 0 ? Math.round((roleCounts.done / totalTasks) * 100) : 0;
  const validCursor =
    cursorState !== null && cursorState.queryKey === currentQueryKey
      ? cursorState.cursor
      : null;

  const git = overview?.gitSnapshot ?? null;
  const attention = overview?.attention ?? null;
  const hasAttention =
    attention !== null &&
    (attention.blockedTasks.length > 0 ||
      attention.awaitingReviewRuns.length > 0 ||
      attention.proposedMemoryCount > 0 ||
      attention.openConflictCount > 0 ||
      attention.attentionInstructions.length > 0);

  return (
    <div className="stack-md">
      <section className="telemetry-card" aria-label="Project Telemetry">
        <div className="row-between">
          <div>
            <h2 style={{ margin: 0, fontSize: 15 }}>
              Overview — {project.name}
            </h2>
            <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
              {project.workspacePath ?? "No workspace linked"}
            </div>
          </div>
          <div className="row-wrap">
            {git === null ? (
              <span className="badge">No Git workspace</span>
            ) : !git.workspaceAccessible ? (
              <span className="badge red">Workspace inaccessible</span>
            ) : git.isGitRepo ? (
              <span className="badge teal mono">
                git:{git.branch ?? "detached"}
                {git.headSha ? ` @ ${formatShortSha(git.headSha)}` : ""}
              </span>
            ) : (
              <span className="badge">Non-Git workspace</span>
            )}
          </div>
        </div>

        {overviewError ? (
          <div
            role="alert"
            style={{ color: "var(--accent-red)", marginTop: 10 }}
          >
            {overviewError}
          </div>
        ) : (
          <>
            <div className="telemetry-metrics">
              <div className="metric-tile">
                <div className="metric-value">
                  {overviewLoading && !overview ? "…" : totalTasks}
                </div>
                <div className="metric-label">Tasks</div>
              </div>
              <div className="metric-tile">
                <div className="metric-value">{donePercent}%</div>
                <div className="metric-label">Done</div>
              </div>
              <div className="metric-tile">
                <div
                  className="metric-value"
                  style={{
                    color:
                      (overview?.counts.blockedTasks ?? 0) > 0
                        ? "var(--accent-red)"
                        : undefined,
                  }}
                >
                  {overview?.counts.blockedTasks ?? 0}
                </div>
                <div className="metric-label">Blocked</div>
              </div>
              <div className="metric-tile">
                <div className="metric-value">
                  {overview?.counts.ideas ?? 0}
                </div>
                <div className="metric-label">Ideas</div>
              </div>
            </div>

            <div
              className="progress-bar"
              role="img"
              aria-label={`Workflow progress: ${roleCounts.backlog} backlog, ${roleCounts.active} active, ${roleCounts.review} review, ${roleCounts.done} done`}
            >
              {ROLE_ORDER.map((role) => {
                const count = roleCounts[role];
                if (count === 0 || totalTasks === 0) return null;
                return (
                  <div
                    key={role}
                    style={{
                      width: `${(count / totalTasks) * 100}%`,
                      background: ROLE_COLORS[role],
                    }}
                  />
                );
              })}
            </div>
            <div className="row-wrap" style={{ marginTop: 6 }}>
              {ROLE_ORDER.map((role) => (
                <span key={role} className="badge">
                  {role}: {roleCountsLoading ? "…" : roleCounts[role]}
                </span>
              ))}
              {roleCountsError ? (
                <span
                  role="alert"
                  style={{ color: "var(--accent-red)", fontSize: 11 }}
                >
                  {roleCountsError}
                </span>
              ) : null}
            </div>
          </>
        )}
      </section>

      <section className="glass-panel stack-sm" aria-label="Attention Queue">
        <div className="row-between">
          <h3 style={{ margin: 0, fontSize: 13 }}>Attention Queue</h3>
          <button type="button" onClick={() => onNavigateTab("work")}>
            Open Board
          </button>
        </div>

        {overviewLoading && !overview ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            Loading attention queue...
          </div>
        ) : overviewError || !overview ? (
          <div
            role="alert"
            style={{ color: "var(--accent-red)", fontSize: 12 }}
          >
            Attention queue unavailable: {overviewError ?? "Failed to load"}
          </div>
        ) : !hasAttention ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            All clear — no items need attention.
          </div>
        ) : (
          <div className="stack-sm">
            {attention.blockedTasks.map((task) => (
              <div
                key={`blocked-${task.id}`}
                className="attention-item severity-red"
              >
                <div>
                  <span className="badge red">Blocked Task</span>{" "}
                  <EntityKeyBadge id={task.id} /> <strong>{task.title}</strong>
                  {task.blockerReason ? (
                    <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                      {task.blockerReason}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => onOpenTask(task.id, "details")}
                >
                  Inspect
                </button>
              </div>
            ))}

            {attention.awaitingReviewRuns.map((run) => (
              <div
                key={`run-${run.id}`}
                className="attention-item severity-amber"
              >
                <div>
                  <span className="badge amber">Awaiting Review</span>{" "}
                  <EntityKeyBadge id={run.taskId} />{" "}
                  <span className="mono">{run.id}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenTask(run.taskId, "history")}
                >
                  Review Run
                </button>
              </div>
            ))}

            {attention.proposedMemoryCount > 0 ? (
              <div className="attention-item severity-indigo">
                <div>
                  <span className="badge indigo">Proposed Memory</span>{" "}
                  <strong>
                    {attention.proposedMemoryCount} entry(ies) awaiting approval
                  </strong>
                </div>
                <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                  Memory workspace (M6-3)
                </span>
              </div>
            ) : null}

            {attention.openConflictCount > 0 ? (
              <div className="attention-item severity-red">
                <div>
                  <span className="badge red">Memory Conflicts</span>{" "}
                  <strong>
                    {attention.openConflictCount} open conflict(s)
                  </strong>
                </div>
                <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                  Memory workspace (M6-3)
                </span>
              </div>
            ) : null}

            {attention.attentionInstructions.map((inst) => (
              <div
                key={`inst-${inst.id}`}
                className={`attention-item ${
                  inst.state === "failed" ? "severity-red" : "severity-amber"
                }`}
              >
                <div>
                  <span
                    className={`badge ${
                      inst.state === "failed" ? "red" : "amber"
                    }`}
                  >
                    Instruction: {inst.state}
                  </span>{" "}
                  <span>{inst.content}</span>
                  {inst.lastError ? (
                    <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                      {inst.lastError}
                    </div>
                  ) : null}
                </div>
                <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                  Chat workspace (M6-3)
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="glass-panel stack-sm" aria-label="Project Timeline">
        <div className="row-between">
          <h3 style={{ margin: 0, fontSize: 13 }}>Project Timeline</h3>
          <div className="row-wrap">
            <select
              aria-label="Filter significance"
              className="app-select"
              value={significanceFilter}
              onChange={(e) =>
                setSignificanceFilter(
                  e.target.value as TimelineSignificance | "all",
                )
              }
            >
              <option value="all">All significance</option>
              <option value="milestone">Milestone</option>
              <option value="normal">Normal</option>
              <option value="audit">Audit</option>
            </select>
            <select
              aria-label="Filter category"
              className="app-select"
              value={categoryFilter}
              onChange={(e) =>
                setCategoryFilter(e.target.value as TimelineCategory | "all")
              }
            >
              <option value="all">All categories</option>
              <option value="project">Project</option>
              <option value="task">Task</option>
              <option value="idea">Idea</option>
              <option value="memory">Memory</option>
              <option value="decision">Decision</option>
              <option value="session">Session</option>
              <option value="git">Git</option>
              <option value="shell">Shell</option>
            </select>
            <select
              aria-label="Filter actor"
              className="app-select"
              value={actorFilter}
              onChange={(e) =>
                setActorFilter(e.target.value as ActorType | "all")
              }
            >
              <option value="all">All actors</option>
              <option value="human">Human</option>
              <option value="agent">Agent</option>
              <option value="system">System</option>
            </select>
          </div>
        </div>

        {timelineError ? (
          <div role="alert" style={{ color: "var(--accent-red)" }}>
            {timelineError}
          </div>
        ) : timelineLoading && timelineItems.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            Loading timeline...
          </div>
        ) : timelineItems.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            No timeline events match the current filters.
          </div>
        ) : (
          <div className="stack-sm">
            {timelineItems.map((evt) => (
              <div key={evt.id} className="timeline-item">
                <div className="row-between">
                  <div className="row-wrap">
                    <span className="badge">{evt.category}</span>
                    <span
                      className={`badge ${
                        evt.significance === "milestone" ? "teal" : ""
                      }`}
                    >
                      {evt.significance}
                    </span>
                    <span className="badge">{evt.actorType}</span>
                  </div>
                  <span
                    className="mono"
                    style={{ color: "var(--text-dim)", fontSize: 10 }}
                  >
                    {evt.createdAt}
                  </span>
                </div>
                <div>{evt.summary}</div>
              </div>
            ))}
            {timelineAppendError ? (
              <div
                role="alert"
                className="row-between"
                style={{ color: "var(--accent-red)", fontSize: 12 }}
              >
                <span>{timelineAppendError}</span>
                {validCursor ? (
                  <button
                    type="button"
                    disabled={loadingMore || timelineLoading}
                    onClick={() =>
                      void fetchTimeline(validCursor, true, currentQueryKey)
                    }
                  >
                    Retry
                  </button>
                ) : null}
              </div>
            ) : null}
            {validCursor ? (
              <button
                type="button"
                disabled={loadingMore || timelineLoading}
                onClick={() =>
                  void fetchTimeline(validCursor, true, currentQueryKey)
                }
              >
                {loadingMore ? "Loading..." : "Load more"}
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
