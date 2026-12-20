import type { SqlMigration } from "./types.js";

/**
 * Migration 0006: P0 Audit Trigger Fixes & Append-Only DELETE Guards.
 *
 * - Recreates `trg_proj_rev_execution_runs_upd` and
 *   `trg_proj_rev_session_checkpoints_upd` from migration 0005 using the real
 *   column names (`error`, `blocker_reason`, `interruption_reason`,
 *   `staleness_reasons_json`). Migration 0005 stays untouched because applied
 *   migrations are checksum-verified.
 * - Adds `BEFORE DELETE` append-only guards on `timeline_events`,
 *   `context_snapshots`, and `context_retrieval_events` to match
 *   `memory_revisions` and `session_checkpoints`.
 */
export const MIGRATION_0006_AUDIT_P0_TRIGGERS: SqlMigration = {
  version: 6,
  name: "0006_audit_p0_triggers",
  sql: `
-- Fix project_revision UPDATE triggers with real column names
DROP TRIGGER IF EXISTS trg_proj_rev_execution_runs_upd;
CREATE TRIGGER trg_proj_rev_execution_runs_upd
AFTER UPDATE OF status, completed_at, summary, error, blocker_reason, interruption_reason ON execution_runs
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

DROP TRIGGER IF EXISTS trg_proj_rev_session_checkpoints_upd;
CREATE TRIGGER trg_proj_rev_session_checkpoints_upd
AFTER UPDATE OF freshness, staleness_reasons_json ON session_checkpoints
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

-- Enforce strict append-only DELETE guards matching memory_revisions & session_checkpoints
CREATE TRIGGER trg_timeline_events_append_only_delete
BEFORE DELETE ON timeline_events
BEGIN
  SELECT RAISE(ABORT, 'TIMELINE_APPEND_ONLY');
END;

CREATE TRIGGER trg_context_snapshots_append_only_delete
BEFORE DELETE ON context_snapshots
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_SNAPSHOT_APPEND_ONLY');
END;

CREATE TRIGGER trg_context_retrieval_events_append_only_delete
BEFORE DELETE ON context_retrieval_events
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_RETRIEVAL_APPEND_ONLY');
END;
`,
};
