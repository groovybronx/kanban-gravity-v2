import type React from "react";
import { useCallback, useEffect, useState } from "react";
import type {
  MemoryConflict,
  MemoryConflictResolution,
  MemoryFullItem,
  MemoryIndexItem,
  MemoryQueryResponse,
  MemoryRevision,
} from "../services/domainTypes";
import type { McpToolCaller } from "../services/mcpClient";
import { ModalDialog } from "./ModalDialog";

export interface MemoryEntryDrawerProps {
  readonly client: McpToolCaller;
  readonly projectId: string;
  readonly entryId: string;
  readonly onClose: () => void;
  readonly onMutated: () => Promise<void>;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

type DrawerTab = "details" | "revisions" | "conflicts";

interface DiffRow {
  readonly key: string;
  readonly kind: "added" | "removed" | "changed" | "unchanged";
  readonly before: string | null;
  readonly after: string | null;
}

function isMemoryFullItem(
  item: MemoryIndexItem | MemoryFullItem | undefined,
): item is MemoryFullItem {
  return item !== undefined && "entry" in item;
}

function formatPayloadValue(value: unknown): string {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value, null, 2);
}

function computePayloadDiff(
  previousPayload: Record<string, unknown> | null,
  nextPayload: Record<string, unknown>,
): ReadonlyArray<DiffRow> {
  const prev = previousPayload ?? {};
  const keys = Array.from(
    new Set([...Object.keys(prev), ...Object.keys(nextPayload)]),
  ).sort();

  return keys.map((key) => {
    const hasPrev = Object.prototype.hasOwnProperty.call(prev, key);
    const hasNext = Object.prototype.hasOwnProperty.call(nextPayload, key);
    const beforeVal = hasPrev ? formatPayloadValue(prev[key]) : null;
    const afterVal = hasNext ? formatPayloadValue(nextPayload[key]) : null;

    if (!hasPrev && hasNext) {
      return { key, kind: "added", before: null, after: afterVal };
    }
    if (hasPrev && !hasNext) {
      return { key, kind: "removed", before: beforeVal, after: null };
    }
    if (beforeVal !== afterVal) {
      return { key, kind: "changed", before: beforeVal, after: afterVal };
    }
    return { key, kind: "unchanged", before: beforeVal, after: afterVal };
  });
}

function reliabilityBadgeLabel(reliability: string): string {
  if (reliability === "approved") return "Approved";
  if (reliability === "verified") return "Verified";
  return "Observed";
}

