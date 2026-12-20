import type { SqlMigration } from "./types.js";
import { MIGRATION_0002_M2_DYNAMIC_MEMORY } from "./0002_m2_dynamic_memory.js";
import { MIGRATION_0003_M3_SESSION_CONTINUITY } from "./0003_m3_session_continuity.js";
import { MIGRATION_0004_M5_CONVERSATIONS_AND_INSTRUCTIONS } from "./0004_m5_conversations_and_instructions.js";
import { MIGRATION_0005_M6_PROJECT_REVISION } from "./0005_m6_project_revision.js";
import { MIGRATION_0006_AUDIT_P0_TRIGGERS } from "./0006_audit_p0_triggers.js";
import { MIGRATION_0007_IDEMPOTENCY_KEYS } from "./0007_idempotency_keys.js";
import { MIGRATION_0008_PROJECT_DELETE_GUARDS } from "./0008_project_delete_guards.js";

/**
 * Milestone 1 Core Storage & Work Domain DDL:
 * - projects, workflow_columns, tasks, task_checklist_items, ideas, entity_links, timeline_events
 * - fts_timeline (FTS5 virtual table + append-only sync trigger)
 * - Staged M1 polymorphic triggers on entity_links (validates task/idea in same project_id;
 *   rejects memory endpoints until M2 creates memory_entries)
 * - AFTER DELETE cleanup triggers on tasks and ideas
 */
export const MIGRATION_0001_M1_CORE_WORK_DOMAIN: SqlMigration = {
  version: 1,
  name: "0001_m1_core_work_domain",
  sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  workspace_path TEXT,
  key_prefix TEXT NOT NULL,
  next_task_number INTEGER NOT NULL DEFAULT 1 CHECK (next_task_number >= 1),
  next_idea_number INTEGER NOT NULL DEFAULT 1 CHECK (next_idea_number >= 1),
  settings_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE workflow_columns (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('backlog', 'active', 'review', 'done')),
  color TEXT NOT NULL,
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  wip_limit INTEGER CHECK (wip_limit IS NULL OR (wip_limit >= 1 AND wip_limit <= 99)),
  action_json TEXT,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX idx_workflow_columns_project_order
  ON workflow_columns(project_id, sort_order ASC);

CREATE TABLE tasks (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  column_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  tags_json TEXT NOT NULL DEFAULT '[]',
  linked_files_json TEXT NOT NULL DEFAULT '[]',
  assignee TEXT,
  due_date TEXT,
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
  blocker_reason TEXT,
  legacy_column_title TEXT,
  legacy_column_role TEXT CHECK (legacy_column_role IS NULL OR legacy_column_role IN ('backlog', 'active', 'review', 'done')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, column_id) REFERENCES workflow_columns(project_id, id)
);

CREATE INDEX idx_tasks_project_column_order
  ON tasks(project_id, column_id, sort_order ASC);

CREATE TABLE task_checklist_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_task_checklist_items_task_order
  ON task_checklist_items(project_id, task_id, sort_order ASC);

CREATE TABLE ideas (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  exploration_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('captured', 'exploring', 'promoted', 'archived')),
  priority TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  tags_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX idx_ideas_project_status
  ON ideas(project_id, status, updated_at DESC);

CREATE TABLE entity_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('task', 'idea', 'memory')),
  source_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('task', 'idea', 'memory')),
  target_id TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('derived_from', 'implements', 'relates_to', 'blocks', 'evidences', 'depends_on', 'refines')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (source_type != target_type OR source_id != target_id),
  UNIQUE (project_id, source_type, source_id, target_type, target_id, relation),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX idx_entity_links_source
  ON entity_links(project_id, source_type, source_id);

CREATE INDEX idx_entity_links_target
  ON entity_links(project_id, target_type, target_id);

