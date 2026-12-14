#!/usr/bin/env node
/**
 * TU-2 disposable SQLite experiment harness (Phases B, B5 & C hardened; Phase D model-only).
 * Requires Node.js >= 22.13 with node:sqlite available.
 * This is an experiment, not V2 application code.
 */
import { DatabaseSync } from "node:sqlite";
import {
  appendFile,
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { lstatSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { arch, platform, release, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { fork } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const script = fileURLToPath(import.meta.url);
const scriptDir = dirname(script);
const sleepSync = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const now = () => performance.now();

const MIN_BUSY_TIMEOUT_MS = 5000;
const MIN_REPETITIONS = 3;
const B5_HOLD_MARGIN_MS = 800;
const FORBIDDEN_PATH_FLAGS = new Set([
  "--db",
  "--root",
  "--dir",
  "--path",
  "--file",
  "--workspace",
  "--v1",
  "--v2",
  "--report-out",
]);
const ALLOWED_PARENT_FLAGS = new Set(["--busy-timeout", "--repetitions"]);

const activeWorkers = new Set();
let logFilePath = null;

function parseArgs(argv) {
  const map = new Map();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected positional argument: ${token}`);
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      map.set(token, next);
      i++;
    } else {
      map.set(token, "true");
    }
  }
  return map;
}

const args = parseArgs(process.argv.slice(2));
const arg = (k, fallback) => args.get("--" + k) ?? fallback;

function validateParentArgs(parsedArgs) {
  for (const key of parsedArgs.keys()) {
    if (FORBIDDEN_PATH_FLAGS.has(key)) {
      throw new Error(
        `Refusing forbidden path flag in parent mode: ${key}. Harness uses disposable temp DBs only.`,
      );
    }
    if (!ALLOWED_PARENT_FLAGS.has(key)) {
      throw new Error(`Unknown CLI flag: ${key}`);
    }
  }
  const busyTimeoutMs = Number(
    arg("busy-timeout", String(MIN_BUSY_TIMEOUT_MS)),
  );
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < MIN_BUSY_TIMEOUT_MS) {
    throw new Error(
      `--busy-timeout must be an integer >= ${MIN_BUSY_TIMEOUT_MS} ms (got ${busyTimeoutMs})`,
    );
  }
  const repetitions = Number(arg("repetitions", String(MIN_REPETITIONS)));
  if (!Number.isInteger(repetitions) || repetitions < MIN_REPETITIONS) {
    throw new Error(
      `--repetitions must be an integer >= ${MIN_REPETITIONS} (got ${repetitions})`,
    );
  }
  return { busyTimeoutMs, repetitions };
}

function assertPathInsideRoot(candidatePath, resolvedRoot, label) {
  const rel = relative(resolvedRoot, candidatePath);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(
      `Unsafe ${label} outside harness root: ${candidatePath} (root: ${resolvedRoot})`,
    );
  }
}

function assertNoSymlinkFileOrSidecar(filePath, resolvedRoot, mustNotExist) {
  let st;
  try {
    st = lstatSync(filePath);
  } catch (err) {
    if (err?.code === "ENOENT") return;
    throw new Error(
      `Failed to lstat disposable target ${filePath}: ${err.message}`,
    );
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink database/sidecar target: ${filePath}`);
  }
  if (!st.isFile()) {
    throw new Error(`Refusing non-regular file target: ${filePath}`);
  }
  if (mustNotExist) {
    throw new Error(
      `Expected fresh disposable file, but target already exists: ${filePath}`,
    );
  }
  const resolvedTarget = realpathSync(filePath);
  assertPathInsideRoot(resolvedTarget, resolvedRoot, "database file");
}

function assertSafeDisposableDbPath(
  dbPath,
  harnessRoot,
  { mustNotExist = false } = {},
) {
  if (!dbPath || !harnessRoot) {
    throw new Error("Missing disposable dbPath or harnessRoot.");
  }

  const resolvedTmp = realpathSync(tmpdir());

  let rootLstat;
  try {
    rootLstat = lstatSync(harnessRoot);
  } catch (err) {
    throw new Error(
      `Cannot inspect harness root ${harnessRoot}: ${err.message}`,
    );
  }
  if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
    throw new Error(
      `Unsafe harness root (must be a real directory, not a symlink): ${harnessRoot}`,
    );
  }

  const resolvedRoot = realpathSync(harnessRoot);
  if (
    dirname(resolvedRoot) !== resolvedTmp ||
    !basename(resolvedRoot).startsWith("kg-tu2-")
  ) {
    throw new Error(
      `Unsafe harness root outside OS temp dir: ${resolvedRoot} (expected ${resolvedTmp}${sep}kg-tu2-*)`,
    );
  }

  const parentDir = dirname(dbPath);
  let parentLstat;
  try {
    parentLstat = lstatSync(parentDir);
  } catch (err) {
    throw new Error(
      `Cannot inspect database parent directory ${parentDir}: ${err.message}`,
    );
  }
  if (parentLstat.isSymbolicLink() || !parentLstat.isDirectory()) {
    throw new Error(
      `Unsafe database parent directory (must be a real directory, not a symlink): ${parentDir}`,
    );
  }

  const resolvedParent = realpathSync(parentDir);
  assertPathInsideRoot(resolvedParent, resolvedRoot, "database directory");

  // Verify no intermediate directory between resolvedRoot and resolvedParent is a symlink.
  const relParent = relative(resolvedRoot, resolvedParent);
  if (relParent !== "") {
    let cursor = resolvedRoot;
    for (const seg of relParent.split(sep)) {
      cursor = join(cursor, seg);
      const segStat = lstatSync(cursor);
      if (segStat.isSymbolicLink() || !segStat.isDirectory()) {
        throw new Error(`Unsafe symlink segment in database path: ${cursor}`);
      }
    }
  }

  const fileName = basename(dbPath);
  if (
    !fileName.endsWith(".sqlite") ||
    fileName.includes("..") ||
    fileName.includes("/") ||
    fileName.includes("\\")
  ) {
    throw new Error(`Invalid disposable database filename: ${fileName}`);
  }

  const safePath = join(resolvedParent, fileName);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    assertNoSymlinkFileOrSidecar(
      safePath + suffix,
      resolvedRoot,
      mustNotExist && suffix === "",
    );
  }

  return safePath;
}

function sanitizeDbRef(safePath, harnessRoot) {
  return `<disposable-root>/${relative(harnessRoot, safePath).split(sep).join("/")}`;
}

async function logLine(line) {
  console.log(line);
  if (logFilePath) {
    await appendFile(logFilePath, line + "\n", "utf8");
  }
}

async function logEvent(event, payload = {}) {
  const record = { ts: new Date().toISOString(), event, ...payload };
  await logLine(JSON.stringify(record));
}

function assert(condition, message) {
  if (!condition) throw new Error("ASSERTION FAILED: " + message);
}

function inspectPragmas(db) {
  const sqliteVersion = db.prepare("SELECT sqlite_version() AS v").get().v;
  const journalMode = db.prepare("PRAGMA journal_mode").get().journal_mode;
  const busyTimeoutMs = db.prepare("PRAGMA busy_timeout").get().timeout;
  const synchronous = db.prepare("PRAGMA synchronous").get().synchronous;
  const foreignKeys = db.prepare("PRAGMA foreign_keys").get().foreign_keys;
  return {
    sqliteVersion,
    journalMode,
    busyTimeoutMs,
    synchronous,
    foreignKeys,
  };
}

function openDb(
  dbPath,
  harnessRoot,
  busyTimeoutMs,
  { enableWal = false, mustNotExist = false } = {},
) {
  const safePath = assertSafeDisposableDbPath(dbPath, harnessRoot, {
    mustNotExist,
  });
  const db = new DatabaseSync(safePath);
  try {
    // Set busy_timeout before any disk-touching PRAGMA or query.
    db.exec(`PRAGMA busy_timeout=${Math.trunc(busyTimeoutMs)};`);
    if (enableWal) db.exec("PRAGMA journal_mode=WAL;");
    db.exec("PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;");
    const pragmas = inspectPragmas(db);
    return { db, pragmas, safePath };
  } catch (err) {
    try {
      db.close();
    } catch {
      // Preserve the original SQLite open/pragma error.
    }
    throw err;
  }
}

async function openDbWithStartupRetry(
  dbPath,
  harnessRoot,
  busyTimeoutMs,
  maxOpenAttempts = 15,
) {
  let startupOpenRetries = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const opened = openDb(dbPath, harnessRoot, busyTimeoutMs);
      return { ...opened, startupOpenRetries };
    } catch (err) {
      const classified = classifyContentionError(err);
      if (!classified.retryable || attempt >= maxOpenAttempts) throw err;
      startupOpenRetries++;
      await delay(10 + Math.min(20, attempt * 3));
    }
  }
}

