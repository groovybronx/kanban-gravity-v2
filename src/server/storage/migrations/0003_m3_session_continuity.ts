import type { SqlMigration } from "./types.js";

/**
 * Milestone 3 forward-only SQLite migration:
 * - agent_sessions (session lifecycle, process ownership metadata)
 * - execution_runs (task execution attempts, leases, monotonic heartbeat_seq, fencing_token, one-active-per-task unique index)
 * - session_checkpoints (append-only resumability snapshots; only freshness & staleness_reasons_json mutable)
 * - context_snapshots (available vs provided context audit with token budget guard)
 * - context_retrieval_events (system_observed_retrieval vs agent_reported_reference attribution)
 */
export const MIGRATION_0003_M3_SESSION_CONTINUITY: SqlMigration = {
  version: 3,
  name: "0003_m3_session_continuity",
  sql: `
-- ============================================================================
-- 1. AGENT SESSIONS
-- ============================================================================
CREATE TABLE agent_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_identity TEXT NOT NULL CHECK (length(trim(agent_identity)) > 0),
  external_conversation_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'abandoned')),
  active_task_id TEXT,
  boot_id TEXT NOT NULL CHECK (length(trim(boot_id)) > 0),
  owner_pid INTEGER CHECK (owner_pid IS NULL OR owner_pid > 0),
  owner_process_start_identity TEXT,
  started_at TEXT NOT NULL,
  last_heartbeat_at TEXT NOT NULL,
  ended_at TEXT,
  UNIQUE (project_id, id),
  FOREIGN KEY (project_id, active_task_id) REFERENCES tasks(project_id, id) ON DELETE RESTRICT,
  CHECK (
    (status IN ('completed', 'abandoned') AND ended_at IS NOT NULL)
    OR (status IN ('active', 'paused') AND ended_at IS NULL)
  )
);

CREATE INDEX idx_agent_sessions_project_status
  ON agent_sessions(project_id, status, last_heartbeat_at DESC);

CREATE INDEX idx_agent_sessions_active_task
  ON agent_sessions(active_task_id);

-- ============================================================================
-- 2. EXECUTION RUNS
-- ============================================================================
CREATE TABLE execution_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  parent_run_id TEXT REFERENCES execution_runs(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'running', 'blocked', 'interrupted', 'awaiting_review', 'approved', 'failed')
  ),
  owner_boot_id TEXT NOT NULL CHECK (length(trim(owner_boot_id)) > 0),
  owner_pid INTEGER NOT NULL CHECK (owner_pid > 0),
  owner_process_start_identity TEXT,
  lease_expires_at TEXT NOT NULL,
  heartbeat_seq INTEGER NOT NULL DEFAULT 0 CHECK (heartbeat_seq >= 0),
  fencing_token INTEGER NOT NULL DEFAULT 1 CHECK (fencing_token >= 1),
  started_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  completed_at TEXT,
  summary TEXT,
  result TEXT,
  error TEXT,
  blocker_reason TEXT,
  interruption_reason TEXT,
  touched_files_json TEXT NOT NULL DEFAULT '[]',
  git_branch TEXT,
  git_commit_sha TEXT,
  UNIQUE (project_id, id),
  FOREIGN KEY (project_id, session_id) REFERENCES agent_sessions(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE RESTRICT,
  CHECK (parent_run_id IS NULL OR parent_run_id <> id),
  CHECK (
    (status IN ('approved', 'failed') AND completed_at IS NOT NULL)
    OR (status NOT IN ('approved', 'failed'))
  )
);

CREATE UNIQUE INDEX idx_execution_runs_one_active_per_task
  ON execution_runs(project_id, task_id)
  WHERE status IN ('queued', 'running', 'blocked');

CREATE INDEX idx_execution_runs_project_status_lease
  ON execution_runs(project_id, status, lease_expires_at);

CREATE INDEX idx_execution_runs_session_started
  ON execution_runs(session_id, started_at DESC);

CREATE INDEX idx_execution_runs_task_started
  ON execution_runs(task_id, started_at DESC);

CREATE INDEX idx_execution_runs_parent
  ON execution_runs(parent_run_id);

-- Retry lineage must stay within the same project. A composite FK cannot be
-- used here because ON DELETE SET NULL would also null the required project_id.
CREATE TRIGGER trg_execution_runs_parent_same_project_insert
BEFORE INSERT ON execution_runs
WHEN NEW.parent_run_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM execution_runs p
    WHERE p.id = NEW.parent_run_id AND p.project_id = NEW.project_id
  )
BEGIN
  SELECT RAISE(ABORT, 'EXECUTION_RUN_PARENT_PROJECT_MISMATCH');
END;

CREATE TRIGGER trg_execution_runs_parent_same_project_update
BEFORE UPDATE OF parent_run_id, project_id ON execution_runs
WHEN NEW.parent_run_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM execution_runs p
    WHERE p.id = NEW.parent_run_id AND p.project_id = NEW.project_id
  )
BEGIN
  SELECT RAISE(ABORT, 'EXECUTION_RUN_PARENT_PROJECT_MISMATCH');
END;

-- ============================================================================
-- 3. SESSION CHECKPOINTS (append-only payload; freshness metadata updatable)
-- ============================================================================
CREATE TABLE session_checkpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  task_id TEXT,
  run_id TEXT,
  objective TEXT NOT NULL,
  current_state TEXT NOT NULL,
  completed_work_json TEXT NOT NULL DEFAULT '[]',
  recent_actions_json TEXT NOT NULL DEFAULT '[]',
  decisions_json TEXT NOT NULL DEFAULT '[]',
  assumptions_json TEXT NOT NULL DEFAULT '[]',
  blockers_json TEXT NOT NULL DEFAULT '[]',
  memory_refs_json TEXT NOT NULL DEFAULT '[]',
  next_action TEXT NOT NULL,
  git_branch TEXT,
  git_head_sha TEXT,
  stale_if_paths_json TEXT NOT NULL DEFAULT '[]',
  freshness TEXT NOT NULL DEFAULT 'unverified' CHECK (freshness IN ('valid', 'stale', 'unverified')),
  staleness_reasons_json TEXT NOT NULL DEFAULT '[]',
  operation_kind TEXT NOT NULL DEFAULT 'checkpoint' CHECK (operation_kind IN ('checkpoint', 'end_session')),
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id, session_id) REFERENCES agent_sessions(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, run_id) REFERENCES execution_runs(project_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_session_checkpoints_idempotency
  ON session_checkpoints(project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_session_checkpoints_session_created
  ON session_checkpoints(session_id, created_at DESC, id DESC);

CREATE INDEX idx_session_checkpoints_task_created
  ON session_checkpoints(project_id, task_id, created_at DESC, id DESC);

CREATE INDEX idx_session_checkpoints_run_created
  ON session_checkpoints(run_id, created_at DESC, id DESC);

-- A checkpoint that names a run must belong to the same session and task as
-- that run, so task- and session-scoped resume lookups cannot return foreign work.
CREATE TRIGGER trg_session_checkpoints_run_consistency_insert
BEFORE INSERT ON session_checkpoints
WHEN NEW.run_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM execution_runs r
    WHERE r.project_id = NEW.project_id
      AND r.id = NEW.run_id
      AND r.session_id = NEW.session_id
      AND r.task_id = NEW.task_id
  )
BEGIN
  SELECT RAISE(ABORT, 'SESSION_CHECKPOINT_RUN_MISMATCH');
END;

CREATE TRIGGER trg_session_checkpoints_immutable_payload
BEFORE UPDATE ON session_checkpoints
WHEN (
  NEW.id IS NOT OLD.id
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.session_id IS NOT OLD.session_id
  OR NEW.task_id IS NOT OLD.task_id
  OR NEW.run_id IS NOT OLD.run_id
  OR NEW.objective IS NOT OLD.objective
  OR NEW.current_state IS NOT OLD.current_state
  OR NEW.completed_work_json IS NOT OLD.completed_work_json
  OR NEW.recent_actions_json IS NOT OLD.recent_actions_json
  OR NEW.decisions_json IS NOT OLD.decisions_json
  OR NEW.assumptions_json IS NOT OLD.assumptions_json
  OR NEW.blockers_json IS NOT OLD.blockers_json
  OR NEW.memory_refs_json IS NOT OLD.memory_refs_json
  OR NEW.next_action IS NOT OLD.next_action
  OR NEW.git_branch IS NOT OLD.git_branch
  OR NEW.git_head_sha IS NOT OLD.git_head_sha
  OR NEW.stale_if_paths_json IS NOT OLD.stale_if_paths_json
  OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.created_at IS NOT OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'SESSION_CHECKPOINT_PAYLOAD_IMMUTABLE');
END;

-- Checkpoints are append-only history: direct deletes are rejected while the
-- owning session exists. Parent-session cascades still run because the session
-- row is already gone by the time the cascaded delete fires.
CREATE TRIGGER trg_session_checkpoints_no_direct_delete
BEFORE DELETE ON session_checkpoints
WHEN EXISTS (
  SELECT 1 FROM agent_sessions s
  WHERE s.project_id = OLD.project_id
    AND s.id = OLD.session_id
)
BEGIN
  SELECT RAISE(ABORT, 'SESSION_CHECKPOINT_DELETE_FORBIDDEN');
END;

-- ============================================================================
-- 4. CONTEXT SNAPSHOTS
-- ============================================================================
CREATE TABLE context_snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT,
  run_id TEXT,
  task_id TEXT,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('session_start', 'context_request', 'resume')),
  token_budget INTEGER NOT NULL CHECK (token_budget > 0),
  token_estimate INTEGER NOT NULL CHECK (token_estimate >= 0),
  truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  available_counts_json TEXT NOT NULL DEFAULT '{"activeTasks":0,"memoryEntriesByTheme":{},"checkpoints":0}',
  provided_items_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, id),
  FOREIGN KEY (project_id, session_id) REFERENCES agent_sessions(project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, run_id) REFERENCES execution_runs(project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE RESTRICT,
  CHECK (token_estimate <= token_budget)
);

CREATE INDEX idx_context_snapshots_project_created
  ON context_snapshots(project_id, created_at DESC, id DESC);

CREATE INDEX idx_context_snapshots_session_created
  ON context_snapshots(session_id, created_at DESC, id DESC);

CREATE INDEX idx_context_snapshots_run_created
  ON context_snapshots(run_id, created_at DESC, id DESC);

CREATE TRIGGER trg_context_snapshots_append_only_update
BEFORE UPDATE ON context_snapshots
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_SNAPSHOT_APPEND_ONLY');
END;

CREATE TRIGGER trg_context_snapshots_run_consistency_insert
BEFORE INSERT ON context_snapshots
WHEN NEW.run_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM execution_runs r
    WHERE r.project_id = NEW.project_id
      AND r.id = NEW.run_id
      AND (NEW.session_id IS NULL OR r.session_id = NEW.session_id)
      AND (NEW.task_id IS NULL OR r.task_id = NEW.task_id)
  )
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_SNAPSHOT_RUN_SCOPE_MISMATCH');
END;

-- ============================================================================
-- 5. CONTEXT RETRIEVAL EVENTS
-- ============================================================================
CREATE TABLE context_retrieval_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT,
  run_id TEXT,
  snapshot_id TEXT,
  tool_name TEXT NOT NULL CHECK (length(trim(tool_name)) > 0),
  query_params_json TEXT NOT NULL DEFAULT '{}',
  returned_entity_ids_json TEXT NOT NULL DEFAULT '[]',
  agent_reported_used_ids_json TEXT NOT NULL DEFAULT '[]',
  attribution_confidence TEXT NOT NULL CHECK (
    attribution_confidence IN ('system_observed_retrieval', 'agent_reported_reference')
  ),
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id, session_id) REFERENCES agent_sessions(project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, run_id) REFERENCES execution_runs(project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, snapshot_id) REFERENCES context_snapshots(project_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_context_retrieval_events_project_created
  ON context_retrieval_events(project_id, created_at DESC, id DESC);

CREATE INDEX idx_context_retrieval_events_session_created
  ON context_retrieval_events(session_id, created_at DESC, id DESC);

CREATE INDEX idx_context_retrieval_events_run_created
  ON context_retrieval_events(run_id, created_at DESC, id DESC);

CREATE INDEX idx_context_retrieval_events_snapshot
  ON context_retrieval_events(snapshot_id);

CREATE TRIGGER trg_context_retrieval_events_append_only_update
BEFORE UPDATE ON context_retrieval_events
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_RETRIEVAL_EVENT_APPEND_ONLY');
END;

CREATE TRIGGER trg_context_retrieval_events_run_consistency_insert
BEFORE INSERT ON context_retrieval_events
WHEN NEW.run_id IS NOT NULL
  AND NEW.session_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM execution_runs r
    WHERE r.project_id = NEW.project_id
      AND r.id = NEW.run_id
      AND r.session_id = NEW.session_id
  )
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_RETRIEVAL_RUN_SESSION_MISMATCH');
END;

CREATE TRIGGER trg_context_retrieval_events_snapshot_consistency_insert
BEFORE INSERT ON context_retrieval_events
WHEN NEW.snapshot_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM context_snapshots cs
    WHERE cs.project_id = NEW.project_id
      AND cs.id = NEW.snapshot_id
      AND (cs.session_id IS NULL OR NEW.session_id IS NULL OR cs.session_id = NEW.session_id)
      AND (cs.run_id IS NULL OR NEW.run_id IS NULL OR cs.run_id = NEW.run_id)
  )
BEGIN
  SELECT RAISE(ABORT, 'CONTEXT_RETRIEVAL_SNAPSHOT_SCOPE_MISMATCH');
END;
`,
};