-- Staged M1 triggers: validate task/idea endpoints within the same project_id
-- and explicitly reject memory endpoints until M2 creates memory_entries.
CREATE TRIGGER trg_entity_links_validate_insert
BEFORE INSERT ON entity_links
BEGIN
  SELECT CASE
    WHEN NEW.source_type = 'task' AND NOT EXISTS (
      SELECT 1 FROM tasks WHERE project_id = NEW.project_id AND id = NEW.source_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.source_type = 'idea' AND NOT EXISTS (
      SELECT 1 FROM ideas WHERE project_id = NEW.project_id AND id = NEW.source_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.source_type = 'memory' THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
  END;

  SELECT CASE
    WHEN NEW.target_type = 'task' AND NOT EXISTS (
      SELECT 1 FROM tasks WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'idea' AND NOT EXISTS (
      SELECT 1 FROM ideas WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'memory' THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
  END;
END;

CREATE TRIGGER trg_entity_links_validate_update
BEFORE UPDATE ON entity_links
BEGIN
  SELECT CASE
    WHEN NEW.source_type = 'task' AND NOT EXISTS (
      SELECT 1 FROM tasks WHERE project_id = NEW.project_id AND id = NEW.source_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.source_type = 'idea' AND NOT EXISTS (
      SELECT 1 FROM ideas WHERE project_id = NEW.project_id AND id = NEW.source_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.source_type = 'memory' THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
  END;

  SELECT CASE
    WHEN NEW.target_type = 'task' AND NOT EXISTS (
      SELECT 1 FROM tasks WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'idea' AND NOT EXISTS (
      SELECT 1 FROM ideas WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'memory' THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
  END;
END;

CREATE TRIGGER trg_tasks_after_delete_cleanup_links
AFTER DELETE ON tasks
BEGIN
  DELETE FROM entity_links
  WHERE project_id = OLD.project_id
    AND ((source_type = 'task' AND source_id = OLD.id)
      OR (target_type = 'task' AND target_id = OLD.id));
END;

CREATE TRIGGER trg_ideas_after_delete_cleanup_links
AFTER DELETE ON ideas
BEGIN
  DELETE FROM entity_links
  WHERE project_id = OLD.project_id
    AND ((source_type = 'idea' AND source_id = OLD.id)
      OR (target_type = 'idea' AND target_id = OLD.id));
END;

CREATE TABLE timeline_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('project', 'task', 'idea', 'memory', 'decision', 'session', 'git', 'shell')),
  event_type TEXT NOT NULL,
  significance TEXT NOT NULL CHECK (significance IN ('milestone', 'normal', 'audit')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system')),
  actor_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  entity_type TEXT CHECK (entity_type IS NULL OR entity_type IN ('project', 'task', 'idea', 'memory', 'session', 'run')),
  entity_id TEXT,
  legacy_entity_id TEXT,
  session_id TEXT,
  run_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX idx_timeline_events_project_cursor
  ON timeline_events(project_id, created_at DESC, id DESC);

CREATE INDEX idx_timeline_events_entity
  ON timeline_events(project_id, entity_type, entity_id);

CREATE VIRTUAL TABLE fts_timeline USING fts5(
  summary,
  event_type,
  entity_id,
  content='timeline_events',
  content_rowid='rowid'
);

CREATE TRIGGER trg_timeline_events_fts_insert
AFTER INSERT ON timeline_events
BEGIN
  INSERT INTO fts_timeline(rowid, summary, event_type, entity_id)
  VALUES (NEW.rowid, NEW.summary, NEW.event_type, COALESCE(NEW.entity_id, ''));
END;

CREATE TRIGGER trg_timeline_events_fts_delete
AFTER DELETE ON timeline_events
BEGIN
  INSERT INTO fts_timeline(fts_timeline, rowid, summary, event_type, entity_id)
  VALUES ('delete', OLD.rowid, OLD.summary, OLD.event_type, COALESCE(OLD.entity_id, ''));
END;

CREATE TRIGGER trg_timeline_events_append_only_update
BEFORE UPDATE ON timeline_events
BEGIN
  SELECT RAISE(ABORT, 'TIMELINE_APPEND_ONLY');
END;
`,
};

export const ALL_MIGRATIONS: ReadonlyArray<SqlMigration> = [
  MIGRATION_0001_M1_CORE_WORK_DOMAIN,
  MIGRATION_0002_M2_DYNAMIC_MEMORY,
  MIGRATION_0003_M3_SESSION_CONTINUITY,
  MIGRATION_0004_M5_CONVERSATIONS_AND_INSTRUCTIONS,
  MIGRATION_0005_M6_PROJECT_REVISION,
  MIGRATION_0006_AUDIT_P0_TRIGGERS,
  MIGRATION_0007_IDEMPOTENCY_KEYS,
  MIGRATION_0008_PROJECT_DELETE_GUARDS,
];
