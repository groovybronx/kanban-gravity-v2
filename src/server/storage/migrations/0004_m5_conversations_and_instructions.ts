import type { SqlMigration } from "./types.js";

/**
 * Milestone 5 forward-only SQLite migration:
 * - conversations (scoped to project | task | idea | memory)
 * - conversation_messages (with optional idempotency_key dedup)
 * - instruction_dispatches (human -> agent instruction bridge state machine)
 */
export const MIGRATION_0004_M5_CONVERSATIONS_AND_INSTRUCTIONS: SqlMigration = {
  version: 4,
  name: "0004_m5_conversations_and_instructions",
  sql: `
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('project', 'task', 'idea', 'memory')),
  scope_id TEXT,
  title TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, id)
);

CREATE UNIQUE INDEX idx_conversations_scope_unique
  ON conversations(project_id, scope_type, COALESCE(scope_id, ''));

CREATE TABLE conversation_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('human', 'agent', 'system')),
  author_id TEXT NOT NULL CHECK (length(trim(author_id)) > 0),
  content TEXT NOT NULL CHECK (length(trim(content)) > 0),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id, conversation_id) REFERENCES conversations(project_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_conversation_messages_conv_created
  ON conversation_messages(project_id, conversation_id, created_at ASC, id ASC);

CREATE UNIQUE INDEX idx_conversation_messages_idempotency
  ON conversation_messages(project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE instruction_dispatches (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  task_id TEXT,
  session_id TEXT,
  content TEXT NOT NULL CHECK (length(trim(content)) > 0),
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'delivered', 'delivery_unknown', 'acknowledged', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) > 0),
  acknowledged_by TEXT,
  acknowledged_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id, conversation_id) REFERENCES conversations(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE SET NULL,
  FOREIGN KEY (project_id, session_id) REFERENCES agent_sessions(project_id, id) ON DELETE SET NULL
);

CREATE INDEX idx_instruction_dispatches_project_state
  ON instruction_dispatches(project_id, state, created_at ASC);
`,
};
