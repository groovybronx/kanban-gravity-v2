import type { SqlMigration } from "./types.js";

/**
 * Migration 0005: M6-0 Project Revision Counter (Alt-2 UI Sync).
 *
 * Adds a monotonic `project_revision` integer column to `projects` and atomic
 * AFTER INSERT/UPDATE/DELETE triggers on project-scoped entity tables so every
 * domain mutation advances `projects.project_revision` within the same SQLite
 * transaction. Direct updates to `projects` rows also increment
 * `project_revision` via ProjectRepository.update().
 */
export const MIGRATION_0005_M6_PROJECT_REVISION: SqlMigration = {
  version: 5,
  name: "0005_m6_project_revision",
  sql: `
ALTER TABLE projects
  ADD COLUMN project_revision INTEGER NOT NULL DEFAULT 1;

-- Workflow columns
CREATE TRIGGER trg_proj_rev_workflow_columns_ins
AFTER INSERT ON workflow_columns
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_workflow_columns_upd
AFTER UPDATE ON workflow_columns
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_workflow_columns_del
AFTER DELETE ON workflow_columns
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = OLD.project_id;
END;

-- Tasks
CREATE TRIGGER trg_proj_rev_tasks_ins
AFTER INSERT ON tasks
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_tasks_upd
AFTER UPDATE ON tasks
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_tasks_del
AFTER DELETE ON tasks
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = OLD.project_id;
END;

-- Ideas
CREATE TRIGGER trg_proj_rev_ideas_ins
AFTER INSERT ON ideas
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_ideas_upd
AFTER UPDATE ON ideas
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_ideas_del
AFTER DELETE ON ideas
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = OLD.project_id;
END;

-- Entity links
CREATE TRIGGER trg_proj_rev_entity_links_ins
AFTER INSERT ON entity_links
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_entity_links_del
AFTER DELETE ON entity_links
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = OLD.project_id;
END;

-- Memory entries & conflicts
CREATE TRIGGER trg_proj_rev_memory_entries_ins
AFTER INSERT ON memory_entries
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_memory_entries_upd
AFTER UPDATE ON memory_entries
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_memory_conflicts_ins
AFTER INSERT ON memory_conflicts
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_memory_conflicts_upd
AFTER UPDATE ON memory_conflicts
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

-- Execution runs & checkpoints (ignore heartbeat/lease-only updates to avoid UI refetch storms)
CREATE TRIGGER trg_proj_rev_execution_runs_ins
AFTER INSERT ON execution_runs
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_execution_runs_upd
AFTER UPDATE OF status, completed_at, summary, failure_reason ON execution_runs
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_session_checkpoints_ins
AFTER INSERT ON session_checkpoints
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_session_checkpoints_upd
AFTER UPDATE OF freshness, staleness_reasons ON session_checkpoints
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

-- Conversations, messages & instruction dispatches
CREATE TRIGGER trg_proj_rev_conversations_ins
AFTER INSERT ON conversations
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_conversation_messages_ins
AFTER INSERT ON conversation_messages
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_instruction_dispatches_ins
AFTER INSERT ON instruction_dispatches
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

CREATE TRIGGER trg_proj_rev_instruction_dispatches_upd
AFTER UPDATE ON instruction_dispatches
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;

-- Timeline events (covers checklist updates, git links, and other append-only records)
CREATE TRIGGER trg_proj_rev_timeline_events_ins
AFTER INSERT ON timeline_events
BEGIN
  UPDATE projects SET project_revision = project_revision + 1 WHERE id = NEW.project_id;
END;
`,
};
