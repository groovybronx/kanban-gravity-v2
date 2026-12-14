import { BUILT_IN_MEMORY_THEMES } from "../../../shared/schemas/memory.js";
import type { SqlMigration } from "./types.js";

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const BUILT_IN_THEME_SEED_SQL = BUILT_IN_MEMORY_THEMES.map(
  (theme) => `INSERT INTO memory_theme_schemas (
  project_id,
  theme_id,
  schema_version,
  display_name,
  description,
  json_schema,
  canonical_key_fields_json,
  contradiction_check_fields_json,
  approval_policy,
  is_active,
  created_at
) VALUES (
  '*',
  ${sqlStringLiteral(theme.themeId)},
  ${theme.schemaVersion},
  ${sqlStringLiteral(theme.displayName)},
  ${sqlStringLiteral(theme.description)},
  ${sqlStringLiteral(theme.jsonSchema)},
  ${sqlStringLiteral(JSON.stringify(theme.canonicalKeyFields))},
  ${sqlStringLiteral(JSON.stringify(theme.contradictionCheckFields))},
  ${sqlStringLiteral(theme.approvalPolicy)},
  1,
  '2026-12-14T00:00:00.000Z'
);`,
).join("\n");

export const MIGRATION_0002_M2_DYNAMIC_MEMORY: SqlMigration = {
  version: 2,
  name: "0002_m2_dynamic_memory",
  sql: `
CREATE TABLE memory_theme_schemas (
  project_id TEXT NOT NULL,
  theme_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  display_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  json_schema TEXT NOT NULL,
  canonical_key_fields_json TEXT NOT NULL,
  contradiction_check_fields_json TEXT NOT NULL,
  approval_policy TEXT NOT NULL CHECK (approval_policy IN ('approval_required', 'verify_with_evidence')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, theme_id, schema_version)
);

${BUILT_IN_THEME_SEED_SQL}

CREATE TABLE memory_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  theme_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  canonical_key TEXT NOT NULL,
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_text TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  affected_paths_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('proposed', 'active', 'deprecated', 'superseded', 'rejected')),
  reliability TEXT NOT NULL CHECK (reliability IN ('observed', 'verified', 'approved')),
  approved_by TEXT,
  approved_at TEXT,
  superseded_by_id TEXT REFERENCES memory_entries(id) ON DELETE SET NULL,
  current_revision INTEGER NOT NULL DEFAULT 1 CHECK (current_revision >= 1),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  legacy_id TEXT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (reliability = 'approved' AND approved_by IS NOT NULL AND approved_at IS NOT NULL)
    OR (reliability != 'approved' AND approved_by IS NULL AND approved_at IS NULL)
  ),
  CHECK (NOT (status = 'proposed' AND reliability = 'approved')),
  CHECK (NOT (status = 'superseded' AND reliability = 'observed')),
  CHECK (NOT (status = 'rejected' AND reliability = 'approved'))
);

CREATE INDEX idx_memory_entries_canonical
  ON memory_entries(project_id, theme_id, canonical_key);

CREATE INDEX idx_memory_entries_status_rel
  ON memory_entries(project_id, status, reliability, updated_at DESC);

CREATE TABLE memory_revisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  previous_payload_json TEXT,
  status_at_revision TEXT NOT NULL CHECK (status_at_revision IN ('proposed', 'active', 'deprecated', 'superseded', 'rejected')),
  reliability_at_revision TEXT NOT NULL CHECK (reliability_at_revision IN ('observed', 'verified', 'approved')),
  change_type TEXT NOT NULL CHECK (change_type IN ('create', 'enrich', 'correct', 'approve', 'reject', 'deprecate', 'supersede', 'restore')),
  change_reason TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system')),
  actor_id TEXT NOT NULL,
  provenance_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (entry_id, revision_number)
);

CREATE INDEX idx_memory_revisions_entry
  ON memory_revisions(project_id, entry_id, revision_number ASC);

CREATE TRIGGER trg_memory_revisions_append_only_update
BEFORE UPDATE ON memory_revisions
BEGIN
  SELECT RAISE(ABORT, 'MEMORY_REVISION_APPEND_ONLY');
END;

CREATE TABLE memory_conflicts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entry_a_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
  entry_b_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
  conflict_type TEXT NOT NULL CHECK (conflict_type IN ('duplicate_candidate', 'semantic_contradiction', 'canonical_key_collision')),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolution_note TEXT,
  resolved_by TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  CHECK (entry_a_id != entry_b_id)
);

CREATE INDEX idx_memory_conflicts_project_status
  ON memory_conflicts(project_id, status, created_at DESC);

CREATE VIRTUAL TABLE fts_memory USING fts5(
  title,
  payload_text,
  tags_json,
  affected_paths_json,
  content='memory_entries',
  content_rowid='rowid',
  tokenize='porter unicode61'
);

CREATE TRIGGER trg_memory_entries_fts_insert
AFTER INSERT ON memory_entries
BEGIN
  INSERT INTO fts_memory(rowid, title, payload_text, tags_json, affected_paths_json)
  VALUES (NEW.rowid, NEW.title, NEW.payload_text, NEW.tags_json, NEW.affected_paths_json);
END;

CREATE TRIGGER trg_memory_entries_fts_update
AFTER UPDATE ON memory_entries
BEGIN
  INSERT INTO fts_memory(fts_memory, rowid, title, payload_text, tags_json, affected_paths_json)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.payload_text, OLD.tags_json, OLD.affected_paths_json);
  INSERT INTO fts_memory(rowid, title, payload_text, tags_json, affected_paths_json)
  VALUES (NEW.rowid, NEW.title, NEW.payload_text, NEW.tags_json, NEW.affected_paths_json);
END;

CREATE TRIGGER trg_memory_entries_fts_delete
AFTER DELETE ON memory_entries
BEGIN
  INSERT INTO fts_memory(fts_memory, rowid, title, payload_text, tags_json, affected_paths_json)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.payload_text, OLD.tags_json, OLD.affected_paths_json);
END;

DROP TRIGGER IF EXISTS trg_entity_links_validate_insert;
DROP TRIGGER IF EXISTS trg_entity_links_validate_update;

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
    WHEN NEW.source_type = 'memory' AND NOT EXISTS (
      SELECT 1 FROM memory_entries WHERE project_id = NEW.project_id AND id = NEW.source_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
  END;

  SELECT CASE
    WHEN NEW.target_type = 'task' AND NOT EXISTS (
      SELECT 1 FROM tasks WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'idea' AND NOT EXISTS (
      SELECT 1 FROM ideas WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'memory' AND NOT EXISTS (
      SELECT 1 FROM memory_entries WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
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
    WHEN NEW.source_type = 'memory' AND NOT EXISTS (
      SELECT 1 FROM memory_entries WHERE project_id = NEW.project_id AND id = NEW.source_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
  END;

  SELECT CASE
    WHEN NEW.target_type = 'task' AND NOT EXISTS (
      SELECT 1 FROM tasks WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'idea' AND NOT EXISTS (
      SELECT 1 FROM ideas WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
    WHEN NEW.target_type = 'memory' AND NOT EXISTS (
      SELECT 1 FROM memory_entries WHERE project_id = NEW.project_id AND id = NEW.target_id
    ) THEN RAISE(ABORT, 'ORPHAN_ENTITY_LINK')
  END;
END;

CREATE TRIGGER trg_memory_entries_after_delete_cleanup_links
AFTER DELETE ON memory_entries
BEGIN
  DELETE FROM entity_links
  WHERE project_id = OLD.project_id
    AND ((source_type = 'memory' AND source_id = OLD.id)
      OR (target_type = 'memory' AND target_id = OLD.id));
END;
`,
};
