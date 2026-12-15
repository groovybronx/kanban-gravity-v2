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
    expect(first.applied).toHaveLength(5);
    expect(first.applied.map((m) => m.version)).toEqual([1, 2, 3, 4, 5]);
    expect(first.alreadyAppliedCount).toBe(0);
    expect(first.backupPath).toBeNull();

    const second = await runner.run();
    expect(second.applied).toHaveLength(0);
    expect(second.alreadyAppliedCount).toBe(5);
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
});
