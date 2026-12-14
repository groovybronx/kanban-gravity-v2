import { DatabaseSync } from "node:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  AmbiguousCommitError,
  InvariantViolationError,
  SqliteContentionError,
  SqliteLockedError,
} from "../../shared/errors.js";
import { classifyContentionError, toError } from "./sqliteErrors.js";

export interface SqliteTransactionManagerOptions {
  readonly dbPath: string;
  /** Ceiling for SQLite busy_timeout in milliseconds (default: 5000 ms per ADR-02). */
  readonly busyTimeoutMs?: number;
  /** Maximum attempts per transaction before failing as retry-exhausted (default: 8). */
  readonly maxAttempts?: number;
  /** Overall retry deadline in milliseconds (default: 10000 ms). */
  readonly retryDeadlineMs?: number;
  /** Maximum rotated .bak backups to retain during pre-upgrade backups (default: 5). */
  readonly maxBackups?: number;
}

export interface IntegrityCheckResult {
  readonly quickCheckOk: boolean;
  readonly quickCheckMessages: ReadonlyArray<string>;
  readonly foreignKeyViolations: ReadonlyArray<ForeignKeyViolation>;
}

export interface ForeignKeyViolation {
  readonly table: string;
  readonly rowid: number;
  readonly parent: string;
  readonly fkid: number;
}

export interface PragmaStatus {
  readonly journalMode: string;
  readonly synchronous: number;
  readonly foreignKeys: number;
  readonly busyTimeout: number;
}

