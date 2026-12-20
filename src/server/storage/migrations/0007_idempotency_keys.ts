import type { SqlMigration } from "./types.js";

/**
 * Migration 0007: Idempotency keys for task_create and memory_propose.
 *
 * Matches the partial unique index pattern used in session_checkpoints (0003)
 * and conversation_messages (0004).
 */
export const MIGRATION_0007_IDEMPOTENCY_KEYS: SqlMigration = {
  version: 7,
  name: "0007_idempotency_keys",
  sql: `
ALTER TABLE tasks ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_tasks_project_idempotency
  ON tasks(project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE memory_entries ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_memory_entries_project_idempotency
  ON memory_entries(project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
`,
};
