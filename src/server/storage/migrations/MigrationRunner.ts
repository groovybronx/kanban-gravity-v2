import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  InvariantViolationError,
  MigrationChecksumError,
} from "../../../shared/errors.js";
import { SqliteTransactionManager } from "../SqliteTransactionManager.js";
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

    const knownByVersion = new Map<
      number,
      { readonly migration: SqlMigration; readonly checksum: string }
    >();
    for (const migration of this.migrations) {
      knownByVersion.set(migration.version, {
        migration,
        checksum: computeChecksum(migration.sql),
      });
    }

    const existing = this.txManager.runReadOnly((db) =>
      readAppliedMigrations(db),
    );
    const appliedByVersion = new Map<number, AppliedMigrationRecord>();
    for (const rec of existing) {
      const known = knownByVersion.get(rec.version);
      if (known === undefined) {
        throw new InvariantViolationError(
          `Database contains unknown or newer migration version ${rec.version} (${rec.name}) not supported by this build.`,
          { version: rec.version, name: rec.name },
        );
      }
      if (rec.checksum !== known.checksum) {
        throw new MigrationChecksumError(
          rec.version,
          known.migration.name,
          rec.checksum,
          known.checksum,
        );
      }
      appliedByVersion.set(rec.version, rec);
    }

    const pending: Array<{
      readonly migration: SqlMigration;
      readonly checksum: string;
    }> = [];
    for (const migration of this.migrations) {
      if (!appliedByVersion.has(migration.version)) {
        pending.push({
          migration,
          checksum: computeChecksum(migration.sql),
        });
      }
    }

    if (pending.length === 0) {
      this.txManager.runReadOnly((db) => this.assertIntegrityCleanOnDb(db));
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
      const didApply = await this.txManager.runInTransaction((db) => {
        // Re-read schema_migrations inside BEGIN IMMEDIATE so concurrent startup windows
        // do not re-apply a migration that another process just committed.
        const currentRows = readAppliedMigrations(db);
        const alreadyInTx = currentRows.find(
          (row) => row.version === migration.version,
        );
        if (alreadyInTx !== undefined) {
          if (alreadyInTx.checksum !== checksum) {
            throw new MigrationChecksumError(
              migration.version,
              migration.name,
              alreadyInTx.checksum,
              checksum,
            );
          }
          return false;
        }

        for (const rec of currentRows) {
          if (!knownByVersion.has(rec.version)) {
            throw new InvariantViolationError(
              `Database contains unknown or newer migration version ${rec.version} (${rec.name}) not supported by this build.`,
              { version: rec.version, name: rec.name },
            );
          }
        }

        db.exec(migration.sql);
        db.prepare(
          `INSERT INTO schema_migrations (version, name, applied_at, checksum)
           VALUES (?, ?, ?, ?);`,
        ).run(migration.version, migration.name, appliedAt, checksum);

        // Verify integrity and foreign keys BEFORE COMMIT so failures roll back atomically.
        this.assertIntegrityCleanOnDb(db);
        return true;
      });

      if (didApply) {
        newlyApplied.push({
          version: migration.version,
          name: migration.name,
          appliedAt,
          checksum,
        });
      }
    }

    return {
      applied: newlyApplied,
      alreadyAppliedCount: existing.length,
      backupPath,
    };
  }

  private assertIntegrityCleanOnDb(db: DatabaseSync): void {
    const integrity = SqliteTransactionManager.checkIntegrityOnDb(db);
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
