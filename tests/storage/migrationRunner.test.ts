import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_MIGRATIONS,
  MigrationChecksumError,
  MigrationRunner,
  SqliteTransactionManager,
  type SqlMigration,
} from "../../src/server/index.js";

describe("MigrationRunner (schema_migrations, idempotency, checksum & backup)", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it("applies M1 + M2 + M3 schemas cleanly, is idempotent on re-run, and passes PRAGMA integrity/FK checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-mig-init-"));
    const dbPath = join(dir, "kanban.db");
    const tx = await SqliteTransactionManager.open({ dbPath });
    cleanups.push(() => {
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const runner = new MigrationRunner(tx);
    const first = await runner.run();
    expect(first.applied).toHaveLength(8);
    expect(first.applied.map((m) => m.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(first.alreadyAppliedCount).toBe(0);
    expect(first.backupPath).toBeNull();

    const second = await runner.run();
    expect(second.applied).toHaveLength(0);
    expect(second.alreadyAppliedCount).toBe(8);
    expect(second.backupPath).toBeNull();

    const integrity = tx.checkIntegrity();
    expect(integrity.quickCheckOk).toBe(true);
    expect(integrity.foreignKeyViolations).toEqual([]);

    // Verify M2 7-theme seed & SQL CHECK / append-only triggers
    tx.runReadOnly((db) => {
      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM memory_theme_schemas WHERE project_id = '*';`,
        )
        .get() as { cnt: number };
      expect(countRow.cnt).toBe(7);
    });
  });

  it("detects modified applied migration scripts via SHA-256 checksum", async () => {
    const tx = await SqliteTransactionManager.open({ dbPath: ":memory:" });
    cleanups.push(() => tx.close());

    const runner1 = new MigrationRunner(tx, ALL_MIGRATIONS);
    await runner1.run();

    const tampered: SqlMigration = {
      version: 1,
      name: "0001_m1_core_work_domain",
      sql: `${ALL_MIGRATIONS[0]?.sql ?? ""}\n-- tampered`,
    };
    const runner2 = new MigrationRunner(tx, [tampered]);
    await expect(runner2.run()).rejects.toBeInstanceOf(MigrationChecksumError);
  });

  it("creates a non-destructive .bak pre-upgrade backup when upgrading an existing database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-mig-backup-"));
    const dbPath = join(dir, "kanban.db");
    const backupDir = join(dir, "backups");
    const tx = await SqliteTransactionManager.open({ dbPath });
    cleanups.push(() => {
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const runnerV1 = new MigrationRunner(tx, ALL_MIGRATIONS);
    await runnerV1.run({ backupDir });

    const migrationV999: SqlMigration = {
      version: 999,
      name: "0999_test_noop_table",
      sql: "CREATE TABLE test_v999_probe (id TEXT PRIMARY KEY);",
    };
    const runnerV999 = new MigrationRunner(tx, [
      ...ALL_MIGRATIONS,
      migrationV999,
    ]);
    const upgrade = await runnerV999.run({ backupDir });

    expect(upgrade.applied).toHaveLength(1);
    expect(upgrade.applied[0]?.version).toBe(999);
    expect(upgrade.backupPath).not.toBeNull();
    expect(existsSync(upgrade.backupPath ?? "")).toBe(true);

    // Older build with smaller migration catalog rejects already-upgraded DB.
    const olderRunner = new MigrationRunner(tx, ALL_MIGRATIONS);
    await expect(olderRunner.run()).rejects.toThrow(
      /unknown or newer migration/i,
    );
  });

  it("handles concurrent startup MigrationRunner.run() calls cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-mig-concurrent-"));
    const dbPath = join(dir, "concurrent.db");
    const tx1 = await SqliteTransactionManager.open({ dbPath });
    const tx2 = await SqliteTransactionManager.open({ dbPath });
    cleanups.push(() => {
      tx1.close();
      tx2.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const runner1 = new MigrationRunner(tx1, ALL_MIGRATIONS);
    const runner2 = new MigrationRunner(tx2, ALL_MIGRATIONS);
    const [res1, res2] = await Promise.all([runner1.run(), runner2.run()]);

    const totalApplied = res1.applied.length + res2.applied.length;
    expect(totalApplied).toBe(ALL_MIGRATIONS.length);
    expect(tx1.checkIntegrity().quickCheckOk).toBe(true);
  });

  it("migration 0006 fixes project_revision update triggers and enforces append-only DELETE guards", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-mig-0006-"));
    const dbPath = join(dir, "audit-p0.db");
    const tx = await SqliteTransactionManager.open({ dbPath });
    cleanups.push(() => {
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await new MigrationRunner(tx, ALL_MIGRATIONS).run();

    const now = "2026-12-20T00:00:00.000Z";
    await tx.runInTransaction((db) => {
      db.prepare(
        `INSERT INTO projects (id, slug, name, description, status, key_prefix, settings_json, created_at, updated_at)
         VALUES ('p1', 'proj', 'Proj', '', 'active', 'PRJ', '{}', ?, ?);`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO workflow_columns (project_id, id, title, role, color, sort_order)
         VALUES ('p1', 'c1', 'Active', 'active', '#3b82f6', 0);`,
      ).run();
      db.prepare(
        `INSERT INTO tasks (project_id, id, column_id, sort_order, title, priority, created_at, updated_at)
         VALUES ('p1', 't1', 'c1', 0, 'Task', 'medium', ?, ?);`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO agent_sessions (id, project_id, agent_identity, status, active_task_id, boot_id, started_at, last_heartbeat_at)
         VALUES ('s1', 'p1', 'agent:1', 'active', 't1', 'boot-1', ?, ?);`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO execution_runs (id, project_id, session_id, task_id, status, owner_boot_id, owner_pid, lease_expires_at, started_at, last_activity_at)
         VALUES ('r1', 'p1', 's1', 't1', 'running', 'boot-1', 1234, ?, ?, ?);`,
      ).run(now, now, now);
      db.prepare(
        `INSERT INTO session_checkpoints (id, project_id, session_id, task_id, run_id, objective, current_state, next_action, created_at)
         VALUES ('cp1', 'p1', 's1', 't1', 'r1', 'obj', 'state', 'next', ?);`,
      ).run(now);
      db.prepare(
        `INSERT INTO timeline_events (id, project_id, category, event_type, significance, actor_type, actor_id, summary, entity_type, entity_id, payload_json, created_at)
         VALUES ('ev1', 'p1', 'task', 'TaskCreated', 'normal', 'human', 'u1', 'Created', 'task', 't1', '{}', ?);`,
      ).run(now);
      db.prepare(
        `INSERT INTO context_snapshots (id, project_id, session_id, run_id, task_id, trigger_type, token_budget, token_estimate, truncated, created_at)
         VALUES ('cs1', 'p1', 's1', 'r1', 't1', 'context_request', 2000, 100, 0, ?);`,
      ).run(now);
      db.prepare(
        `INSERT INTO context_retrieval_events (id, project_id, session_id, run_id, snapshot_id, tool_name, attribution_confidence, created_at)
         VALUES ('cr1', 'p1', 's1', 'r1', 'cs1', 'task_search', 'system_observed_retrieval', ?);`,
      ).run(now);
    });

    const getRev = (): number =>
      (
        tx.runReadOnly((db) =>
          db
            .prepare("SELECT project_revision FROM projects WHERE id = 'p1';")
            .get(),
        ) as { project_revision: number }
      ).project_revision;

    const rev0 = getRev();
    await tx.runInTransaction((db) => {
      db.prepare(
        "UPDATE execution_runs SET error = 'boom' WHERE id = 'r1';",
      ).run();
    });
    expect(getRev()).toBe(rev0 + 1);

    await tx.runInTransaction((db) => {
      db.prepare(
        "UPDATE execution_runs SET blocker_reason = 'wait' WHERE id = 'r1';",
      ).run();
    });
    expect(getRev()).toBe(rev0 + 2);

    await tx.runInTransaction((db) => {
      db.prepare(
        "UPDATE execution_runs SET interruption_reason = 'restart' WHERE id = 'r1';",
      ).run();
    });
    expect(getRev()).toBe(rev0 + 3);

    await tx.runInTransaction((db) => {
      db.prepare(
        "UPDATE session_checkpoints SET staleness_reasons_json = '[\"task_column_changed\"]' WHERE id = 'cp1';",
      ).run();
    });
    expect(getRev()).toBe(rev0 + 4);

    // Append-only DELETE guards
    await expect(
      tx.runInTransaction((db) => {
        db.prepare("DELETE FROM timeline_events WHERE id = 'ev1';").run();
      }),
    ).rejects.toThrow(/TIMELINE_APPEND_ONLY/);

    await expect(
      tx.runInTransaction((db) => {
        db.prepare("DELETE FROM context_snapshots WHERE id = 'cs1';").run();
      }),
    ).rejects.toThrow(/CONTEXT_SNAPSHOT_APPEND_ONLY/);

    await expect(
      tx.runInTransaction((db) => {
        db.prepare(
          "DELETE FROM context_retrieval_events WHERE id = 'cr1';",
        ).run();
      }),
    ).rejects.toThrow(/CONTEXT_RETRIEVAL_APPEND_ONLY/);
  });
});
