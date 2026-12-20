import type { SqlMigration } from "./types.js";

/**
 * Migration 0008: Scoped Project Hard-Delete Guards.
 *
 * Adds an empty transaction-scoped marker table `_project_deletions` and
 * updates the 5 append-only `BEFORE DELETE` triggers so normal direct deletes
 * remain strictly rejected while explicit human project deletion
 * (`ProjectService.deleteProject`) can remove all dependent rows bottom-up
 * inside a `BEGIN IMMEDIATE` transaction with `PRAGMA foreign_keys = ON`.
 *
 * Migrations 0002, 0003, and 0006 remain untouched because applied migrations
 * are checksum-verified.
 */
export const MIGRATION_0008_PROJECT_DELETE_GUARDS: SqlMigration = {
  version: 8,
  name: "0008_project_delete_guards",
  sql: `
CREATE TABLE IF NOT EXISTS _project_deletions (
  project_id TEXT PRIMARY KEY
);

DROP TRIGGER IF EXISTS trg_timeline_events_append_only_delete;
CREATE TRIGGER trg_timeline_events_append_only_delete
BEFORE DELETE ON timeline_events
WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
  AND NOT EXISTS (SELECT 1 FROM _project_deletions WHERE project_id = OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'TIMELINE_APPEND_ONLY');
END;

DROP TRIGGER IF EXISTS trg_context_snapshots_append_only_delete;
CREATE TRIGGER trg_context_snapshots_append_only_delete
BEFORE DELETE ON context_snapshots
WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
  AND NOT EXISTS (SELECT 1 FROM _project_deletions WHERE project_id = OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_SNAPSHOT_APPEND_ONLY');
END;

DROP TRIGGER IF EXISTS trg_context_retrieval_events_append_only_delete;
CREATE TRIGGER trg_context_retrieval_events_append_only_delete
BEFORE DELETE ON context_retrieval_events
WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
  AND NOT EXISTS (SELECT 1 FROM _project_deletions WHERE project_id = OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_RETRIEVAL_APPEND_ONLY');
END;

DROP TRIGGER IF EXISTS trg_memory_revisions_append_only_delete;
CREATE TRIGGER trg_memory_revisions_append_only_delete
BEFORE DELETE ON memory_revisions
WHEN EXISTS (SELECT 1 FROM memory_entries WHERE id = OLD.entry_id)
  AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
  AND NOT EXISTS (SELECT 1 FROM _project_deletions WHERE project_id = OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'MEMORY_REVISION_APPEND_ONLY');
END;

DROP TRIGGER IF EXISTS trg_session_checkpoints_no_direct_delete;
CREATE TRIGGER trg_session_checkpoints_no_direct_delete
BEFORE DELETE ON session_checkpoints
WHEN EXISTS (
  SELECT 1 FROM agent_sessions s
  WHERE s.project_id = OLD.project_id
    AND s.id = OLD.session_id
)
  AND NOT EXISTS (SELECT 1 FROM _project_deletions WHERE project_id = OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'SESSION_CHECKPOINT_DELETE_FORBIDDEN');
END;
`,
};
