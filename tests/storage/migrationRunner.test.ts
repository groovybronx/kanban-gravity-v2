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

  it("applies M1 schema cleanly, is idempotent on re-run, and passes PRAGMA integrity/FK checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-mig-init-"));
    const dbPath = join(dir, "kanban.db");
    const tx = await SqliteTransactionManager.open({ dbPath });
    cleanups.push(() => {
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const runner = new MigrationRunner(tx);
    const first = await runner.run();
    expect(first.applied).toHaveLength(1);
    expect(first.applied[0]?.version).toBe(1);
    expect(first.alreadyAppliedCount).toBe(0);
    expect(first.backupPath).toBeNull();

    const second = await runner.run();
    expect(second.applied).toHaveLength(0);
    expect(second.alreadyAppliedCount).toBe(1);
    expect(second.backupPath).toBeNull();

    const integrity = tx.checkIntegrity();
    expect(integrity.quickCheckOk).toBe(true);
    expect(integrity.foreignKeyViolations).toEqual([]);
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

    const migrationV2: SqlMigration = {
      version: 2,
      name: "0002_test_noop_table",
      sql: "CREATE TABLE test_v2_probe (id TEXT PRIMARY KEY);",
    };
    const runnerV2 = new MigrationRunner(tx, [...ALL_MIGRATIONS, migrationV2]);
    const upgrade = await runnerV2.run({ backupDir });

    expect(upgrade.applied).toHaveLength(1);
    expect(upgrade.applied[0]?.version).toBe(2);
    expect(upgrade.backupPath).not.toBeNull();
    expect(existsSync(upgrade.backupPath ?? "")).toBe(true);
  });
});
