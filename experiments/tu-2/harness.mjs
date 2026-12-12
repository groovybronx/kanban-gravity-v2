#!/usr/bin/env node
/**
 * TU-2 disposable SQLite experiment harness (Phases B & C hardened; Phase D model-only).
 * Requires Node.js >= 22.13 with node:sqlite available.
 * This is an experiment, not V2 application code.
 */
import { DatabaseSync } from "node:sqlite";
import { appendFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { arch, platform, release, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const script = fileURLToPath(import.meta.url);
const sleepSync = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const now = () => performance.now();

const MIN_BUSY_TIMEOUT_MS = 5000;
const MIN_REPETITIONS = 3;
const FORBIDDEN_PATH_FLAGS = new Set([
  "--db",
  "--root",
  "--dir",
  "--path",
  "--file",
  "--workspace",
  "--v1",
  "--v2",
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

function assertSafeDisposableDbPath(dbPath, harnessRoot) {
  if (!dbPath || !harnessRoot) {
    throw new Error("Missing disposable dbPath or harnessRoot.");
  }
  const resolvedTmp = realpathSync(tmpdir());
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
  const resolvedParent = realpathSync(parentDir);
  const relParent = relative(resolvedRoot, resolvedParent);
  if (relParent.startsWith("..") || isAbsolute(relParent)) {
    throw new Error(
      `Unsafe database directory outside harness root: ${resolvedParent}`,
    );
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
  return join(resolvedParent, fileName);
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

function openDb(dbPath, harnessRoot, busyTimeoutMs, enableWal = false) {
  const safePath = assertSafeDisposableDbPath(dbPath, harnessRoot);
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
      const opened = openDb(dbPath, harnessRoot, busyTimeoutMs, false);
      return { ...opened, startupOpenRetries };
    } catch (err) {
      const classified = classifyContentionError(err);
      if (!classified.retryable || attempt >= maxOpenAttempts) throw err;
      startupOpenRetries++;
      await delay(10 + Math.floor(Math.random() * 25));
    }
  }
}

function initDb(dbPath, harnessRoot, busyTimeoutMs) {
  const { db, pragmas, safePath } = openDb(
    dbPath,
    harnessRoot,
    busyTimeoutMs,
    true,
  );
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
    if (primaryCode === 5)
      return {
        retryable: true,
        kind: "SQLITE_BUSY",
        errcode: err.errcode,
        primaryCode,
      };
    if (primaryCode === 6)
      return {
        retryable: true,
        kind: "SQLITE_LOCKED",
        errcode: err.errcode,
        primaryCode,
      };
    return {
      retryable: false,
      kind: "NON_BUSY_SQLITE_ERROR",
      errcode: err.errcode,
      primaryCode,
    };
  }
  const code = String(err?.code ?? "");
  if (code === "SQLITE_BUSY")
    return {
      retryable: true,
      kind: "SQLITE_BUSY",
      errcode: null,
      primaryCode: 5,
    };
  if (code === "SQLITE_LOCKED")
    return {
      retryable: true,
      kind: "SQLITE_LOCKED",
      errcode: null,
      primaryCode: 6,
    };
  const text = `${err?.errstr ?? ""} ${err?.message ?? ""}`;
  if (/SQLITE_LOCKED|database table is locked/i.test(text)) {
    return {
      retryable: true,
      kind: "SQLITE_LOCKED",
      errcode: null,
      primaryCode: 6,
    };
  }
  if (/SQLITE_BUSY|database is (?:busy|locked)/i.test(text)) {
    return {
      retryable: true,
      kind: "SQLITE_BUSY",
      errcode: null,
      primaryCode: 5,
    };
  }
  return {
    retryable: false,
    kind: "NON_SQLITE_ERROR",
    errcode: null,
    primaryCode: null,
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

  if (mode === "write" || mode === "c4-waiter") {
    const count = Number(arg("count", mode === "c4-waiter" ? "1" : "100"));
    const holdMs = Number(arg("hold-ms", "1"));
    const maxAttempts = Number(arg("max-attempts", "8"));
    const retryDeadlineMs = Number(arg("retry-deadline-ms", "10000"));

    let attempted = 0;
    let committedAcknowledged = 0;
    let rolledBack = 0;
    let retryExhausted = 0;
    let outcomeUnknown = 0;
    let retries = 0;
    let busyErrors = 0;
    let lockedErrors = 0;
    let totalWaitMs = 0;
    let nonBusyErrors = 0;
    const latenciesMs = [];

    if (mode === "c4-waiter") {
      send({ type: "entering-write", workerId, pid: process.pid });
    }

    for (let seq = 0; seq < count; seq++) {
      const opId = `${workerId}:${seq}`;
      const opStarted = now();
      attempted++;
      let attempt = 0;
      let inTx = false;

      for (;;) {
        try {
          db.exec("BEGIN IMMEDIATE");
          inTx = true;
          insertOperationWithParts(
            insertOp,
            insertPart,
            opId,
            workerId,
            seq,
            mode,
          );
          if (holdMs > 0) sleepSync(holdMs);
          db.exec("COMMIT");
          inTx = false;
          committedAcknowledged++;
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
          }

          const classified = classifyContentionError(err);
          if (!classified.retryable) {
            nonBusyErrors++;
            throw new Error(
              `Non-retryable SQLite error (${classified.kind}, errcode=${classified.errcode}): ${err.message}`,
            );
          }

          if (classified.kind === "SQLITE_BUSY") busyErrors++;
          else if (classified.kind === "SQLITE_LOCKED") lockedErrors++;

          const elapsedOpMs = now() - opStarted;
          if (attempt >= maxAttempts || elapsedOpMs >= retryDeadlineMs) {
            rolledBack++;
            retryExhausted++;
            break;
          }

          const wait =
            Math.min(250, 8 * 2 ** attempt) + Math.floor(Math.random() * 17);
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
      outcomeUnknown,
      nonBusyErrors,
      retries,
      busyErrors,
      lockedErrors,
      totalWaitMs,
      latenciesMs,
    });
    return;
  }

  const waitForeverForSigkill = () => {
    setInterval(() => {}, 60000);
    return new Promise(() => {});
  };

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
      workerId,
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
    send({ type: "lock-held", workerId, pid: process.pid, pragmas });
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

    const observedRows = db
      .prepare(
        "SELECT worker_id, COUNT(*) AS n FROM operations GROUP BY worker_id",
      )
      .all();
    const observedMap = new Map(observedRows.map((r) => [r.worker_id, r.n]));
    let expectedTotal = 0;
    let workerMismatch = null;
    for (const [workerId, expectedCount] of Object.entries(
      expectedPerWorkerCounts,
    )) {
      expectedTotal += expectedCount;
      const actualCount = observedMap.get(workerId) ?? 0;
      if (actualCount !== expectedCount) {
        workerMismatch = { workerId, expectedCount, actualCount };
        break;
      }
    }

    const integrityPassed =
      quickCheckOk &&
      fkViolations.length === 0 &&
      totalOps === expectedTotal &&
      totalParts === expectedTotal * 3 &&
      orphanParts === 0 &&
      incompleteOps === 0 &&
      duplicateOpIds === 0 &&
      duplicatePartKeys === 0 &&
      observedMap.size ===
        Object.values(expectedPerWorkerCounts).filter((c) => c > 0).length &&
      workerMismatch === null;

    return {
      integrityPassed,
      pragmas,
      quickCheck: quickCheck.map((r) => r.quick_check),
      fkViolationCount: fkViolations.length,
      totalOps,
      expectedTotal,
      totalParts,
      expectedParts: expectedTotal * 3,
      orphanParts,
      incompleteOps,
      duplicateOpIds,
      duplicatePartKeys,
      workerMismatch,
    };
  } finally {
    db.close();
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
        const children = Array.from({ length: workload.processes }, (_, i) =>
          spawnWorker(
            harnessRoot,
            safePath,
            `${runId}-w${i}`,
            "write",
            busyTimeoutMs,
            {
              count: workload.count,
              "hold-ms": workload.holdMs,
              "max-attempts": policy.maxAttempts,
              "retry-deadline-ms": policy.retryDeadlineMs,
            },
          ),
        );

        let messages;
        let exits;
        try {
          messages = await Promise.all(
            children.map((c) => waitForMessage(c, "worker-result", timeoutMs)),
          );
          exits = await Promise.all(children.map(waitExit));
        } catch (err) {
          await killAllActiveWorkers();
          throw err;
        }
        const elapsedMs = Number((now() - started).toFixed(2));
        const allExitedCleanly = exits.every(
          (e) => e.code === 0 && e.signal === null,
        );

        const expectedPerWorker = Object.fromEntries(
          messages.map((m) => [m.workerId, m.committedAcknowledged]),
        );
        const dbCheck = verifyDatabaseIntegrityAndRelations(
          safePath,
          harnessRoot,
          busyTimeoutMs,
          expectedPerWorker,
        );

        const attempted = messages.reduce((s, m) => s + m.attempted, 0);
        const committedAcknowledged = messages.reduce(
          (s, m) => s + m.committedAcknowledged,
          0,
        );
        const rolledBack = messages.reduce((s, m) => s + m.rolledBack, 0);
        const retryExhausted = messages.reduce(
          (s, m) => s + m.retryExhausted,
          0,
        );
        const outcomeUnknown = messages.reduce(
          (s, m) => s + m.outcomeUnknown,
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
          attempted === workload.processes * workload.count &&
          attempted === committedAcknowledged + rolledBack + outcomeUnknown;
        const workloadCompleted =
          retryExhausted === 0 &&
          rolledBack === 0 &&
          outcomeUnknown === 0 &&
          nonBusyErrors === 0;

        // Baseline no-retry may surface retryExhausted if busy_timeout is exceeded, which must be reported;
        // bounded-retry must complete all operations without exhaustion. DB integrity must ALWAYS pass.
        const runPassed =
          allExitedCleanly &&
          dbCheck.integrityPassed &&
          accountingReconciled &&
          nonBusyErrors === 0 &&
          outcomeUnknown === 0 &&
          (policy.name === "no-retry" || workloadCompleted);

        const report = {
          runId,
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
            outcomeUnknown,
            nonBusyErrors,
            accountingReconciled,
          },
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

  const phaseBPassed = runs.every((r) => r.passed);
  await logEvent("phase_b_summary", { passed: phaseBPassed, comparison });
  return { passed: phaseBPassed, runs, comparison };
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
    accounting.outcomeUnknownReconciledCommitted = 1;
    scenarioDetails = { crashedWorkerPid: child.pid, exit };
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
    await waitForMessage(waiter, "entering-write", 15000);
    // Give the waiter a brief window to enter BEGIN IMMEDIATE and block on holder's lock.
    await delay(100);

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

    expectedCounts[holderId] = 0;
    expectedCounts[waiterId] = 1;
    accounting.rolledBack = 1;
    accounting.acknowledgedCommitted += 1;
    scenarioDetails = {
      holderPid: held.pid,
      holderExit,
      waiterPid: waiterRes.pid,
      waiterExit,
      waiterStatus: "resumed-and-committed",
      waiterLatencyMs: Number((waiterRes.latenciesMs[0] ?? 0).toFixed(3)),
      waiterBusyErrors: waiterRes.busyErrors,
      waiterLockedErrors: waiterRes.lockedErrors,
      waiterRetries: waiterRes.retries,
    };
  } else {
    throw new Error(`Unknown Phase C scenario: ${scenario}`);
  }

  const walShmBeforeRecovery = await inspectWalShm(safePath);
  const recoveryCheck = verifyDatabaseIntegrityAndRelations(
    safePath,
    harnessRoot,
    busyTimeoutMs,
    expectedCounts,
  );
  const walShmAfterRecovery = await inspectWalShm(safePath);

  const passed = recoveryCheck.integrityPassed;
  const report = {
    scenario,
    runId,
    dbPath: safePath,
    pragmasBefore,
    pragmasAfterRecovery: recoveryCheck.pragmas,
    walShmBeforeRecovery,
    walShmAfterRecovery,
    accounting,
    recoveryCheck,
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
  for (const [name, input, expected] of cases) {
    const actual = decide(input);
    assert(actual === expected, `${name}: expected ${expected}, got ${actual}`);
    await logEvent("phase_d_model_case", { scenario: name, result: actual });
  }
  await logEvent("phase_d_limitation", {
    message:
      "Phase D here validates decision logic only. It does not validate Antigravity process identity, cross-platform PID/start-time inspection, or a real atomic database lease race.",
  });
  return { mode: "model-only", passed: true };
}

async function main() {
  if (args.has("--worker")) return workerMain();

  const { busyTimeoutMs, repetitions } = validateParentArgs(args);
  const experimentId = randomUUID();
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

  await logEvent("experiment_start", {
    experimentId,
    harnessRoot,
    environment: {
      node: process.version,
      platform: platform(),
      release: release(),
      arch: arch(),
      tmpdir: realpathSync(tmpdir()),
    },
    config: { busyTimeoutMs, repetitions },
    warning:
      "Disposable temporary databases only; never point this harness at a V1 or V2 project database.",
  });

  let allPassed = false;
  try {
    const phaseB = await runPhaseB(harnessRoot, busyTimeoutMs, repetitions);
    const phaseC = await runPhaseC(harnessRoot, busyTimeoutMs);
    const phaseD = await runLeaseModelChecks();

    allPassed = phaseB.passed && phaseC.passed && phaseD.passed;
    await logEvent("summary", {
      experimentId,
      allPassed,
      phaseB: { passed: phaseB.passed, comparison: phaseB.comparison },
      phaseC: {
        passed: phaseC.passed,
        scenarios: phaseC.results.map((r) => ({
          scenario: r.scenario,
          passed: r.passed,
        })),
      },
      phaseD,
    });

    if (!allPassed) {
      process.exitCode = 1;
      await logEvent("evidence_preserved", {
        reason: "One or more checks failed.",
        harnessRoot,
        logFile: logFilePath,
      });
    }
  } catch (err) {
    await killAllActiveWorkers();
    process.exitCode = 1;
    await logEvent("experiment_error", {
      message: err?.message ?? String(err),
      stack: err?.stack ?? null,
      preservedRoot: harnessRoot,
      logFile: logFilePath,
    });
  } finally {
    if (allPassed) {
      logFilePath = null;
      await rm(harnessRoot, { recursive: true, force: true });
      console.log(
        `Temporary experiment directory removed after full pass: ${harnessRoot}`,
      );
    } else {
      console.error(
        `Temporary experiment directory PRESERVED for diagnosis: ${harnessRoot}`,
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