const DEFAULT_BUSY_TIMEOUT_MS = 5000;
const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_RETRY_DEADLINE_MS = 10000;
const DEFAULT_MAX_BACKUPS = 5;
const STARTUP_OPEN_MAX_ATTEMPTS = 15;

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function deterministicJitterMs(seed: string, attempt: number): number {
  let hash = 2166136261;
  const input = `${seed}:${attempt}`;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 17;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readPragmaString(row: unknown, key: string): string {
  if (!isRecord(row) || typeof row[key] !== "string") {
    throw new InvariantViolationError(`Unexpected PRAGMA ${key} result shape.`);
  }
  return row[key];
}

function readPragmaNumber(row: unknown, key: string): number {
  if (!isRecord(row) || typeof row[key] !== "number") {
    throw new InvariantViolationError(`Unexpected PRAGMA ${key} result shape.`);
  }
  return row[key];
}

function hasIsTransaction(db: DatabaseSync): boolean {
  const candidate = db as DatabaseSync & { readonly isTransaction?: boolean };
  return typeof candidate.isTransaction === "boolean"
    ? candidate.isTransaction
    : false;
}

/**
 * Manages a single SQLite DatabaseSync connection following ADR-02 and TU-2 verified guarantees:
 * - PRAGMA busy_timeout set first (5000 ms ceiling), WAL mode, synchronous=NORMAL, foreign_keys=ON.
 * - Full-transaction retry from BEGIN IMMEDIATE with per-retry busy_timeout clamped to remaining deadline.
 * - Distinct non-retryable SQLITE_LOCKED propagation and explicit AmbiguousCommitError on uncertain COMMIT.
 */
export class SqliteTransactionManager {
  public readonly dbPath: string;
  private readonly busyTimeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryDeadlineMs: number;
  private readonly maxBackups: number;
  private db: DatabaseSync | null = null;
  private closed = false;

  private constructor(
    options: SqliteTransactionManagerOptions,
    db: DatabaseSync,
  ) {
    this.dbPath = options.dbPath;
    this.busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryDeadlineMs = options.retryDeadlineMs ?? DEFAULT_RETRY_DEADLINE_MS;
    this.maxBackups = options.maxBackups ?? DEFAULT_MAX_BACKUPS;
    this.db = db;
  }

  public static async open(
    options: SqliteTransactionManagerOptions,
  ): Promise<SqliteTransactionManager> {
    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    if (options.dbPath !== ":memory:") {
      mkdirSync(dirname(options.dbPath), { recursive: true });
    }

    const db = await SqliteTransactionManager.openWithStartupRetry(
      options.dbPath,
      busyTimeoutMs,
    );
    return new SqliteTransactionManager(options, db);
  }

  private static async openWithStartupRetry(
    dbPath: string,
    busyTimeoutMs: number,
  ): Promise<DatabaseSync> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < STARTUP_OPEN_MAX_ATTEMPTS; attempt += 1) {
      let candidate: DatabaseSync | null = null;
      try {
        candidate = new DatabaseSync(dbPath);
        // Set busy_timeout FIRST before any disk-touching PRAGMA.
        candidate.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        if (dbPath !== ":memory:") {
          candidate.exec("PRAGMA journal_mode = WAL;");
        }
        candidate.exec(
          "PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
        );

        const status = SqliteTransactionManager.readPragmaStatus(candidate);
        const expectedJournal = dbPath === ":memory:" ? "memory" : "wal";
        if (
          status.journalMode.toLowerCase() !== expectedJournal ||
          status.synchronous !== 1 ||
          status.foreignKeys !== 1 ||
          status.busyTimeout !== busyTimeoutMs
        ) {
          throw new InvariantViolationError(
            "SQLite PRAGMA verification failed on open.",
            {
              journalMode: status.journalMode,
              expectedJournal,
              synchronous: status.synchronous,
              foreignKeys: status.foreignKeys,
              busyTimeout: status.busyTimeout,
            },
          );
        }
        return candidate;
      } catch (err: unknown) {
        if (candidate !== null) {
          try {
            candidate.close();
          } catch {
            // Closing a failed handle must not mask the original open error.
          }
        }
        const classified = classifyContentionError(err);
        lastError = toError(err);
        if (
          !classified.retryable ||
          attempt === STARTUP_OPEN_MAX_ATTEMPTS - 1
        ) {
          if (classified.kind === "SQLITE_LOCKED") {
            throw new SqliteLockedError(
              classified.message,
              { dbPath },
              lastError,
            );
          }
          if (classified.retryable) {
            throw new SqliteContentionError(
              `Failed to open SQLite database after ${attempt + 1} attempts: ${classified.message}`,
              { dbPath, attempts: attempt + 1 },
              lastError,
            );
          }
          throw lastError;
        }
        const delayMs = 10 + Math.min(20, attempt * 3);
        await sleepAsync(delayMs);
      }
    }

    throw new SqliteContentionError(
      `Failed to open SQLite database "${dbPath}" after startup retries.`,
      { dbPath },
      lastError ?? undefined,
    );
  }

  private static readPragmaStatus(db: DatabaseSync): PragmaStatus {
    const journalRow = db.prepare("PRAGMA journal_mode;").get();
    const syncRow = db.prepare("PRAGMA synchronous;").get();
    const fkRow = db.prepare("PRAGMA foreign_keys;").get();
    const timeoutRow = db.prepare("PRAGMA busy_timeout;").get();

    return {
      journalMode: readPragmaString(journalRow, "journal_mode"),
      synchronous: readPragmaNumber(syncRow, "synchronous"),
      foreignKeys: readPragmaNumber(fkRow, "foreign_keys"),
      busyTimeout: readPragmaNumber(timeoutRow, "timeout"),
    };
  }

  private requireDb(): DatabaseSync {
    if (this.closed || this.db === null) {
      throw new InvariantViolationError("SqliteTransactionManager is closed.");
    }
    return this.db;
  }

  public getPragmaStatus(): PragmaStatus {
    return SqliteTransactionManager.readPragmaStatus(this.requireDb());
  }

  public runReadOnly<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.requireDb();
    return fn(db);
  }

  /**
   * Executes fn synchronously inside BEGIN IMMEDIATE ... COMMIT.
   * Retries the full transaction on retryable SQLITE_BUSY up to maxAttempts and retryDeadlineMs,
   * clamping PRAGMA busy_timeout per attempt to the remaining deadline.
   */
  public async runInTransaction<T>(fn: (db: DatabaseSync) => T): Promise<T> {
    const db = this.requireDb();
    const opStarted = performance.now();
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      const elapsedBeforeAttempt = performance.now() - opStarted;
      const remainingBeforeAttempt =
        this.retryDeadlineMs - elapsedBeforeAttempt;

      if (attempt > 0 && remainingBeforeAttempt <= 0) {
        throw new SqliteContentionError(
          `SQLite transaction retry deadline (${this.retryDeadlineMs} ms) exhausted after ${attempt} attempt(s).`,
          { attempts: attempt, retryDeadlineMs: this.retryDeadlineMs },
          lastError ?? undefined,
        );
      }

      const attemptBusyTimeout = Math.max(
        0,
        Math.min(this.busyTimeoutMs, Math.floor(remainingBeforeAttempt)),
      );

      let inTx = false;
      let commitAttempted = false;

      try {
        db.exec(`PRAGMA busy_timeout = ${attemptBusyTimeout};`);
        db.exec("BEGIN IMMEDIATE;");
        inTx = true;

        const result = fn(db);

        commitAttempted = true;
        db.exec("COMMIT;");
        inTx = false;

        // Restore configured ceiling after a clamped retry succeeds.
        if (attemptBusyTimeout !== this.busyTimeoutMs) {
          db.exec(`PRAGMA busy_timeout = ${this.busyTimeoutMs};`);
        }
        return result;
      } catch (err: unknown) {
        const primaryError = toError(err);
        lastError = primaryError;

        const txStillActive = hasIsTransaction(db)
          ? true
          : inTx && !commitAttempted;
        if (txStillActive) {
          try {
            db.exec("ROLLBACK;");
          } catch (rollbackErr: unknown) {
            const rbError = toError(rollbackErr);
            throw new InvariantViolationError(
              `SQLite ROLLBACK failed after error "${primaryError.message}": ${rbError.message}`,
              {
                primaryError: primaryError.message,
                rollbackError: rbError.message,
              },
            );
          }
        } else if (commitAttempted) {
          throw new AmbiguousCommitError(
            `Ambiguous COMMIT failure (transaction no longer active): ${primaryError.message}`,
            { attempt },
            primaryError,
          );
        }

        const classified = classifyContentionError(err);
        if (!classified.retryable) {
          if (classified.kind === "SQLITE_LOCKED") {
            throw new SqliteLockedError(
              classified.message,
              { attempt },
              primaryError,
            );
          }
          throw primaryError;
        }

        const elapsedAfterFailure = performance.now() - opStarted;
        const remainingBeforeBackoff =
          this.retryDeadlineMs - elapsedAfterFailure;
        if (attempt + 1 >= this.maxAttempts || remainingBeforeBackoff <= 0) {
          throw new SqliteContentionError(
            `SQLite transaction failed with SQLITE_BUSY after ${attempt + 1} attempt(s): ${classified.message}`,
            {
              attempts: attempt + 1,
              retryDeadlineMs: this.retryDeadlineMs,
              elapsedMs: Math.round(elapsedAfterFailure),
            },
            primaryError,
          );
        }

        const baseBackoff = Math.min(250, 8 * 2 ** attempt);
        const jitter = deterministicJitterMs(this.dbPath, attempt);
        const waitMs = Math.min(remainingBeforeBackoff, baseBackoff + jitter);
        if (waitMs <= 0) {
          throw new SqliteContentionError(
            `SQLite transaction retry deadline exhausted before backoff on attempt ${attempt + 1}.`,
            { attempts: attempt + 1, retryDeadlineMs: this.retryDeadlineMs },
            primaryError,
          );
        }

        await sleepAsync(waitMs);
      }
    }

    throw new SqliteContentionError(
      `SQLite transaction exhausted maxAttempts (${this.maxAttempts}).`,
      { maxAttempts: this.maxAttempts, retryDeadlineMs: this.retryDeadlineMs },
      lastError ?? undefined,
    );
  }

  public checkIntegrity(): IntegrityCheckResult {
    const db = this.requireDb();
    const quickRows = db.prepare("PRAGMA quick_check;").all();
    const quickMessages: string[] = [];
    for (const row of quickRows) {
      if (isRecord(row) && typeof row["quick_check"] === "string") {
        quickMessages.push(row["quick_check"]);
      }
    }

    const fkRows = db.prepare("PRAGMA foreign_key_check;").all();
    const violations: ForeignKeyViolation[] = [];
    for (const row of fkRows) {
      if (
        isRecord(row) &&
        typeof row["table"] === "string" &&
        typeof row["rowid"] === "number" &&
        typeof row["parent"] === "string" &&
        typeof row["fkid"] === "number"
      ) {
        violations.push({
          table: row["table"],
          rowid: row["rowid"],
          parent: row["parent"],
          fkid: row["fkid"],
        });
      }
    }

    return {
      quickCheckOk: quickMessages.length === 1 && quickMessages[0] === "ok",
      quickCheckMessages: quickMessages,
      foreignKeyViolations: violations,
    };
  }

  /**
   * Non-destructively copies the intact SQLite triplet (db, -wal, -shm if present)
   * into rotated .bak files before schema upgrades. Never mutates source DB in-place.
   */
  public backupDatabase(backupDir?: string): string | null {
    if (this.dbPath === ":memory:" || !existsSync(this.dbPath)) {
      return null;
    }

    const targetDir = backupDir ?? join(dirname(this.dbPath), "backups");
    mkdirSync(targetDir, { recursive: true });

    const baseName = basename(this.dbPath);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupMainPath = join(targetDir, `${baseName}.${stamp}.bak`);

    copyFileSync(this.dbPath, backupMainPath);
    for (const suffix of ["-wal", "-shm"] as const) {
      const sidecarSrc = `${this.dbPath}${suffix}`;
      if (existsSync(sidecarSrc)) {
        copyFileSync(sidecarSrc, `${backupMainPath}${suffix}`);
      }
    }

    this.pruneOldBackups(targetDir, baseName);
    return backupMainPath;
  }

  private pruneOldBackups(targetDir: string, baseName: string): void {
    const prefix = `${baseName}.`;
    const entries = readdirSync(targetDir)
      .filter((name) => name.startsWith(prefix) && name.endsWith(".bak"))
      .sort();

    while (entries.length > this.maxBackups) {
      const oldest = entries.shift();
      if (!oldest) {
        break;
      }
      const oldestMain = join(targetDir, oldest);
      for (const candidate of [
        oldestMain,
        `${oldestMain}-wal`,
        `${oldestMain}-shm`,
      ]) {
        if (existsSync(candidate)) {
          unlinkSync(candidate);
        }
      }
    }
  }

  public close(): void {
    if (this.closed || this.db === null) {
      return;
    }
    try {
      if (hasIsTransaction(this.db)) {
        this.db.exec("ROLLBACK;");
      }
    } finally {
      this.db.close();
      this.db = null;
      this.closed = true;
    }
  }
}