function initDb(dbPath, harnessRoot, busyTimeoutMs) {
  const { db, pragmas, safePath } = openDb(dbPath, harnessRoot, busyTimeoutMs, {
    enableWal: true,
    mustNotExist: true,
  });
  assert(
    pragmas.journalMode === "wal",
    `Expected journal_mode=wal, got ${pragmas.journalMode}`,
  );
  assert(
    pragmas.busyTimeoutMs === busyTimeoutMs,
    `Expected busy_timeout=${busyTimeoutMs}, got ${pragmas.busyTimeoutMs}`,
  );
  assert(
    pragmas.foreignKeys === 1,
    `Expected foreign_keys=1, got ${pragmas.foreignKeys}`,
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS operations (
      op_id TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      committed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS operation_parts (
      op_id TEXT NOT NULL REFERENCES operations(op_id),
      part_no INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (op_id, part_no)
    );
  `);
  db.close();
  return { pragmas, safePath };
}

function classifyContentionError(err) {
  // Check SQLite primary and extended result codes first (5 = SQLITE_BUSY, 6 = SQLITE_LOCKED).
  // Never classify constraint, syntax, or I/O errors as contention.
  if (typeof err?.errcode === "number") {
    const primaryCode = err.errcode & 0xff;
    if (primaryCode === 5) {
      return {
        retryable: true,
        kind: "SQLITE_BUSY",
        errcode: err.errcode,
        primaryCode,
        code: err?.code ?? null,
      };
    }
    if (primaryCode === 6) {
      return {
        retryable: false,
        kind: "SQLITE_LOCKED",
        errcode: err.errcode,
        primaryCode,
        code: err?.code ?? null,
      };
    }
    return {
      retryable: false,
      kind: "NON_BUSY_SQLITE_ERROR",
      errcode: err.errcode,
      primaryCode,
      code: err?.code ?? null,
    };
  }
  const code = String(err?.code ?? "");
  if (code === "SQLITE_BUSY") {
    return {
      retryable: true,
      kind: "SQLITE_BUSY",
      errcode: null,
      primaryCode: 5,
      code,
    };
  }
  if (code === "SQLITE_LOCKED") {
    return {
      retryable: false,
      kind: "SQLITE_LOCKED",
      errcode: null,
      primaryCode: 6,
      code,
    };
  }
  const text = `${err?.errstr ?? ""} ${err?.message ?? ""}`;
  if (/SQLITE_LOCKED|database table is locked/i.test(text)) {
    return {
      retryable: false,
      kind: "SQLITE_LOCKED",
      errcode: null,
      primaryCode: 6,
      code: code || null,
    };
  }
  if (/SQLITE_BUSY|database is busy/i.test(text)) {
    return {
      retryable: true,
      kind: "SQLITE_BUSY",
      errcode: null,
      primaryCode: 5,
      code: code || null,
    };
  }
  return {
    retryable: false,
    kind: "NON_SQLITE_ERROR",
    errcode: null,
    primaryCode: null,
    code: code || null,
  };
}

async function inspectWalShm(dbPath) {
  const probe = async (suffix) => {
    try {
      const info = await stat(dbPath + suffix);
      return { exists: true, bytes: info.size };
    } catch (err) {
      if (err?.code === "ENOENT") return { exists: false, bytes: 0 };
      throw err;
    }
  };
  const wal = await probe("-wal");
  const shm = await probe("-shm");
  return {
    walExists: wal.exists,
    walBytes: wal.bytes,
    shmExists: shm.exists,
    shmBytes: shm.bytes,
  };
}

function send(message) {
  if (typeof process.send === "function") process.send(message);
}

function insertOperationWithParts(
  insertOp,
  insertPart,
  opId,
  workerId,
  seq,
  labelPrefix,
) {
  insertOp.run(opId, workerId, seq);
  for (let part = 0; part < 3; part++) {
    insertPart.run(opId, part, `${labelPrefix}-part-${part}`);
  }
}

async function workerMain() {
  const mode = arg("mode", "write");
  const rootDir = arg("root");
  const dbPath = arg("db");
  const workerId = arg("worker-id", "worker");
  const busyTimeoutMs = Number(
    arg("busy-timeout", String(MIN_BUSY_TIMEOUT_MS)),
  );

  if (!rootDir || !dbPath) throw new Error("Worker requires --root and --db");
  const safeDbPath = assertSafeDisposableDbPath(dbPath, rootDir);
  const { db, pragmas, startupOpenRetries } = await openDbWithStartupRetry(
    safeDbPath,
    rootDir,
    busyTimeoutMs,
  );
  assert(
    pragmas.journalMode === "wal",
    `Worker observed journal_mode=${pragmas.journalMode}, expected wal`,
  );
  assert(
    pragmas.busyTimeoutMs === busyTimeoutMs,
    `Worker observed busy_timeout=${pragmas.busyTimeoutMs}, expected ${busyTimeoutMs}`,
  );
  assert(
    pragmas.foreignKeys === 1,
    `Worker observed foreign_keys=${pragmas.foreignKeys}, expected 1`,
  );

  const insertOp = db.prepare(
    "INSERT INTO operations(op_id, worker_id, seq) VALUES (?, ?, ?)",
  );
  const insertPart = db.prepare(
    "INSERT INTO operation_parts(op_id, part_no, payload) VALUES (?, ?, ?)",
  );
  const readOperation = db.prepare(
    "SELECT op_id, worker_id, seq FROM operations WHERE op_id = ?",
  );
  const readParts = db.prepare(
    "SELECT part_no, payload FROM operation_parts WHERE op_id = ? ORDER BY part_no",
  );

  const waitForeverForSigkill = () => {
    setInterval(() => {}, 60000);
    return new Promise(() => {});
  };

  if (mode === "write" || mode === "c4-waiter" || mode === "b5-contender") {
    const count = Number(arg("count", mode === "write" ? "100" : "1"));
    const holdMs = Number(arg("hold-ms", "1"));
    const maxAttempts = Number(arg("max-attempts", "8"));
    const retryDeadlineMs = Number(arg("retry-deadline-ms", "10000"));

    let attempted = 0;
    let committedAcknowledged = 0;
    let rolledBack = 0;
    let retryExhausted = 0;
    let commitAmbiguous = 0;
    let retries = 0;
    let busyErrors = 0;
    let lockedErrors = 0;
    let totalWaitMs = 0;
    let nonBusyErrors = 0;
    const observedErrorCodes = [];
    const latenciesMs = [];
    const acknowledgedOperationIds = [];
    let probeError = null;
    let busyObservedAtMs = null;

    if (mode === "c4-waiter") {
      // Deterministic contention proof: probe with busy_timeout=0 while holder holds the lock.
      db.exec("PRAGMA busy_timeout=0;");
      let caught = null;
      try {
        db.exec("BEGIN IMMEDIATE");
        db.exec("ROLLBACK");
      } catch (err) {
        caught = err;
      }
      if (!caught) {
        throw new Error(
          "C4 deterministic probe failed: waiter acquired write lock while holder should still hold it.",
        );
      }
      const classified = classifyContentionError(caught);
      if (!classified.retryable) {
        throw new Error(
          `C4 deterministic probe expected SQLITE_BUSY/LOCKED, got ${classified.kind}: ${caught.message}`,
        );
      }
      probeError = classified;
      db.exec(`PRAGMA busy_timeout=${Math.trunc(busyTimeoutMs)};`);
      const restoredTimeout = db.prepare("PRAGMA busy_timeout").get().timeout;
      assert(
        restoredTimeout === busyTimeoutMs,
        `C4 failed to restore busy_timeout=${busyTimeoutMs}, got ${restoredTimeout}`,
      );
      busyObservedAtMs = Date.now();
      send({
        type: "busy-observed",
        workerId,
        pid: process.pid,
        observedAtMs: busyObservedAtMs,
        probeError: classified,
        restoredBusyTimeoutMs: restoredTimeout,
      });
    } else if (mode === "b5-contender") {
      send({ type: "entering-write", workerId, pid: process.pid });
    }

    let lastCommittedAtMs = null;

    for (let seq = 0; seq < count; seq++) {
      const opId = `${workerId}:${seq}`;
      const opStarted = now();
      attempted++;
      let attempt = 0;
      let inTx = false;
      let commitAttempted = false;

      for (;;) {
        const elapsedBeforeAttempt = now() - opStarted;
        const remainingBeforeAttempt = retryDeadlineMs - elapsedBeforeAttempt;
        if (attempt > 0 && remainingBeforeAttempt <= 0) {
          rolledBack++;
          retryExhausted++;
          break;
        }
        const attemptBusyTimeout =
          maxAttempts === 0
            ? busyTimeoutMs
            : Math.max(
                0,
                Math.min(busyTimeoutMs, Math.floor(remainingBeforeAttempt)),
              );
        db.exec(`PRAGMA busy_timeout=${attemptBusyTimeout};`);
        try {
          db.exec("BEGIN IMMEDIATE");
          inTx = true;
          commitAttempted = false;
          insertOperationWithParts(
            insertOp,
            insertPart,
            opId,
            workerId,
            seq,
            mode,
          );
          const insertedOperation = readOperation.get(opId);
          const insertedParts = readParts.all(opId);
          assert(
            insertedOperation?.worker_id === workerId &&
              insertedOperation?.seq === seq &&
              insertedParts.length === 3 &&
              insertedParts.every(
                (part, index) =>
                  part.part_no === index &&
                  part.payload === `${mode}-part-${index}`,
              ),
            `Transaction-local operation validation failed for ${opId}`,
          );
          if (holdMs > 0) sleepSync(holdMs);
          commitAttempted = true;
          db.exec("COMMIT");
          inTx = false;
          committedAcknowledged++;
          acknowledgedOperationIds.push(opId);
          lastCommittedAtMs = Date.now();
          break;
        } catch (err) {
          const txStillActive =
            typeof db.isTransaction === "boolean" ? db.isTransaction : inTx;
          if (txStillActive) {
            try {
              db.exec("ROLLBACK");
              inTx = false;
            } catch (rollbackErr) {
              throw new Error(
                `ROLLBACK failed after error (${err.message}): ${rollbackErr.message}`,
              );
            }
          } else {
            inTx = false;
            if (commitAttempted) {
              commitAmbiguous++;
              throw new Error(
                `Ambiguous COMMIT failure (transaction closed on error): ${err.message}`,
              );
            }
          }

          const classified = classifyContentionError(err);
          if (classified.kind === "SQLITE_BUSY") busyErrors++;
          else if (classified.kind === "SQLITE_LOCKED") lockedErrors++;
          if (observedErrorCodes.length < 20) {
            observedErrorCodes.push({
              kind: classified.kind,
              errcode: classified.errcode,
              primaryCode: classified.primaryCode,
              code: classified.code,
            });
          }
          if (!classified.retryable) {
            nonBusyErrors++;
            if (classified.kind === "SQLITE_LOCKED") {
              // Preserve this distinct non-retryable class without conflating it with retry exhaustion.
              rolledBack++;
              break;
            }
            throw new Error(
              `Non-retryable SQLite error (${classified.kind}, errcode=${classified.errcode}): ${err.message}`,
            );
          }

          const elapsedOpMs = now() - opStarted;
          if (attempt >= maxAttempts || elapsedOpMs >= retryDeadlineMs) {
            rolledBack++;
            retryExhausted++;
            break;
          }

          const deterministicJitter = (() => {
            let hash = 2166136261;
            const key = `${workerId}:${seq}:${attempt}`;
            for (let i = 0; i < key.length; i++) {
              hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
            }
            return (hash >>> 0) % 17;
          })();
          const remainingBeforeBackoff = retryDeadlineMs - (now() - opStarted);
          const wait = Math.min(
            remainingBeforeBackoff,
            Math.min(250, 8 * 2 ** attempt) + deterministicJitter,
          );
          if (wait <= 0) {
            rolledBack++;
            retryExhausted++;
            break;
          }
          retries++;
          attempt++;
          totalWaitMs += wait;
          await delay(wait);
        }
      }

      latenciesMs.push(now() - opStarted);
    }

    db.close();
    send({
      type: "worker-result",
      workerId,
      pid: process.pid,
      pragmas,
      startupOpenRetries,
      attempted,
      committedAcknowledged,
      rolledBack,
      retryExhausted,
      commitAmbiguous,
      nonBusyErrors,
      retries,
      busyErrors,
      lockedErrors,
      observedErrorCodes,
      totalWaitMs,
      latenciesMs,
      acknowledgedOperationIds,
      probeError,
      busyObservedAtMs,
      committedAtMs: lastCommittedAtMs,
    });
    return;
  }

  if (mode === "b5-timed-holder") {
    const holdDurationMs = Number(
      arg("hold-ms", String(busyTimeoutMs + B5_HOLD_MARGIN_MS)),
    );
    db.exec("BEGIN IMMEDIATE");
    insertOperationWithParts(
      insertOp,
      insertPart,
      workerId,
      workerId,
      0,
      "b5-holder",
    );
    send({
      type: "lock-held",
      workerId,
      pid: process.pid,
      pragmas,
      holdDurationMs,
    });
    // Wait until parent confirms contender is ready, then hold the lock longer than busy_timeout.
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error("b5-timed-holder timed out waiting for start-hold-timer"),
          ),
        15000,
      );
      process.on("message", function onMsg(m) {
        if (m?.type === "start-hold-timer") {
          clearTimeout(timer);
          process.off("message", onMsg);
          resolve();
        }
      });
    });
    await delay(holdDurationMs);
    db.exec("COMMIT");
    const committedAtMs = Date.now();
    db.close();
    send({
      type: "holder-committed",
      workerId,
      pid: process.pid,
      committedAtMs,
      holdDurationMs,
    });
    return;
  }

  if (mode === "crash-before-commit") {
    db.exec("BEGIN IMMEDIATE");
    insertOperationWithParts(
      insertOp,
      insertPart,
      workerId,
      workerId,
      0,
      "uncommitted",
    );
    send({ type: "ready-to-kill", workerId, pid: process.pid, pragmas });
    await waitForeverForSigkill();
  }

  if (mode === "crash-after-commit") {
    db.exec("BEGIN IMMEDIATE");
    insertOperationWithParts(
      insertOp,
      insertPart,
      workerId,
      workerId,
      0,
      "committed",
    );
    db.exec("COMMIT");
    send({ type: "committed-ack", workerId, pid: process.pid, pragmas });
    await waitForeverForSigkill();
  }

  if (mode === "uncertain-ack") {
    db.exec("BEGIN IMMEDIATE");
    insertOperationWithParts(
      insertOp,
      insertPart,
      `${workerId}:0`,
      workerId,
      0,
      "committed-before-sigkill",
    );
    db.exec("COMMIT");
    // Simulates commit success followed by immediate process death before caller acknowledgement.
    process.kill(process.pid, "SIGKILL");
  }

  if (mode === "c4-holder") {
    db.exec("BEGIN IMMEDIATE");
    insertOperationWithParts(
      insertOp,
      insertPart,
      workerId,
      workerId,
      0,
      "c4-uncommitted-holder",
    );
    send({
      type: "lock-held",
      workerId,
      pid: process.pid,
      pragmas,
      lockedAtMs: Date.now(),
    });
    await waitForeverForSigkill();
  }

  db.close();
  throw new Error("Unknown worker mode: " + mode);
}

function spawnWorker(
  harnessRoot,
  dbPath,
  workerId,
  mode,
  busyTimeoutMs,
  extra = {},
) {
  const safePath = assertSafeDisposableDbPath(dbPath, harnessRoot);
  const child = fork(
    script,
    [
      "--worker",
      "--root",
      harnessRoot,
      "--db",
      safePath,
      "--worker-id",
      workerId,
      "--mode",
      mode,
      "--busy-timeout",
      String(busyTimeoutMs),
      ...Object.entries(extra).flatMap(([k, v]) => ["--" + k, String(v)]),
    ],
    { stdio: ["ignore", "inherit", "inherit", "ipc"] },
  );
  activeWorkers.add(child);
  child.once("exit", () => activeWorkers.delete(child));
  return child;
}

async function waitForMessage(child, type, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new Error(
      `Worker already exited (code=${child.exitCode}, signal=${child.signalCode}) before sending ${type}`,
    );
  }
  return await new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("error", onError);
      child.off("exit", onExit);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onMessage = (m) => {
      if (m?.type === type && !settled) {
        settled = true;
        cleanup();
        resolve(m);
      }
    };
    const onError = (e) => fail(e);
    const onExit = (code, signal) =>
      fail(
        new Error(
          `Worker exited prematurely (code=${code}, signal=${signal}) while waiting for ${type}`,
        ),
      );
    const timer = setTimeout(
      () =>
        fail(new Error(`Timed out after ${timeoutMs} ms waiting for ${type}`)),
      timeoutMs,
    );

    child.on("message", onMessage);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}

async function waitExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return await new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
}

async function killAllActiveWorkers() {
  const remaining = [...activeWorkers];
  if (remaining.length === 0) return;
  await Promise.all(
    remaining.map(async (child) => {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
        await waitExit(child);
      } catch {
        // Best-effort cleanup during failure teardown.
      }
    }),
  );
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Number(sorted[idx].toFixed(3));
}

function verifyDatabaseIntegrityAndRelations(
  dbPath,
  harnessRoot,
  busyTimeoutMs,
  expectedPerWorkerCounts,
  expectedOperationIds = null,
) {
  const { db, pragmas } = openDb(dbPath, harnessRoot, busyTimeoutMs);
  try {
    const quickCheck = db.prepare("PRAGMA quick_check").all();
    const quickCheckOk =
      quickCheck.length === 1 && quickCheck[0].quick_check === "ok";
    const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
    const totalOps = db.prepare("SELECT COUNT(*) AS n FROM operations").get().n;
    const totalParts = db
      .prepare("SELECT COUNT(*) AS n FROM operation_parts")
      .get().n;
    const orphanParts = db
      .prepare(
        "SELECT COUNT(*) AS n FROM operation_parts p LEFT JOIN operations o ON o.op_id = p.op_id WHERE o.op_id IS NULL",
      )
      .get().n;
    const incompleteOps = db
      .prepare(
        "SELECT COUNT(*) AS n FROM operations o WHERE (SELECT COUNT(*) FROM operation_parts p WHERE p.op_id = o.op_id) != 3",
      )
      .get().n;
    const duplicateOpIds = db
      .prepare(
        "SELECT COUNT(*) AS n FROM (SELECT op_id, COUNT(*) c FROM operations GROUP BY op_id HAVING c > 1)",
      )
      .get().n;
    const duplicatePartKeys = db
      .prepare(
        "SELECT COUNT(*) AS n FROM (SELECT op_id, part_no, COUNT(*) c FROM operation_parts GROUP BY op_id, part_no HAVING c > 1)",
      )
      .get().n;

    const observedOperationIds = db
      .prepare("SELECT op_id FROM operations ORDER BY op_id")
      .all()
      .map((row) => row.op_id);
    const observedRows = db
      .prepare(
        "SELECT worker_id, COUNT(*) AS n FROM operations GROUP BY worker_id",
      )
      .all();
    const observedMap = new Map(observedRows.map((r) => [r.worker_id, r.n]));

    let expectedTotal = null;
    let workerMismatch = null;
    let activeWorkersExpected = null;
    if (expectedPerWorkerCounts !== null) {
      expectedTotal = 0;
      activeWorkersExpected = 0;
      for (const [workerId, expectedCount] of Object.entries(
        expectedPerWorkerCounts,
      )) {
        expectedTotal += expectedCount;
        if (expectedCount > 0) activeWorkersExpected++;
        const actualCount = observedMap.get(workerId) ?? 0;
        if (actualCount !== expectedCount) {
          workerMismatch = { workerId, expectedCount, actualCount };
          break;
        }
      }
    }

    const baseIntegrityOk =
      quickCheckOk &&
      fkViolations.length === 0 &&
      totalParts === totalOps * 3 &&
      orphanParts === 0 &&
      incompleteOps === 0 &&
      duplicateOpIds === 0 &&
      duplicatePartKeys === 0;

    const countsMatchExpected =
      expectedPerWorkerCounts === null
        ? true
        : totalOps === expectedTotal &&
          observedMap.size === activeWorkersExpected &&
          workerMismatch === null;
    const exactAcknowledgedIdsMatch =
      expectedOperationIds === null
        ? null
        : expectedOperationIds.length === observedOperationIds.length &&
          new Set(expectedOperationIds).size === expectedOperationIds.length &&
          expectedOperationIds.every((id) => observedOperationIds.includes(id));
    const hashIds = (ids) =>
      createHash("sha256")
        .update([...ids].sort().join("\\n"))
        .digest("hex");

    return {
      integrityPassed:
        baseIntegrityOk &&
        countsMatchExpected &&
        exactAcknowledgedIdsMatch !== false,
      baseIntegrityOk,
      pragmas,
      quickCheck: quickCheck.map((r) => r.quick_check),
      fkViolationCount: fkViolations.length,
      totalOps,
      expectedTotal,
      totalParts,
      expectedParts: expectedTotal === null ? totalOps * 3 : expectedTotal * 3,
      orphanParts,
      incompleteOps,
      duplicateOpIds,
      duplicatePartKeys,
      workerMismatch,
      exactAcknowledgedIdsMatch,
      acknowledgedOperationIdCount: expectedOperationIds?.length ?? null,
      acknowledgedOperationIdsSha256:
        expectedOperationIds === null ? null : hashIds(expectedOperationIds),
      observedOperationIdsSha256: hashIds(observedOperationIds),
      observedPerWorker: Object.fromEntries(observedMap),
    };
  } finally {
    db.close();
  }
}

function reconcileMissingWorkersAgainstLedger(
  dbPath,
  harnessRoot,
  busyTimeoutMs,
  missingWorkers,
  acknowledgedPerWorker,
) {
  // Never turn missing worker evidence into a pass; reconcile what is provably present/absent
  // vs truly unknown if DB reconciliation itself fails.
  try {
    const dbCheck = verifyDatabaseIntegrityAndRelations(
      dbPath,
      harnessRoot,
      busyTimeoutMs,
      null,
    );
    let reconciledCommittedUnacknowledged = 0;
    let reconciledAbsent = 0;
    let unresolvedOutcomeUnknown = 0;
    const perMissingWorker = [];

    for (const mw of missingWorkers) {
      const observedInLedger = dbCheck.observedPerWorker[mw.workerId] ?? 0;
      if (dbCheck.baseIntegrityOk) {
        const absent = Math.max(0, mw.assignedOps - observedInLedger);
        reconciledCommittedUnacknowledged += observedInLedger;
        reconciledAbsent += absent;
        perMissingWorker.push({
          workerId: mw.workerId,
          reason: mw.reason,
          assignedOps: mw.assignedOps,
          reconciledInLedger: observedInLedger,
          reconciledAbsent: absent,
          outcomeUnknown: 0,
        });
      } else {
        unresolvedOutcomeUnknown += mw.assignedOps;
        perMissingWorker.push({
          workerId: mw.workerId,
          reason: mw.reason,
          assignedOps: mw.assignedOps,
          reconciledInLedger: observedInLedger,
          reconciledAbsent: 0,
          outcomeUnknown: mw.assignedOps,
        });
      }
    }

    // Verify acknowledged workers still match ledger counts.
    let acknowledgedMismatch = null;
    for (const [wid, ackCount] of Object.entries(acknowledgedPerWorker)) {
      const observed = dbCheck.observedPerWorker[wid] ?? 0;
      if (observed !== ackCount) {
        acknowledgedMismatch = {
          workerId: wid,
          acknowledged: ackCount,
          observed,
        };
        unresolvedOutcomeUnknown += Math.abs(ackCount - observed);
        break;
      }
    }

    return {
      reconciliationSucceeded:
        dbCheck.baseIntegrityOk && acknowledgedMismatch === null,
      reconciliationError: null,
      dbCheck,
      acknowledgedMismatch,
      reconciledCommittedUnacknowledged,
      reconciledAbsent,
      outcomeUnknown: unresolvedOutcomeUnknown,
      perMissingWorker,
    };
  } catch (err) {
    const totalUnreconciled = missingWorkers.reduce(
      (s, mw) => s + mw.assignedOps,
      0,
    );
    return {
      reconciliationSucceeded: false,
      reconciliationError: err?.message ?? String(err),
      dbCheck: null,
      acknowledgedMismatch: null,
      reconciledCommittedUnacknowledged: 0,
      reconciledAbsent: 0,
      outcomeUnknown: totalUnreconciled,
      perMissingWorker: missingWorkers.map((mw) => ({
        workerId: mw.workerId,
        reason: mw.reason,
        assignedOps: mw.assignedOps,
        reconciledInLedger: null,
        reconciledAbsent: null,
        outcomeUnknown: mw.assignedOps,
      })),
    };
  }
}

async function runPhaseB(harnessRoot, busyTimeoutMs, repetitions) {
  await logEvent("phase_b_start", { busyTimeoutMs, repetitions });

  const workloads = [
    {
      id: "B1",
      processes: 2,
      count: 500,
      holdMs: 1,
      purpose: "Minimum contention and accounting baseline",
    },
    {
      id: "B2",
      processes: 2,
      count: 2000,
      holdMs: 1,
      purpose: "Sustained contention",
    },
    {
      id: "B3",
      processes: 4,
      count: 1000,
      holdMs: 1,
      purpose: "Higher writer contention",
    },
    {
      id: "B4",
      processes: 2,
      count: 500,
      holdMs: 8,
      purpose: "Longer transaction hold — busy timeout and retry behavior",
    },
  ];

  const policies = [
    { name: "no-retry", maxAttempts: 0, retryDeadlineMs: 0 },
    { name: "bounded-retry", maxAttempts: 8, retryDeadlineMs: 10000 },
  ];

  const runs = [];

  for (const workload of workloads) {
    for (const policy of policies) {
      for (let rep = 1; rep <= repetitions; rep++) {
        const runId = `${workload.id}-${policy.name}-r${rep}-${randomUUID().slice(0, 8)}`;
        const scenarioDir = join(harnessRoot, runId);
        await mkdir(scenarioDir, { recursive: true });
        const dbPath = join(scenarioDir, `${runId}.sqlite`);
        const { pragmas: initPragmas, safePath } = initDb(
          dbPath,
          harnessRoot,
          busyTimeoutMs,
        );

        const timeoutMs = Math.max(
          45000,
          workload.processes *
            workload.count *
            Math.max(workload.holdMs, 4) *
            5 +
            30000,
        );
        const started = now();
        const workerSpecs = Array.from(
          { length: workload.processes },
          (_, i) => {
            const workerId = `${runId}-w${i}`;
            const child = spawnWorker(
              harnessRoot,
              safePath,
              workerId,
              "write",
              busyTimeoutMs,
              {
                count: workload.count,
                "hold-ms": workload.holdMs,
                "max-attempts": policy.maxAttempts,
                "retry-deadline-ms": policy.retryDeadlineMs,
              },
            );
            return { workerId, child, assignedOps: workload.count };
          },
        );

        const settled = await Promise.allSettled(
          workerSpecs.map(async (spec) => {
            const msg = await waitForMessage(
              spec.child,
              "worker-result",
              timeoutMs,
            );
            const exit = await waitExit(spec.child);
            if (exit.code !== 0 || exit.signal !== null) {
              throw new Error(
                `Worker ${spec.workerId} exited abnormally after result (code=${exit.code}, signal=${exit.signal})`,
              );
            }
            return { spec, msg, exit };
          }),
        );

        const elapsedMs = Number((now() - started).toFixed(2));
        const messages = [];
        const missingWorkers = [];

        for (let i = 0; i < settled.length; i++) {
          const s = settled[i];
          const spec = workerSpecs[i];
          if (s.status === "fulfilled") {
            messages.push(s.value.msg);
          } else {
            missingWorkers.push({
              workerId: spec.workerId,
              assignedOps: spec.assignedOps,
              reason: s.reason?.message ?? String(s.reason),
            });
          }
        }

        if (missingWorkers.length > 0) {
          await killAllActiveWorkers();
        }

        const acknowledgedPerWorker = Object.fromEntries(
          messages.map((m) => [m.workerId, m.committedAcknowledged]),
        );
        const acknowledgedOperationIds = messages.flatMap(
          (m) => m.acknowledgedOperationIds ?? [],
        );

        let dbCheck;
        let reconciliation = null;
        let reconciledCommittedUnacknowledged = 0;
        let reconciledAbsent = 0;
        let outcomeUnknown = messages.reduce(
          (s, m) => s + (m.commitAmbiguous ?? 0),
          0,
        );

        if (missingWorkers.length === 0) {
          dbCheck = verifyDatabaseIntegrityAndRelations(
            safePath,
            harnessRoot,
            busyTimeoutMs,
            acknowledgedPerWorker,
            acknowledgedOperationIds,
          );
        } else {
          reconciliation = reconcileMissingWorkersAgainstLedger(
            safePath,
            harnessRoot,
            busyTimeoutMs,
            missingWorkers,
            acknowledgedPerWorker,
          );
          dbCheck = reconciliation.dbCheck;
          reconciledCommittedUnacknowledged =
            reconciliation.reconciledCommittedUnacknowledged;
          reconciledAbsent = reconciliation.reconciledAbsent;
          outcomeUnknown += reconciliation.outcomeUnknown;
        }

        const expectedTotalAssigned = workload.processes * workload.count;
        const attempted =
          messages.reduce((s, m) => s + m.attempted, 0) +
          missingWorkers.reduce((s, mw) => s + mw.assignedOps, 0);
        const committedAcknowledged = messages.reduce(
          (s, m) => s + m.committedAcknowledged,
          0,
        );
        const rolledBack = messages.reduce((s, m) => s + m.rolledBack, 0);
        const retryExhausted = messages.reduce(
          (s, m) => s + m.retryExhausted,
          0,
        );
        const nonBusyErrors = messages.reduce((s, m) => s + m.nonBusyErrors, 0);
        const retries = messages.reduce((s, m) => s + m.retries, 0);
        const busyErrors = messages.reduce((s, m) => s + m.busyErrors, 0);
        const lockedErrors = messages.reduce((s, m) => s + m.lockedErrors, 0);
        const totalWaitMs = messages.reduce((s, m) => s + m.totalWaitMs, 0);
        const startupOpenRetries = messages.reduce(
          (s, m) => s + (m.startupOpenRetries ?? 0),
          0,
        );

        const allLatencies = messages
          .flatMap((m) => m.latenciesMs)
          .sort((a, b) => a - b);

        const accountingReconciled =
          attempted === expectedTotalAssigned &&
          attempted ===
            committedAcknowledged +
              rolledBack +
              reconciledCommittedUnacknowledged +
              reconciledAbsent +
              outcomeUnknown;

        const workloadCompleted =
          missingWorkers.length === 0 &&
          retryExhausted === 0 &&
          rolledBack === 0 &&
          outcomeUnknown === 0 &&
          nonBusyErrors === 0;

        // Missing workers or unresolved outcomeUnknown NEVER pass.
        const runPassed =
          missingWorkers.length === 0 &&
          dbCheck !== null &&
          dbCheck.integrityPassed &&
          accountingReconciled &&
          nonBusyErrors === 0 &&
          outcomeUnknown === 0 &&
          workloadCompleted;

        const report = {
          runId,
          dbRef: sanitizeDbRef(safePath, harnessRoot),
          acknowledgedOperationIdCount: acknowledgedOperationIds.length,
          exactAcknowledgedIdsMatch: dbCheck?.exactAcknowledgedIdsMatch ?? null,
          workload: workload.id,
          policy: policy.name,
          repetition: rep,
          processes: workload.processes,
          operationsPerProcess: workload.count,
          holdMs: workload.holdMs,
          initPragmas,
          workerPragmas: messages.map((m) => ({
            workerId: m.workerId,
            pid: m.pid,
            ...m.pragmas,
          })),
          accounting: {
            attempted,
            committedAcknowledged,
            rolledBack,
            retryExhausted,
            reconciledCommittedUnacknowledged,
            reconciledAbsent,
            outcomeUnknown,
            nonBusyErrors,
            missingWorkerCount: missingWorkers.length,
            accountingReconciled,
          },
          reconciliation,
          contention: {
            startupOpenRetries,
            busyErrors,
            lockedErrors,
            retries,
            totalWaitMs,
          },
          latencyMs: {
            p50: percentile(allLatencies, 50),
            p95: percentile(allLatencies, 95),
            p99: percentile(allLatencies, 99),
            max: percentile(allLatencies, 100),
          },
          elapsedMs,
          throughputOpsPerSec: Number(
            (committedAcknowledged / (elapsedMs / 1000)).toFixed(2),
          ),
          integrity: dbCheck,
          workloadCompleted,
          passed: runPassed,
        };

        runs.push(report);
        await logEvent("phase_b_run", report);
      }
    }
  }

  const comparison = workloads.map((w) => {
    const summarizePolicy = (policyName) => {
      const subset = runs.filter(
        (r) => r.workload === w.id && r.policy === policyName,
      );
      return {
        runs: subset.length,
        passedRuns: subset.filter((r) => r.passed).length,
        completedAllOpsRuns: subset.filter((r) => r.workloadCompleted).length,
        totalAttempted: subset.reduce((s, r) => s + r.accounting.attempted, 0),
        totalCommitted: subset.reduce(
          (s, r) => s + r.accounting.committedAcknowledged,
          0,
        ),
        totalRolledBack: subset.reduce(
          (s, r) => s + r.accounting.rolledBack,
          0,
        ),
        totalRetryExhausted: subset.reduce(
          (s, r) => s + r.accounting.retryExhausted,
          0,
        ),
        totalOutcomeUnknown: subset.reduce(
          (s, r) => s + r.accounting.outcomeUnknown,
          0,
        ),
        totalBusyErrors: subset.reduce(
          (s, r) => s + r.contention.busyErrors,
          0,
        ),
        totalLockedErrors: subset.reduce(
          (s, r) => s + r.contention.lockedErrors,
          0,
        ),
        totalRetries: subset.reduce((s, r) => s + r.contention.retries, 0),
        avgThroughputOpsPerSec: Number(
          (
            subset.reduce((s, r) => s + r.throughputOpsPerSec, 0) /
            subset.length
          ).toFixed(2),
        ),
        worstP99Ms: Math.max(...subset.map((r) => r.latencyMs.p99)),
      };
    };
    return {
      workload: w.id,
      purpose: w.purpose,
      noRetry: summarizePolicy("no-retry"),
      boundedRetry: summarizePolicy("bounded-retry"),
    };
  });

  const totals = {
    runs: runs.length,
    totalAttempted: runs.reduce((s, r) => s + r.accounting.attempted, 0),
    totalCommitted: runs.reduce(
      (s, r) => s + r.accounting.committedAcknowledged,
      0,
    ),
    totalParts: runs.reduce((s, r) => s + (r.integrity?.totalParts ?? 0), 0),
    totalRolledBack: runs.reduce((s, r) => s + r.accounting.rolledBack, 0),
    totalRetryExhausted: runs.reduce(
      (s, r) => s + r.accounting.retryExhausted,
      0,
    ),
    totalOutcomeUnknown: runs.reduce(
      (s, r) => s + r.accounting.outcomeUnknown,
      0,
    ),
    totalBusyErrors: runs.reduce((s, r) => s + r.contention.busyErrors, 0),
    totalLockedErrors: runs.reduce((s, r) => s + r.contention.lockedErrors, 0),
    totalRetries: runs.reduce((s, r) => s + r.contention.retries, 0),
  };

  const phaseBPassed = runs.every((r) => r.passed);
  await logEvent("phase_b_summary", {
    passed: phaseBPassed,
    totals,
    comparison,
  });
  return { passed: phaseBPassed, totals, runs, comparison };
}

async function seedOperations(
  harnessRoot,
  dbPath,
  busyTimeoutMs,
  seedWorkerId,
  seedCount,
) {
  const seedChild = spawnWorker(
    harnessRoot,
    dbPath,
    seedWorkerId,
    "write",
    busyTimeoutMs,
    {
      count: seedCount,
      "hold-ms": 0,
      "max-attempts": 0,
      "retry-deadline-ms": 0,
    },
  );
  const seedRes = await waitForMessage(seedChild, "worker-result", 15000);
  const seedExit = await waitExit(seedChild);
  assert(
    seedExit.code === 0 && seedRes.committedAcknowledged === seedCount,
    `Seed failed for ${seedWorkerId}`,
  );
  return seedRes;
}

async function runPhaseB5SinglePolicy(
  harnessRoot,
  busyTimeoutMs,
  policyName,
  maxAttempts,
  retryDeadlineMs,
) {
  const holdDurationMs = busyTimeoutMs + B5_HOLD_MARGIN_MS;
  const runId = `B5-${policyName}-${randomUUID().slice(0, 8)}`;
  const scenarioDir = join(harnessRoot, runId);
  await mkdir(scenarioDir, { recursive: true });
  const dbPath = join(scenarioDir, `${runId}.sqlite`);
  const { pragmas: initPragmas, safePath } = initDb(
    dbPath,
    harnessRoot,
    busyTimeoutMs,
  );

  const seedWorkerId = `${runId}-seed`;
  const seedCount = 2;
  await seedOperations(
    harnessRoot,
    safePath,
    busyTimeoutMs,
    seedWorkerId,
    seedCount,
  );

  const holderId = `${runId}-holder`;
  const contenderId = `${runId}-contender`;
  const started = now();

  const holder = spawnWorker(
    harnessRoot,
    safePath,
    holderId,
    "b5-timed-holder",
    busyTimeoutMs,
    { "hold-ms": holdDurationMs },
  );
  const held = await waitForMessage(holder, "lock-held", 15000);

  const contender = spawnWorker(
    harnessRoot,
    safePath,
    contenderId,
    "b5-contender",
    busyTimeoutMs,
    {
      count: 1,
      "hold-ms": 0,
      "max-attempts": maxAttempts,
      "retry-deadline-ms": retryDeadlineMs,
    },
  );
  await waitForMessage(contender, "entering-write", 15000);
  holder.send({ type: "start-hold-timer" });

  const [contenderRes, holderCommitted] = await Promise.all([
    waitForMessage(contender, "worker-result", holdDurationMs + 25000),
    waitForMessage(holder, "holder-committed", holdDurationMs + 25000),
  ]);
  const [contenderExit, holderExit] = await Promise.all([
    waitExit(contender),
    waitExit(holder),
  ]);
  const elapsedMs = Number((now() - started).toFixed(2));

  assert(
    holderExit.code === 0 && contenderExit.code === 0,
    `B5-${policyName} workers must exit cleanly`,
  );

  const expectedContenderCommitted = policyName === "no-retry" ? 0 : 1;
  const expectedPerWorker = {
    [seedWorkerId]: seedCount,
    [holderId]: 1,
    [contenderId]: expectedContenderCommitted,
  };
  const dbCheck = verifyDatabaseIntegrityAndRelations(
    safePath,
    harnessRoot,
    busyTimeoutMs,
    expectedPerWorker,
  );

  const recognizedBusyObserved = contenderRes.observedErrorCodes.some(
    (e) => e.primaryCode === 5,
  );

  const policyExpectationMet =
    policyName === "no-retry"
      ? contenderRes.busyErrors >= 1 &&
        contenderRes.lockedErrors === 0 &&
        contenderRes.nonBusyErrors === 0 &&
        recognizedBusyObserved &&
        contenderRes.retries === 0 &&
        contenderRes.retryExhausted === 1 &&
        contenderRes.rolledBack === 1 &&
        contenderRes.committedAcknowledged === 0
      : contenderRes.busyErrors >= 1 &&
        contenderRes.lockedErrors === 0 &&
        contenderRes.nonBusyErrors === 0 &&
        recognizedBusyObserved &&
        contenderRes.retries >= 1 &&
        contenderRes.retryExhausted === 0 &&
        contenderRes.rolledBack === 0 &&
        contenderRes.committedAcknowledged === 1;

  const passed = dbCheck.integrityPassed && policyExpectationMet;

  const report = {
    runId,
    dbRef: sanitizeDbRef(safePath, harnessRoot),
    scenario: "B5-busy-timeout-overflow",
    policy: policyName,
    busyTimeoutMs,
    holderHoldDurationMs: holdDurationMs,
    retryBudget: { maxAttempts, retryDeadlineMs },
    initPragmas,
    holderPid: held.pid,
    holderCommittedAtMs: holderCommitted.committedAtMs,
    contenderPid: contenderRes.pid,
    contenderPragmas: contenderRes.pragmas,
    accounting: {
      seedCommitted: seedCount,
      holderCommitted: 1,
      contenderAttempted: contenderRes.attempted,
      contenderCommitted: contenderRes.committedAcknowledged,
      contenderRolledBack: contenderRes.rolledBack,
      contenderRetryExhausted: contenderRes.retryExhausted,
    },
    contention: {
      busyErrors: contenderRes.busyErrors,
      lockedErrors: contenderRes.lockedErrors,
      retries: contenderRes.retries,
      totalWaitMs: contenderRes.totalWaitMs,
      observedErrorCodes: contenderRes.observedErrorCodes,
      recognizedBusyObserved,
    },
    contenderLatencyMs: Number((contenderRes.latenciesMs[0] ?? 0).toFixed(3)),
    elapsedMs,
    integrity: dbCheck,
    policyExpectationMet,
    passed,
  };

  await logEvent("phase_b5_case", report);
  return report;
}

async function runPhaseB5BusyOverflow(harnessRoot, busyTimeoutMs) {
  await logEvent("phase_b5_start", {
    scenario: "B5-busy-timeout-overflow",
    busyTimeoutMs,
    holderHoldDurationMs: busyTimeoutMs + B5_HOLD_MARGIN_MS,
    purpose:
      "Deterministically exceed busy_timeout >= 5000ms to prove SQLITE_BUSY surfacing, no-retry failure, bounded-retry recovery, and exact ledger reconciliation.",
  });

  try {
    const noRetry = await runPhaseB5SinglePolicy(
      harnessRoot,
      busyTimeoutMs,
      "no-retry",
      0,
      0,
    );
    const boundedRetry = await runPhaseB5SinglePolicy(
      harnessRoot,
      busyTimeoutMs,
      "bounded-retry",
      8,
      busyTimeoutMs + B5_HOLD_MARGIN_MS + 10000,
    );
    const passed = noRetry.passed && boundedRetry.passed;
    await logEvent("phase_b5_summary", {
      passed,
      noRetryPassed: noRetry.passed,
      boundedRetryPassed: boundedRetry.passed,
    });
    return {
      passed,
      scenario: "B5-busy-timeout-overflow",
      holdDurationMs: busyTimeoutMs + B5_HOLD_MARGIN_MS,
      subCases: { noRetry, boundedRetry },
    };
  } catch (err) {
    await killAllActiveWorkers();
    throw err;
  }
}

async function runPhaseCSingleScenario(harnessRoot, busyTimeoutMs, scenario) {
  const runId = `${scenario}-${randomUUID().slice(0, 8)}`;
  const scenarioDir = join(harnessRoot, runId);
  await mkdir(scenarioDir, { recursive: true });
  const dbPath = join(scenarioDir, `${runId}.sqlite`);
  const { pragmas: pragmasBefore, safePath } = initDb(
    dbPath,
    harnessRoot,
    busyTimeoutMs,
  );

  const seedWorkerId = `${runId}-seed`;
  const seedCount = 2;
  await seedOperations(
    harnessRoot,
    safePath,
    busyTimeoutMs,
    seedWorkerId,
    seedCount,
  );

  const expectedCounts = { [seedWorkerId]: seedCount };
  const accounting = {
    acknowledgedCommitted: seedCount,
    rolledBack: 0,
    outcomeUnknownBeforeRecovery: 0,
    outcomeUnknownReconciledCommitted: 0,
  };
  let scenarioDetails = {};
  let c3ExpectedOperation = null;

  if (scenario === "C1-crash-before-commit") {
    const crashId = `${runId}-c1`;
    const child = spawnWorker(
      harnessRoot,
      safePath,
      crashId,
      "crash-before-commit",
      busyTimeoutMs,
    );
    const ready = await waitForMessage(child, "ready-to-kill", 15000);
    child.kill("SIGKILL");
    const exit = await waitExit(child);
    assert(
      exit.signal === "SIGKILL",
      `C1 expected SIGKILL, got ${JSON.stringify(exit)}`,
    );
    expectedCounts[crashId] = 0;
    accounting.rolledBack = 1;
    scenarioDetails = { crashedWorkerPid: ready.pid, exit };
  } else if (scenario === "C2-crash-after-commit") {
    const crashId = `${runId}-c2`;
    const child = spawnWorker(
      harnessRoot,
      safePath,
      crashId,
      "crash-after-commit",
      busyTimeoutMs,
    );
    const ack = await waitForMessage(child, "committed-ack", 15000);
    expectedCounts[crashId] = 1;
    accounting.acknowledgedCommitted += 1;
    child.kill("SIGKILL");
    const exit = await waitExit(child);
    assert(
      exit.signal === "SIGKILL",
      `C2 expected SIGKILL, got ${JSON.stringify(exit)}`,
    );
    scenarioDetails = { crashedWorkerPid: ack.pid, exit };
  } else if (scenario === "C3-uncertain-ack") {
    const crashId = `${runId}-c3`;
    const child = spawnWorker(
      harnessRoot,
      safePath,
      crashId,
      "uncertain-ack",
      busyTimeoutMs,
    );
    const exit = await waitExit(child);
    assert(
      exit.signal === "SIGKILL",
      `C3 expected self-SIGKILL, got ${JSON.stringify(exit)}`,
    );
    accounting.outcomeUnknownBeforeRecovery = 1;
    expectedCounts[crashId] = 1;
    c3ExpectedOperation = {
      opId: `${crashId}:0`,
      workerId: crashId,
      seq: 0,
      payloadPrefix: "committed-before-sigkill",
    };
    scenarioDetails = {
      crashedWorkerPid: child.pid,
      exit,
      reconciliation: "pending fresh-process ledger verification",
    };
  } else if (scenario === "C4-kill-holder-with-waiter") {
    const holderId = `${runId}-holder`;
    const waiterId = `${runId}-waiter`;
    const holder = spawnWorker(
      harnessRoot,
      safePath,
      holderId,
      "c4-holder",
      busyTimeoutMs,
    );
    const held = await waitForMessage(holder, "lock-held", 15000);
    const holderLockedAtMs = held.lockedAtMs;

    const waiter = spawnWorker(
      harnessRoot,
      safePath,
      waiterId,
      "c4-waiter",
      busyTimeoutMs,
      {
        count: 1,
        "hold-ms": 0,
        "max-attempts": 8,
        "retry-deadline-ms": 10000,
      },
    );
    // Deterministic IPC synchronization: waiter probes BEGIN IMMEDIATE with busy_timeout=0,
    // observes SQLITE_BUSY, restores busy_timeout=5000, and notifies parent via busy-observed.
    const busyObs = await waitForMessage(waiter, "busy-observed", 15000);
    assert(
      busyObs.probeError?.retryable === true &&
        busyObs.probeError.primaryCode === 5,
      `C4 expected SQLITE_BUSY/LOCKED probe proof, got ${JSON.stringify(busyObs.probeError)}`,
    );
    assert(
      busyObs.restoredBusyTimeoutMs === busyTimeoutMs,
      `C4 expected restored busy_timeout=${busyTimeoutMs}, got ${busyObs.restoredBusyTimeoutMs}`,
    );

    // The SQLite API does not expose a reliable "currently blocked in busy handler"
    // observation. Kill immediately after the confirmed zero-timeout probe and report
    // this as probe-then-retry, not as proof that a blocking BEGIN was already waiting.
    const holderKilledAtMs = Date.now();
    holder.kill("SIGKILL");
    const holderExit = await waitExit(holder);
    assert(
      holderExit.signal === "SIGKILL",
      `C4 holder expected SIGKILL, got ${JSON.stringify(holderExit)}`,
    );

    const waiterRes = await waitForMessage(waiter, "worker-result", 20000);
    const waiterExit = await waitExit(waiter);
    assert(
      waiterExit.code === 0 && waiterRes.committedAcknowledged === 1,
      "C4 surviving waiter must commit cleanly",
    );

    const waiterCommittedAtMs = waiterRes.committedAtMs;
    const eventOrderValid =
      typeof holderLockedAtMs === "number" &&
      typeof busyObs.observedAtMs === "number" &&
      typeof waiterCommittedAtMs === "number" &&
      holderLockedAtMs <= busyObs.observedAtMs &&
      busyObs.observedAtMs <= holderKilledAtMs &&
      holderKilledAtMs <= waiterCommittedAtMs;
    assert(
      eventOrderValid,
      `C4 event order invalid: locked=${holderLockedAtMs}, busyObserved=${busyObs.observedAtMs}, killed=${holderKilledAtMs}, committed=${waiterCommittedAtMs}`,
    );

    expectedCounts[holderId] = 0;
    expectedCounts[waiterId] = 1;
    accounting.rolledBack = 1;
    accounting.acknowledgedCommitted += 1;
    scenarioDetails = {
      holderPid: held.pid,
      holderExit,
      waiterPid: waiterRes.pid,
      waiterExit,
      waiterStatus: "probe-then-retry-after-holder-kill",
      limitation:
        "The harness does not observe entry into SQLite's busy handler; it proves a confirmed lock conflict followed by a retry after the holder is killed, not that the waiter was already blocked when the kill occurred.",
      contentionProbe: busyObs.probeError,
      restoredBusyTimeoutMs: busyObs.restoredBusyTimeoutMs,
      eventOrderMs: {
        holderLockedAtMs,
        busyObservedAtMs: busyObs.observedAtMs,
        holderKilledAtMs,
        waiterCommittedAtMs,
        eventOrderValid,
      },
      waiterLatencyMs: Number((waiterRes.latenciesMs[0] ?? 0).toFixed(3)),
      waiterBusyErrors: waiterRes.busyErrors,
      waiterLockedErrors: waiterRes.lockedErrors,
      waiterRetries: waiterRes.retries,
    };
  } else {
    throw new Error(`Unknown Phase C scenario: ${scenario}`);
  }

  const walShmBeforeRecovery = await inspectWalShm(safePath);
  const recoveryResult = await verifyInFreshProcess(
    safePath,
    harnessRoot,
    busyTimeoutMs,
    expectedCounts,
    c3ExpectedOperation,
  );
  const recoveryCheck = recoveryResult.dbCheck;
  if (c3ExpectedOperation) {
    const exact = recoveryResult.exactOperation;
    accounting.outcomeUnknownReconciledCommitted =
      exact?.exists &&
      exact?.workerId === c3ExpectedOperation.workerId &&
      exact?.seq === c3ExpectedOperation.seq &&
      exact?.partsMatch === true
        ? 1
        : 0;
    scenarioDetails.exactLedgerReconciliation = exact;
    scenarioDetails.reconciliation =
      accounting.outcomeUnknownReconciledCommitted === 1
        ? "verified committed in fresh process"
        : "unreconciled or mismatched in fresh process";
  }
  const walShmAfterRecovery = await inspectWalShm(safePath);

  const passed =
    recoveryCheck.integrityPassed &&
    (!c3ExpectedOperation ||
      accounting.outcomeUnknownReconciledCommitted === 1);
  const report = {
    scenario,
    runId,
    dbRef: sanitizeDbRef(safePath, harnessRoot),
    pragmasBefore,
    pragmasAfterRecovery: recoveryCheck.pragmas,
    walShmBeforeRecovery,
    walShmAfterRecovery,
    accounting,
    recoveryCheck,
    recoveryVerifierPid: recoveryResult.verifierPid,
    coordinatorPid: process.pid,
    details: scenarioDetails,
    passed,
  };
  await logEvent("phase_c_scenario", report);
  return report;
}

async function runPhaseC(harnessRoot, busyTimeoutMs) {
  await logEvent("phase_c_start", { busyTimeoutMs });
  const scenarios = [
    "C1-crash-before-commit",
    "C2-crash-after-commit",
    "C3-uncertain-ack",
    "C4-kill-holder-with-waiter",
  ];
  const results = [];
  for (const scenario of scenarios) {
    try {
      results.push(
        await runPhaseCSingleScenario(harnessRoot, busyTimeoutMs, scenario),
      );
    } catch (err) {
      await killAllActiveWorkers();
      throw err;
    }
  }
  const passed = results.every((r) => r.passed);
  await logEvent("phase_c_summary", {
    passed,
    scenarios: results.map((r) => ({ scenario: r.scenario, passed: r.passed })),
  });
  return { passed, results };
}

async function runLeaseModelChecks() {
  await logEvent("phase_d_start", {
    mode: "model-only",
    note: "Decision-model fixture only; real Phase D out of scope for this batch.",
  });
  const decide = ({
    heartbeatAgeMs,
    leaseMs,
    ownerAlive,
    ownerInstanceMatches,
    pidMatches,
    startTokenMatches,
    casWon,
  }) => {
    if (ownerAlive) return "retain";
    if (heartbeatAgeMs <= leaseMs) return "retain";
    if (!ownerInstanceMatches || !pidMatches || !startTokenMatches)
      return "reconcile-identity";
    return casWon ? "reclaim" : "retain-race-lost";
  };
  const cases = [
    [
      "stale heartbeat but live process",
      {
        heartbeatAgeMs: 90000,
        leaseMs: 30000,
        ownerAlive: true,
        ownerInstanceMatches: true,
        pidMatches: true,
        startTokenMatches: true,
        casWon: true,
      },
      "retain",
    ],
    [
      "dead owner, stale lease, identity matches, CAS wins",
      {
        heartbeatAgeMs: 90000,
        leaseMs: 30000,
        ownerAlive: false,
        ownerInstanceMatches: true,
        pidMatches: true,
        startTokenMatches: true,
        casWon: true,
      },
      "reclaim",
    ],
    [
      "dead owner but PID/start identity differs",
      {
        heartbeatAgeMs: 90000,
        leaseMs: 30000,
        ownerAlive: false,
        ownerInstanceMatches: false,
        pidMatches: false,
        startTokenMatches: false,
        casWon: true,
      },
      "reconcile-identity",
    ],
    [
      "concurrent reclaimer loses CAS",
      {
        heartbeatAgeMs: 90000,
        leaseMs: 30000,
        ownerAlive: false,
        ownerInstanceMatches: true,
        pidMatches: true,
        startTokenMatches: true,
        casWon: false,
      },
      "retain-race-lost",
    ],
    [
      "fresh heartbeat even if liveness oracle is inconclusive",
      {
        heartbeatAgeMs: 1000,
        leaseMs: 30000,
        ownerAlive: false,
        ownerInstanceMatches: true,
        pidMatches: true,
        startTokenMatches: true,
        casWon: true,
      },
      "retain",
    ],
  ];
  const results = [];
  for (const [name, input, expected] of cases) {
    const actual = decide(input);
    assert(actual === expected, `${name}: expected ${expected}, got ${actual}`);
    results.push({ scenario: name, expected, actual, passed: true });
    await logEvent("phase_d_model_case", { scenario: name, result: actual });
  }
  await logEvent("phase_d_limitation", {
    message:
      "Phase D here validates decision logic only. It does not validate Antigravity process identity, cross-platform PID/start-time inspection, or a real atomic database lease race.",
  });
  return { mode: "model-only", passed: true, cases: results };
}

async function archiveEvidenceReport(experimentId, reportPayload) {
  const reportsDir = join(scriptDir, "reports");
  try {
    const current = lstatSync(reportsDir);
    if (!current.isDirectory() || current.isSymbolicLink()) {
      throw new Error("Refusing reports path that is not a real directory");
    }
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
    await mkdir(reportsDir, { mode: 0o700 });
  }
  if (realpathSync(reportsDir) !== reportsDir) {
    throw new Error(
      "Refusing reports directory that resolves through a symlink",
    );
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `tu2-bc-report-${stamp}-${experimentId.slice(0, 8)}.json`;
  const reportPath = join(reportsDir, fileName);
  await writeFile(reportPath, JSON.stringify(reportPayload, null, 2) + "\n", {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  return { fileName, relativePath: `experiments/tu-2/reports/${fileName}` };
}

async function verifyLedgerMain() {
  const rootDir = arg("root");
  const dbPath = arg("db");
  const busyTimeoutMs = Number(
    arg("busy-timeout", String(MIN_BUSY_TIMEOUT_MS)),
  );
  const expectedCounts = JSON.parse(arg("expected-counts", "{}"));
  const exactArg = arg("exact-operation", null);
  const exactSpec = exactArg ? JSON.parse(exactArg) : null;
  const dbCheck = verifyDatabaseIntegrityAndRelations(
    dbPath,
    rootDir,
    busyTimeoutMs,
    expectedCounts,
  );
  let exactOperation = null;
  if (exactSpec) {
    const { db } = openDb(dbPath, rootDir, busyTimeoutMs);
    try {
      const operation = db
        .prepare("SELECT op_id, worker_id, seq FROM operations WHERE op_id = ?")
        .get(exactSpec.opId);
      const parts = db
        .prepare(
          "SELECT part_no, payload FROM operation_parts WHERE op_id = ? ORDER BY part_no",
        )
        .all(exactSpec.opId);
      exactOperation = {
        exists: Boolean(operation),
        workerId: operation?.worker_id ?? null,
        seq: operation?.seq ?? null,
        parts,
        partsMatch:
          parts.length === 3 &&
          parts.every(
            (part, index) =>
              part.part_no === index &&
              part.payload === `${exactSpec.payloadPrefix}-part-${index}`,
          ),
      };
    } finally {
      db.close();
    }
  }
  const message = {
    type: "verifier-result",
    verifierPid: process.pid,
    dbCheck,
    exactOperation,
  };
  if (typeof process.send === "function") {
    process.send(message, () => {
      if (process.connected) process.disconnect();
    });
  }
}

async function verifyInFreshProcess(
  dbPath,
  rootDir,
  busyTimeoutMs,
  expectedCounts,
  exactSpec = null,
) {
  const child = fork(
    script,
    [
      "--verify-ledger",
      "--root",
      rootDir,
      "--db",
      dbPath,
      "--busy-timeout",
      String(busyTimeoutMs),
      "--expected-counts",
      JSON.stringify(expectedCounts),
      ...(exactSpec ? ["--exact-operation", JSON.stringify(exactSpec)] : []),
    ],
    { stdio: ["ignore", "ignore", "pipe", "ipc"] },
  );
  activeWorkers.add(child);
  let result = null;
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.on("message", (message) => {
    if (message?.type === "verifier-result") result = message;
  });
  const exit = await waitExit(child);
  activeWorkers.delete(child);
  if (exit.code !== 0 || !result) {
    throw new Error(
      `Fresh-process recovery verifier failed (code=${exit.code}, signal=${exit.signal}): ${stderr}`,
    );
  }
  if (result.verifierPid === process.pid) {
    throw new Error("Recovery verifier did not run in a separate process");
  }
  return result;
}

async function main() {
  if (args.has("--worker")) return workerMain();
  if (args.has("--verify-ledger")) return verifyLedgerMain();

  const { busyTimeoutMs, repetitions } = validateParentArgs(args);
  const experimentId = randomUUID();
  const revisionResult = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: scriptDir,
    encoding: "utf8",
  });
  const sourceRevision =
    revisionResult.status === 0 ? revisionResult.stdout.trim() : null;
  const startedAt = new Date().toISOString();
  const startedPerf = now();
  const rawRoot = await mkdtemp(join(tmpdir(), "kg-tu2-"));
  const harnessRoot = realpathSync(rawRoot);
  logFilePath = join(harnessRoot, "harness.log");

  const onSignal = async (sig) => {
    await logEvent("signal_received", {
      signal: sig,
      preservedRoot: harnessRoot,
    });
    await killAllActiveWorkers();
    process.exit(1);
  };
  process.once("SIGINT", () => void onSignal("SIGINT"));
  process.once("SIGTERM", () => void onSignal("SIGTERM"));

  const envSummary = {
    nodeVersion: process.version,
    platform: platform(),
    osRelease: release(),
    arch: arch(),
  };

  await logEvent("experiment_start", {
    experimentId,
    environment: envSummary,
    config: {
      busyTimeoutMs,
      repetitions,
      b5HoldMarginMs: B5_HOLD_MARGIN_MS,
    },
    warning:
      "Disposable temporary databases only; never point this harness at a V1 or V2 project database.",
  });

  let allPassed = false;
  let phaseB = null;
  let phaseB5 = null;
  let phaseC = null;
  let phaseD = null;
  let fatalError = null;

  try {
    phaseB = await runPhaseB(harnessRoot, busyTimeoutMs, repetitions);
    phaseB5 = await runPhaseB5BusyOverflow(harnessRoot, busyTimeoutMs);
    phaseC = await runPhaseC(harnessRoot, busyTimeoutMs);
    phaseD = await runLeaseModelChecks();

    allPassed =
      phaseB.passed && phaseB5.passed && phaseC.passed && phaseD.passed;
  } catch (err) {
    await killAllActiveWorkers();
    fatalError = {
      message: err?.message ?? String(err),
    };
    await logEvent("experiment_error", {
      message: fatalError.message,
      preservedRoot: harnessRoot,
    });
  }

  const finishedAt = new Date().toISOString();
  const durationMs = Number((now() - startedPerf).toFixed(2));
  const sqliteVersion =
    phaseB?.runs?.[0]?.initPragmas?.sqliteVersion ??
    phaseB5?.subCases?.noRetry?.initPragmas?.sqliteVersion ??
    phaseC?.results?.[0]?.pragmasBefore?.sqliteVersion ??
    null;

  const archivedReport = {
    schemaVersion: "tu2-bc-report-v1",
    experimentId,
    invocation: {
      command: "node experiments/tu-2/harness.mjs",
      arguments: process.argv.slice(2),
      sourceRevision,
    },
    startedAt,
    finishedAt,
    durationMs,
    environment: {
      ...envSummary,
      sqliteVersion,
    },
    config: {
      busyTimeoutMs,
      repetitions,
      b5HoldDurationMs: busyTimeoutMs + B5_HOLD_MARGIN_MS,
      pragmasTarget: {
        journalMode: "wal",
        synchronous: "NORMAL (1)",
        busyTimeoutMs,
        foreignKeys: "ON (1)",
      },
      retryPolicy: {
        boundedMaxAttempts: 8,
        phaseBRetryDeadlineMs: 10000,
        phaseB5RetryDeadlineMs: busyTimeoutMs + B5_HOLD_MARGIN_MS + 10000,
        backoff:
          "min(250, 8 * 2^attempt) + deterministic FNV-derived jitter (0..16 ms)",
        jitterKey: "workerId:sequence:attempt",
        jitterAlgorithm:
          "FNV-1a 32-bit (offset 2166136261, prime 16777619) mod 17",
        startupOpenBackoff: "10 + min(20, attempt * 3) ms",
        retryableSqlitePrimaryCodes: [5],
      },
    },
    verdict: {
      phaseB: phaseB?.passed ?? false,
      phaseB5BusyOverflow: phaseB5?.passed ?? false,
      phaseC: phaseC?.passed ?? false,
      phaseDModelOnly: phaseD?.passed ?? false,
      overallHarnessPassed: allPassed,
      tu2OverallStatus: "OPEN_PENDING_PHASE_A_AND_REAL_PHASE_D",
    },
    fatalError,
    phaseB,
    phaseB5,
    phaseC,
    phaseD,
  };

  const archived = await archiveEvidenceReport(experimentId, archivedReport);
  await logEvent("summary", {
    experimentId,
    allPassed,
    archivedReport: archived.relativePath,
    verdict: archivedReport.verdict,
    phaseBTotals: phaseB?.totals ?? null,
    phaseBComparison: phaseB?.comparison ?? null,
    phaseB5: phaseB5
      ? {
          passed: phaseB5.passed,
          noRetryPassed: phaseB5.subCases.noRetry.passed,
          boundedRetryPassed: phaseB5.subCases.boundedRetry.passed,
        }
      : null,
    phaseC: phaseC
      ? {
          passed: phaseC.passed,
          scenarios: phaseC.results.map((r) => ({
            scenario: r.scenario,
            passed: r.passed,
          })),
        }
      : null,
    phaseD: phaseD ? { mode: phaseD.mode, passed: phaseD.passed } : null,
  });

  if (allPassed) {
    logFilePath = null;
    await rm(harnessRoot, { recursive: true, force: true });
    console.log(
      `Temporary experiment directory removed after full pass. Archived JSON evidence: ${archived.relativePath}`,
    );
  } else {
    process.exitCode = 1;
    console.error(
      `Temporary experiment directory PRESERVED for diagnosis: ${harnessRoot}`,
    );
    console.error(`Archived JSON evidence: ${archived.relativePath}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
