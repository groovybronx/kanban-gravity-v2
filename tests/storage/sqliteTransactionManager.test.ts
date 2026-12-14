import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyContentionError,
  SqliteContentionError,
  SqliteLockedError,
  SqliteTransactionManager,
} from "../../src/server/index.js";

describe("SqliteTransactionManager (ADR-02 / TU-2 contract)", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it("opens a file-backed DB with verified WAL, NORMAL, foreign_keys=ON, and busy_timeout=5000", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-tx-pragma-"));
    const dbPath = join(dir, "test.db");
    const tx = await SqliteTransactionManager.open({ dbPath });
    cleanups.push(() => {
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const status = tx.getPragmaStatus();
    expect(status.journalMode.toLowerCase()).toBe("wal");
    expect(status.synchronous).toBe(1);
    expect(status.foreignKeys).toBe(1);
    expect(status.busyTimeout).toBe(5000);

    const integrity = tx.checkIntegrity();
    expect(integrity.quickCheckOk).toBe(true);
    expect(integrity.foreignKeyViolations).toEqual([]);
  });

  it("retries full BEGIN IMMEDIATE transaction on SQLITE_BUSY and clamps busy_timeout to remaining deadline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-tx-busy-"));
    const dbPath = join(dir, "busy.db");

    const tx = await SqliteTransactionManager.open({
      dbPath,
      busyTimeoutMs: 120,
      retryDeadlineMs: 2500,
      maxAttempts: 8,
    });
    const holder = new DatabaseSync(dbPath);
    cleanups.push(() => {
      try {
        holder.exec("ROLLBACK;");
      } catch {
        // Ignore if already committed/rolled back.
      }
      holder.close();
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await tx.runInTransaction((db) => {
      db.exec(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
      );
    });

    // Acquire an exclusive write lock on a second connection and release it after 200 ms.
    holder.exec("BEGIN IMMEDIATE;");
    holder.exec("INSERT INTO items (label) VALUES ('from-holder');");

    const releaseTimer = setTimeout(() => {
      holder.exec("COMMIT;");
    }, 200);

    let attemptsObserved = 0;
    try {
      await tx.runInTransaction((db) => {
        attemptsObserved += 1;
        db.prepare("INSERT INTO items (label) VALUES (?);").run("from-tx");
      });
    } finally {
      clearTimeout(releaseTimer);
    }

    expect(attemptsObserved).toBe(1);
    const rows = tx.runReadOnly((db) =>
      db.prepare("SELECT label FROM items ORDER BY id ASC;").all(),
    );
    expect(rows).toHaveLength(2);
  });

  it("fails with SqliteContentionError once retryDeadlineMs is exhausted under continuous write lock", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-tx-exhaust-"));
    const dbPath = join(dir, "exhaust.db");

    const tx = await SqliteTransactionManager.open({
      dbPath,
      busyTimeoutMs: 80,
      retryDeadlineMs: 220,
      maxAttempts: 5,
    });
    const holder = new DatabaseSync(dbPath);
    cleanups.push(() => {
      try {
        holder.exec("ROLLBACK;");
      } catch {
        // Ignore if not in tx.
      }
      holder.close();
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await tx.runInTransaction((db) => {
      db.exec("CREATE TABLE kv (k TEXT PRIMARY KEY);");
    });

    holder.exec("BEGIN IMMEDIATE;");
    holder.exec("INSERT INTO kv (k) VALUES ('locked');");

    const started = performance.now();
    await expect(
      tx.runInTransaction((db) => {
        db.exec("INSERT INTO kv (k) VALUES ('blocked');");
      }),
    ).rejects.toBeInstanceOf(SqliteContentionError);
    const elapsed = performance.now() - started;

    // Verifies busy_timeout clamping keeps total elapsed time bounded near retryDeadlineMs.
    expect(elapsed).toBeLessThan(1000);
  });

  it("classifies SQLITE_LOCKED (primary code 6) as distinct non-retryable and propagates SqliteLockedError", async () => {
    expect(
      classifyContentionError({ errcode: 5, message: "database is busy" }),
    ).toMatchObject({
      kind: "SQLITE_BUSY",
      retryable: true,
      primaryCode: 5,
    });
    expect(
      classifyContentionError({
        errcode: 6,
        message: "database table is locked",
      }),
    ).toMatchObject({
      kind: "SQLITE_LOCKED",
      retryable: false,
      primaryCode: 6,
    });
    expect(
      classifyContentionError({ errcode: 262, message: "extended locked" }),
    ).toMatchObject({
      kind: "SQLITE_LOCKED",
      retryable: false,
      primaryCode: 6,
    });

    const tx = await SqliteTransactionManager.open({ dbPath: ":memory:" });
    cleanups.push(() => tx.close());

    let attempts = 0;
    await expect(
      tx.runInTransaction(() => {
        attempts += 1;
        const fakeLocked = Object.assign(
          new Error("database table is locked"),
          {
            errcode: 6,
          },
        );
        throw fakeLocked;
      }),
    ).rejects.toBeInstanceOf(SqliteLockedError);

    expect(attempts).toBe(1);
  });

  it("rolls back cleanly when callback throws mid-transaction", async () => {
    const tx = await SqliteTransactionManager.open({ dbPath: ":memory:" });
    cleanups.push(() => tx.close());

    await tx.runInTransaction((db) => {
      db.exec("CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT NOT NULL);");
    });

    await expect(
      tx.runInTransaction((db) => {
        db.exec("INSERT INTO logs (msg) VALUES ('should-rollback');");
        throw new Error("boom-mid-tx");
      }),
    ).rejects.toThrow("boom-mid-tx");

    const countRow = tx.runReadOnly(
      (db) =>
        db.prepare("SELECT COUNT(*) AS cnt FROM logs;").get() as {
          cnt: number;
        },
    );
    expect(countRow.cnt).toBe(0);
    expect(tx.checkIntegrity().quickCheckOk).toBe(true);
  });

  it("rejects async callbacks and restores busy_timeout after failed transactions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg-tx-restore-"));
    const dbPath = join(dir, "restore.db");
    const tx = await SqliteTransactionManager.open({
      dbPath,
      busyTimeoutMs: 5000,
      retryDeadlineMs: 100,
    });
    cleanups.push(() => {
      tx.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await expect(
      tx.runInTransaction((() =>
        Promise.resolve(42)) as unknown as () => never),
    ).rejects.toThrow(/synchronous/i);

    // Even after a failed transaction with clamped deadline, busy_timeout is restored to 5000 ms.
    expect(tx.getPragmaStatus().busyTimeout).toBe(5000);
  });
});