export function MemoryEntryDrawer({
  client,
  projectId,
  entryId,
  onClose,
  onMutated,
  onNotify,
}: MemoryEntryDrawerProps): React.ReactElement {
  const [tab, setTab] = useState<DrawerTab>("details");
  const [item, setItem] = useState<MemoryFullItem | null>(null);
  const [revisions, setRevisions] = useState<ReadonlyArray<MemoryRevision>>([]);
  const [conflicts, setConflicts] = useState<ReadonlyArray<MemoryConflict>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reviewReason, setReviewReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [conflictResolution, setConflictResolution] = useState<
    Record<string, MemoryConflictResolution>
  >({});
  const [conflictReason, setConflictReason] = useState<Record<string, string>>(
    {},
  );
  const [mergedPayloadText, setMergedPayloadText] = useState<
    Record<string, string>
  >({});

  const loadEntry = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await client.callTool<MemoryQueryResponse>(
        "memory_query",
        {
          projectId,
          entryId,
          detail: "entry",
          includeRevisions: true,
          includeConflicts: true,
          includeObserved: true,
        },
      );
      const first = response.items[0];
      if (!isMemoryFullItem(first)) {
        setError("Memory entry details could not be loaded.");
        setItem(null);
      } else {
        setItem(first);
      }
      setRevisions(response.revisions ?? []);
      setConflicts(response.openConflicts ?? []);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to load memory entry.",
      );
    } finally {
      setLoading(false);
    }
  }, [client, entryId, projectId]);

  useEffect(() => {
    void loadEntry();
  }, [loadEntry]);

  const handleReviewAction = async (
    action: "approve" | "reject" | "deprecate",
  ) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await client.callTool("ui_memory_review", {
        projectId,
        action,
        entryId,
        reason: reviewReason.trim() || undefined,
      });
      setReviewReason("");
      onNotify(
        action === "approve"
          ? "Memory entry approved."
          : action === "reject"
            ? "Memory entry rejected."
            : "Memory entry deprecated.",
      );
      await loadEntry();
      await onMutated();
    } catch (err: unknown) {
      onNotify(
        err instanceof Error ? err.message : "Memory review action failed.",
        true,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveConflict = async (conflict: MemoryConflict) => {
    if (submitting) return;
    const resolution = conflictResolution[conflict.id] ?? "supersede_a";
    let parsedMergedPayload: Record<string, unknown> | undefined;

    if (resolution === "merge") {
      const rawJson = (
        mergedPayloadText[conflict.id] ??
        (item ? JSON.stringify(item.entry.payload, null, 2) : "")
      ).trim();
      if (!rawJson) {
        onNotify("Provide a JSON mergedPayload for merge resolution.", true);
        return;
      }
      try {
        const parsed: unknown = JSON.parse(rawJson);
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed)
        ) {
          onNotify("mergedPayload must be a valid JSON object.", true);
          return;
        }
        parsedMergedPayload = parsed as Record<string, unknown>;
      } catch {
        onNotify("Invalid JSON in mergedPayload.", true);
        return;
      }
    }

    setSubmitting(true);
    try {
      await client.callTool("ui_memory_review", {
        projectId,
        action: "resolve_conflict",
        conflictId: conflict.id,
        resolution,
        mergedPayload: parsedMergedPayload,
        reason: conflictReason[conflict.id]?.trim() || undefined,
      });
      onNotify(`Conflict resolved (${resolution}).`);
      await loadEntry();
      await onMutated();
    } catch (err: unknown) {
      onNotify(
        err instanceof Error ? err.message : "Failed to resolve conflict.",
        true,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const orderedRevisions = [...revisions].sort(
    (a, b) => b.revisionNumber - a.revisionNumber,
  );

  return (
    <ModalDialog
      ariaLabel="Memory Entry Inspector"
      backdropClassName="drawer-backdrop"
      onClose={onClose}
    >
      <div className="detail-drawer">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 8,
          }}
        >
          <div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {item ? (
                <>
                  <span
                    className={`badge reliability-${item.entry.reliability}`}
                  >
                    {reliabilityBadgeLabel(item.entry.reliability)}
                  </span>
                  <span className="badge">{item.entry.status}</span>
                  <span className="badge mono">{item.entry.themeId}</span>
                  <span className="badge mono">
                    rev {item.entry.currentRevision}
                  </span>
                </>
              ) : null}
            </div>
            <h2 style={{ margin: "6px 0 2px", fontSize: 15 }}>
              {item ? item.entry.title : "Memory Entry"}
            </h2>
            {item ? (
              <div className="mono" style={{ color: "var(--text-muted)" }}>
                {item.entry.canonicalKey}
              </div>
            ) : null}
          </div>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          className="subview-tabs"
          role="tablist"
          aria-label="Entry sections"
        >
          <button
            type="button"
            role="tab"
            className="subview-tab"
            aria-selected={tab === "details"}
            onClick={() => setTab("details")}
          >
            Details
          </button>
          <button
            type="button"
            role="tab"
            className="subview-tab"
            aria-selected={tab === "revisions"}
            onClick={() => setTab("revisions")}
          >
            Revisions ({revisions.length})
          </button>
          <button
            type="button"
            role="tab"
            className="subview-tab"
            aria-selected={tab === "conflicts"}
            onClick={() => setTab("conflicts")}
          >
            Conflicts ({conflicts.length})
          </button>
        </div>

        {loading ? (
          <div className="glass-panel">Loading memory entry...</div>
        ) : error ? (
          <div
            className="glass-panel"
            role="alert"
            style={{ borderColor: "var(--accent-red)" }}
          >
            {error}
          </div>
        ) : !item ? (
          <div className="glass-panel">Memory entry not found.</div>
        ) : tab === "details" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <section className="glass-panel">
              <strong style={{ display: "block", marginBottom: 8 }}>
                Structured Payload
              </strong>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {Object.entries(item.entry.payload).map(([key, value]) => (
                  <div key={key} className="memory-kv-row">
                    <span
                      className="mono"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {key}
                    </span>
                    <pre className="memory-value-pre">
                      {formatPayloadValue(value)}
                    </pre>
                  </div>
                ))}
              </div>
            </section>

            <section className="glass-panel">
              <strong style={{ display: "block", marginBottom: 6 }}>
                Provenance &amp; Evidence
              </strong>
              {item.latestProvenance ? (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                    fontSize: 12,
                  }}
                >
                  <div>
                    <span style={{ color: "var(--text-muted)" }}>Source: </span>
                    <span className="mono">
                      {item.latestProvenance.sourceType}:
                      {item.latestProvenance.sourceId}
                    </span>
                  </div>
                  {item.latestProvenance.taskId ? (
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Task: </span>
                      <span className="mono">
                        {item.latestProvenance.taskId}
                      </span>
                    </div>
                  ) : null}
                  {item.latestProvenance.commitSha ? (
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>
                        Commit:{" "}
                      </span>
                      <span className="mono">
                        {item.latestProvenance.commitSha}
                      </span>
                    </div>
                  ) : null}
                  {item.latestProvenance.evidencePaths.length > 0 ? (
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>
                        Evidence paths:
                      </span>
                      <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                        {item.latestProvenance.evidencePaths.map((p) => (
                          <li key={p} className="mono">
                            {p}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {item.latestProvenance.excerpt ? (
                    <p
                      style={{
                        margin: "4px 0 0",
                        color: "var(--text-muted)",
                        fontStyle: "italic",
                      }}
                    >
                      &ldquo;{item.latestProvenance.excerpt}&rdquo;
                    </p>
                  ) : null}
                </div>
              ) : (
                <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                  No provenance recorded.
                </span>
              )}
              {item.entry.affectedPaths.length > 0 ? (
                <div style={{ marginTop: 8 }}>
                  <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    Affected paths:
                  </span>
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 4,
                      marginTop: 4,
                    }}
                  >
                    {item.entry.affectedPaths.map((path) => (
                      <span key={path} className="badge mono">
                        {path}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
              {item.entry.tags.length > 0 ? (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 4,
                    marginTop: 8,
                  }}
                >
                  {item.entry.tags.map((tag) => (
                    <span key={tag} className="badge">
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </section>

            <section className="glass-panel">
              <strong style={{ display: "block", marginBottom: 6 }}>
                Human Governance (ui_memory_review)
              </strong>
              <div
                style={{
                  fontSize: 11,
                  color: "var(--text-muted)",
                  marginBottom: 8,
                }}
              >
                Created by <span className="mono">{item.entry.createdBy}</span>
                {item.entry.approvedBy ? (
                  <>
                    {" "}
                    · Approved by{" "}
                    <span className="mono">{item.entry.approvedBy}</span>
                  </>
                ) : null}
              </div>
              <input
                type="text"
                className="field-input"
                aria-label="Review reason"
                placeholder="Optional review reason..."
                value={reviewReason}
                onChange={(e) => setReviewReason(e.target.value)}
                disabled={submitting}
                style={{ marginBottom: 8 }}
              />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {item.entry.status === "proposed" ||
                (item.entry.status === "active" &&
                  item.entry.reliability !== "approved") ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={submitting}
                    onClick={() => void handleReviewAction("approve")}
                  >
                    Approve Entry
                  </button>
                ) : null}
                {item.entry.status === "proposed" ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleReviewAction("reject")}
                  >
                    Reject Entry
                  </button>
                ) : null}
                {item.entry.status === "active" ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleReviewAction("deprecate")}
                  >
                    Deprecate Entry
                  </button>
                ) : null}
              </div>
            </section>
          </div>
        ) : tab === "revisions" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {orderedRevisions.length === 0 ? (
              <div
                className="glass-panel"
                style={{ color: "var(--text-muted)" }}
              >
                No revisions recorded.
              </div>
            ) : (
              orderedRevisions.map((rev) => {
                const diffs = computePayloadDiff(
                  rev.previousPayload,
                  rev.payload,
                );
                const isGovernanceOnlyRevision =
                  rev.previousPayload !== null &&
                  diffs.every((row) => row.kind === "unchanged");
                return (
                  <article
                    key={rev.id}
                    className="glass-panel"
                    aria-label={`Revision ${rev.revisionNumber}`}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                        marginBottom: 6,
                      }}
                    >
                      <div
                        style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
                      >
                        <strong className="mono">
                          Rev {rev.revisionNumber}
                        </strong>
                        <span className="badge">{rev.changeType}</span>
                        <span
                          className={`badge reliability-${rev.reliabilityAtRevision}`}
                        >
                          {reliabilityBadgeLabel(rev.reliabilityAtRevision)}
                        </span>
                      </div>
                      <span
                        className="mono"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {rev.actorType}:{rev.actorId}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text-muted)",
                        marginBottom: 8,
                      }}
                    >
                      {rev.changeReason}
                    </div>

                    {isGovernanceOnlyRevision ? (
                      <div
                        className="revision-governance-only"
                        style={{
                          fontSize: 12,
                          color: "var(--text-muted)",
                          fontStyle: "italic",
                        }}
                      >
                        Status/governance transition only — no payload fields
                        changed.
                      </div>
                    ) : (
                      <div className="revision-diff-list">
                        {diffs.map((row) => (
                          <div
                            key={row.key}
                            className={`diff-row diff-${row.kind}`}
                          >
                            <div className="diff-key mono">
                              {row.key}{" "}
                              <span className="diff-kind-tag">{row.kind}</span>
                            </div>
                            {row.before !== null ? (
                              <div className="diff-before">
                                <span className="diff-label">Before:</span>{" "}
                                <span className="mono">{row.before}</span>
                              </div>
                            ) : null}
                            {row.after !== null ? (
                              <div className="diff-after">
                                <span className="diff-label">After:</span>{" "}
                                <span className="mono">{row.after}</span>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {conflicts.length === 0 ? (
              <div
                className="glass-panel"
                style={{ color: "var(--text-muted)" }}
              >
                No open conflicts for this memory entry.
              </div>
            ) : (
              conflicts.map((conflict) => {
                const selectedResolution =
                  conflictResolution[conflict.id] ?? "supersede_a";
                return (
                  <article
                    key={conflict.id}
                    className="glass-panel attention-item severity-amber"
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 6,
                        marginBottom: 4,
                      }}
                    >
                      <strong>{conflict.conflictType}</strong>
                      <span className="badge">{conflict.status}</span>
                    </div>
                    <p style={{ margin: "0 0 6px", fontSize: 12 }}>
                      {conflict.reason}
                    </p>
                    <div
                      className="mono"
                      style={{
                        fontSize: 11,
                        color: "var(--text-muted)",
                        marginBottom: 8,
                      }}
                    >
                      Entry A: {conflict.entryAId} · Entry B:{" "}
                      {conflict.entryBId}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <select
                        className="field-select"
                        aria-label={`Resolution for conflict ${conflict.id}`}
                        value={selectedResolution}
                        onChange={(e) =>
                          setConflictResolution((prev) => ({
                            ...prev,
                            [conflict.id]: e.target
                              .value as MemoryConflictResolution,
                          }))
                        }
                        disabled={submitting}
                      >
                        <option value="supersede_a">
                          Keep B (Supersede A)
                        </option>
                        <option value="supersede_b">
                          Keep A (Supersede B)
                        </option>
                        <option value="merge">Merge Payloads</option>
                        <option value="dismiss_false_positive">
                          Dismiss False Positive
                        </option>
                      </select>

                      {selectedResolution === "merge" ? (
                        <textarea
                          className="field-textarea mono"
                          aria-label={`Merged payload JSON for conflict ${conflict.id}`}
                          placeholder='{"component":"...","decision":"..."}'
                          value={
                            mergedPayloadText[conflict.id] ??
                            JSON.stringify(item.entry.payload, null, 2)
                          }
                          onChange={(e) =>
                            setMergedPayloadText((prev) => ({
                              ...prev,
                              [conflict.id]: e.target.value,
                            }))
                          }
                          disabled={submitting}
                        />
                      ) : null}

                      <input
                        type="text"
                        className="field-input"
                        aria-label={`Resolution reason for conflict ${conflict.id}`}
                        placeholder="Resolution note (optional)..."
                        value={conflictReason[conflict.id] ?? ""}
                        onChange={(e) =>
                          setConflictReason((prev) => ({
                            ...prev,
                            [conflict.id]: e.target.value,
                          }))
                        }
                        disabled={submitting}
                      />

                      <div>
                        <button
                          type="button"
                          className="primary"
                          disabled={submitting}
                          onClick={() => void handleResolveConflict(conflict)}
                        >
                          Resolve Conflict
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
