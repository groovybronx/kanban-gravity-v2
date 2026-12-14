import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  InvariantViolationError,
  MigrationChecksumError,
} from "../../../shared/errors.js";
import type { SqliteTransactionManager } from "../SqliteTransactionManager.js";
import type {
  AppliedMigrationRecord,
  MigrationRunResult,
  SqlMigration,
} from "./types.js";
import { ALL_MIGRATIONS } from "./0001_m1_core_work_domain.js";

function computeChecksum(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readAppliedMigrations(db: DatabaseSync): AppliedMigrationRecord[] {
  const rows = db
    .prepare(
      "SELECT version, name, applied_at, checksum FROM schema_migrations ORDER BY version ASC;",
    )
    .all();

  const records: AppliedMigrationRecord[] = [];
  for (const row of rows) {
    if (
      !isRecord(row) ||
      typeof row["version"] !== "number" ||
      typeof row["name"] !== "string" ||
      typeof row["applied_at"] !== "string" ||
      typeof row["checksum"] !== "string"
    ) {
      throw new InvariantViolationError(
        "Corrupted row in schema_migrations table.",
      );
    }
    records.push({
      version: row["version"],
      name: row["name"],
      appliedAt: row["applied_at"],
      checksum: row["checksum"],
    });
  }
  return records;
}

/**
 * Forward-only SQLite migration runner with SHA-256 checksum verification,
 * pre-upgrade rotated backups, and post-migration integrity / FK verification.
 */
export class MigrationRunner {
  private readonly txManager: SqliteTransactionManager;
  private readonly migrations: ReadonlyArray<SqlMigration>;

  public constructor(
    txManager: SqliteTransactionManager,
    migrations: ReadonlyArray<SqlMigration> = ALL_MIGRATIONS,
  ) {
    this.txManager = txManager;
    this.migrations = [...migrations].sort((a, b) => a.version - b.version);
  }

  public async run(options?: {
    readonly backupDir?: string;
  }): Promise<MigrationRunResult> {
    await this.txManager.runInTransaction((db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL,
          checksum TEXT NOT NULL
        );
      `);
    });

    const existing = this.txManager.runReadOnly((db) =>
      readAppliedMigrations(db),
    );
    const appliedByVersion = new Map<number, AppliedMigrationRecord>();
    for (const rec of existing) {
      appliedByVersion.set(rec.version, rec);
    }

    const pending: Array<{
      readonly migration: SqlMigration;
      readonly checksum: string;
    }> = [];
    for (const migration of this.migrations) {
      const checksum = computeChecksum(migration.sql);
      const already = appliedByVersion.get(migration.version);
      if (already) {
        if (already.checksum !== checksum) {
          throw new MigrationChecksumError(
            migration.version,
            migration.name,
            already.checksum,
            checksum,
          );
        }
      } else {
        pending.push({ migration, checksum });
      }
    }

    if (pending.length === 0) {
      this.assertIntegrityClean();
      return {
        applied: [],
        alreadyAppliedCount: existing.length,
        backupPath: null,
      };
    }

    // Only back up an existing database that already has applied migrations before upgrading.
    const backupPath =
      existing.length > 0
        ? this.txManager.backupDatabase(options?.backupDir)
        : null;

    const newlyApplied: AppliedMigrationRecord[] = [];
    for (const { migration, checksum } of pending) {
      const appliedAt = new Date().toISOString();
      await this.txManager.runInTransaction((db) => {
        db.exec(migration.sql);
        db.prepare(
          `INSERT INTO schema_migrations (version, name, applied_at, checksum)
           VALUES (?, ?, ?, ?);`,
        ).run(migration.version, migration.name, appliedAt, checksum);
      });

      newlyApplied.push({
        version: migration.version,
        name: migration.name,
        appliedAt,
        checksum,
      });
    }

    this.assertIntegrityClean();

    return {
      applied: newlyApplied,
      alreadyAppliedCount: existing.length,
      backupPath,
    };
  }

  private assertIntegrityClean(): void {
    const integrity = this.txManager.checkIntegrity();
    if (!integrity.quickCheckOk) {
      throw new InvariantViolationError(
        "SQLite PRAGMA quick_check failed after migration.",
        {
          messages: integrity.quickCheckMessages,
        },
      );
    }
    if (integrity.foreignKeyViolations.length > 0) {
      throw new InvariantViolationError(
        `SQLite PRAGMA foreign_key_check found ${integrity.foreignKeyViolations.length} violation(s).`,
        { count: integrity.foreignKeyViolations.length },
      );
    }
  }
}
