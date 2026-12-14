#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkerManager } from "./phase-d-harness.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function createPrivateTestEnv(prefix) {
  const rawRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(rawRoot, 0o700);
  const tempRoot = fs.realpathSync(rawRoot);
  const dbPath = path.join(tempRoot, "phase-d.sqlite");
  const fd = fs.openSync(dbPath, "wx", 0o600);
  fs.closeSync(fd);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  return { rawRoot, tempRoot, dbPath, db };
}

function archiveReport(report, runId) {
  const reportsDir = path.join(__dirname, "reports");
  if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { mode: 0o700 });
  const reportsStat = fs.lstatSync(reportsDir);
  if (
    !reportsStat.isDirectory() ||
    reportsStat.isSymbolicLink() ||
    fs.realpathSync(reportsDir) !== reportsDir
  ) {
    throw new Error("Refusing unsafe reports directory");
  }
  const reportPath = path.join(reportsDir, `phase-d-ipc-tests-${runId}.json`);
  const fd = fs.openSync(reportPath, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(report, null, 2));
  } finally {
    fs.closeSync(fd);
  }
  return reportPath;
}

async function runIpcTestSuite() {
  const runId = randomUUID();
  const env = createPrivateTestEnv("kg-tu2-ipc-test-");
  const manager = createWorkerManager({
    dbPath: env.dbPath,
    tempRoot: env.tempRoot,
    db: env.db,
    defaultReadyTimeoutMs: 5000,
    defaultCallTimeoutMs: 5000,
    disconnectExitGraceMs: 250,
  });

  const report = {
    timestamp: new Date().toISOString(),
    runId,
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.release()}`,
    tests: {},
    verdict: "RUNNING",
  };

  async function runTest(id, description, fn) {
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    try {
      const details = await fn();
      assert(
        manager.activeWorkers.size === 0,
        `${id}: expected 0 active workers after test, got ${manager.activeWorkers.size}`,
      );
      report.tests[id] = {
        status: "PASS",
        description,
        startedAt,
        durationMs: Date.now() - t0,
        details,
      };
    } catch (err) {
      for (const worker of [...manager.activeWorkers]) {
        await manager.terminateWorker(worker).catch(() => {});
      }
      report.tests[id] = {
        status: "FAIL",
        description,
        startedAt,
        durationMs: Date.now() - t0,
        error: err instanceof Error ? err.message : String(err),
      };
      throw err;
    }
  }

  try {
    // T1: Worker startup and READY handshake
    await runTest(
      "T1_WORKER_READY",
      "Start a worker and receive READY handshake",
      async () => {
        // Deliberately pass rawRoot (which includes /var symlink on macOS) to verify canonical path safety.
        const worker = manager.spawnWorker("T1", [], {
          rootPath: env.rawRoot,
          dbPath: path.join(env.rawRoot, "phase-d.sqlite"),
        });
        const identity = await worker.waitUntilReady(5000);
        assert(worker.ready === true, "T1: worker.ready must be true");
        assert(
          worker.diagnostics.pid !== null,
          "T1: worker pid must be recorded",
        );
        assert(
          worker.diagnostics.readyAt !== null,
          "T1: worker readyAt must be recorded",
        );
        assert(
          identity &&
            identity.label === "T1" &&
            identity.pid === worker.diagnostics.pid,
          `T1: READY identity mismatch: ${JSON.stringify(identity)}`,
        );
        await manager.terminateWorker(worker);
        assert(
          worker.diagnostics.exitCode === 0,
          `T1: expected exitCode=0, got ${worker.diagnostics.exitCode}`,
        );
        return {
          pid: worker.diagnostics.pid,
          readyAt: worker.diagnostics.readyAt,
          exitCode: worker.diagnostics.exitCode,
          timelineEvents: worker.diagnostics.timeline.map((e) => e.type),
        };
      },
    );

    // T2: Round-trip IDENTITY exchange
    await runTest(
      "T2_IDENTITY_ROUNDTRIP",
      "Round-trip IDENTITY request/response",
      async () => {
        const worker = manager.spawnWorker("T2");
        const identity = await worker.call("IDENTITY");
        assert(
          identity.label === "T2",
          `T2: expected label T2, got ${identity.label}`,
        );
        assert(
          identity.pid === worker.diagnostics.pid,
          "T2: identity.pid must match child pid",
        );
        assert(
          typeof identity.serverInstanceId === "string" &&
            identity.serverInstanceId.startsWith("T2-"),
          `T2: invalid serverInstanceId: ${identity.serverInstanceId}`,
        );
        const ping = await worker.call("PING");
        assert(
          ping.alive === true && ping.pid === worker.diagnostics.pid,
          "T2: PING failed",
        );
        await manager.terminateWorker(worker);
        assert(
          worker.diagnostics.requests.length >= 2,
          "T2: expected recorded requests",
        );
        return {
          identity,
          ping,
          requestCount: worker.diagnostics.requests.length,
        };
      },
    );

    // T3: Concurrent exchanges between two workers
    await runTest(
      "T3_CONCURRENT_TWO_WORKERS",
      "Simultaneous IPC exchanges across two workers",
      async () => {
        const wA = manager.spawnWorker("T3-A");
        const wB = manager.spawnWorker("T3-B");
        const [idA, idB, pingA1, pingB1, pingA2, pingB2] = await Promise.all([
          wA.call("IDENTITY"),
          wB.call("IDENTITY"),
          wA.call("PING"),
          wB.call("PING"),
          wA.call("PING"),
          wB.call("PING"),
        ]);
        assert(
          idA.label === "T3-A" && idB.label === "T3-B",
          "T3: labels mismatch",
        );
        assert(idA.pid !== idB.pid, "T3: workers must have distinct PIDs");
        assert(
          pingA1.pid === idA.pid && pingA2.pid === idA.pid,
          "T3: A ping PIDs mismatch",
        );
        assert(
          pingB1.pid === idB.pid && pingB2.pid === idB.pid,
          "T3: B ping PIDs mismatch",
        );
        await Promise.all([
          manager.terminateWorker(wA),
          manager.terminateWorker(wB),
        ]);
        return {
          pidA: idA.pid,
          pidB: idB.pid,
          requestsA: wA.diagnostics.requests.length,
          requestsB: wB.diagnostics.requests.length,
        };
      },
    );

    // T4: Normal worker shutdown with an in-flight pending request
    await runTest(
      "T4_NORMAL_EXIT_WITH_PENDING_REQUEST",
      "Normal worker exit deterministically rejects pending request with exit metadata",
      async () => {
        const worker = manager.spawnWorker("T4");
        await worker.waitUntilReady(5000);
        const pendingWait = worker.call(
          "WAIT",
          { durationMs: 5000 },
          { timeoutMs: 5000 },
        );
        await worker.waitForEvent("wait-started", 2000);

        // Request normal EXIT while WAIT is still pending
        const exitRes = await worker.call(
          "EXIT",
          {},
          { timeoutMs: 2000, skipReadyWait: true },
        );
        assert(
          exitRes.exited === true,
          "T4: EXIT reply should confirm exited=true",
        );

        let caughtError = null;
        try {
          await pendingWait;
        } catch (err) {
          caughtError = err;
        }
        await manager.waitForWorkerExit(worker, 2000);
        assert(
          caughtError !== null,
          "T4: pending WAIT request must be rejected on normal exit",
        );
        assert(
          caughtError.message.includes("exitCode=0"),
          `T4: error must preserve exitCode=0, got: ${caughtError.message}`,
        );
        assert(
          worker.diagnostics.exitCode === 0,
          `T4: expected exitCode=0, got ${worker.diagnostics.exitCode}`,
        );
        assert(
          worker.diagnostics.signal === null,
          `T4: expected signal=null, got ${worker.diagnostics.signal}`,
        );
        return {
          rejectedMessage: caughtError.message,
          exitCode: worker.diagnostics.exitCode,
          signal: worker.diagnostics.signal,
        };
      },
    );

    // T5: Abrupt SIGKILL with an in-flight pending request
    await runTest(
      "T5_SIGKILL_WITH_PENDING_REQUEST",
      "Abrupt SIGKILL deterministically rejects pending request with signal=SIGKILL",
      async () => {
        const worker = manager.spawnWorker("T5");
        await worker.waitUntilReady(5000);
        const pendingWait = worker.call(
          "WAIT",
          { durationMs: 5000 },
          { timeoutMs: 5000 },
        );
        await worker.waitForEvent("wait-started", 2000);

        worker.child.kill("SIGKILL");

        let caughtError = null;
        try {
          await pendingWait;
        } catch (err) {
          caughtError = err;
        }
        await manager.waitForWorkerExit(worker, 2000);
        assert(
          caughtError !== null,
          "T5: pending WAIT request must be rejected on SIGKILL",
        );
        assert(
          caughtError.message.includes("signal=SIGKILL"),
          `T5: error must preserve signal=SIGKILL without being masked by disconnect, got: ${caughtError.message}`,
        );
        assert(
          worker.diagnostics.signal === "SIGKILL",
          `T5: expected signal=SIGKILL, got ${worker.diagnostics.signal}`,
        );
        return {
          rejectedMessage: caughtError.message,
          exitCode: worker.diagnostics.exitCode,
          signal: worker.diagnostics.signal,
        };
      },
    );

    // T6: Intentional worker startup failure (invalid DB path)
    await runTest(
      "T6_INTENTIONAL_STARTUP_FAILURE",
      "Startup failure captures exitCode, stderr, and uncaught error without bare disconnect masking",
      async () => {
        const badDbPath = path.join(env.tempRoot, "does-not-exist.sqlite");
        const worker = manager.spawnWorker("T6-BadDb", [], {
          dbPath: badDbPath,
        });

        let caughtError = null;
        try {
          await worker.waitUntilReady(5000);
        } catch (err) {
          caughtError = err;
        }
        await manager.waitForWorkerExit(worker, 2000);
        assert(
          caughtError !== null,
          "T6: waitUntilReady must reject on startup failure",
        );
        assert(
          worker.diagnostics.ready === false,
          "T6: worker must not reach READY",
        );
        assert(
          worker.diagnostics.exitCode === 1,
          `T6: expected exitCode=1, got ${worker.diagnostics.exitCode}`,
        );
        assert(
          worker.diagnostics.stderr.includes("ENOENT") ||
            worker.diagnostics.stderr.includes("uncaughtException"),
          `T6: expected stderr to capture startup error, got: ${worker.diagnostics.stderr}`,
        );
        assert(
          caughtError.message.includes("exitCode=1") &&
            caughtError.message.includes("stderr="),
          `T6: rejection must preserve exitCode=1 and stderr, got: ${caughtError.message}`,
        );
        return {
          rejectedMessage: caughtError.message,
          exitCode: worker.diagnostics.exitCode,
          lastStage: worker.diagnostics.lastStage,
          uncaughtErrorCount: worker.diagnostics.uncaughtErrors.length,
          stderrLength: worker.diagnostics.stderr.length,
        };
      },
    );

    // T7: Coordinator never hangs after worker exit (pending call, pending event waiter, and post-exit call)
    await runTest(
      "T7_NO_COORDINATOR_HANG_AFTER_EXIT",
      "Coordinator never blocks on calls or event waiters after a worker exits",
      async () => {
        const worker = manager.spawnWorker("T7");
        await worker.waitUntilReady(5000);

        const eventWait = worker.waitForEvent("never-emitted-event", 10000);
        const callWait = worker.call(
          "WAIT",
          { durationMs: 10000 },
          { timeoutMs: 10000 },
        );
        await worker.waitForEvent("wait-started", 2000);

        const killStart = Date.now();
        worker.child.kill("SIGKILL");

        const settled = await Promise.allSettled([eventWait, callWait]);
        const settleElapsedMs = Date.now() - killStart;
        assert(
          settled[0].status === "rejected",
          "T7: event waiter must reject on worker exit",
        );
        assert(
          settled[1].status === "rejected",
          "T7: pending call must reject on worker exit",
        );
        assert(
          settleElapsedMs < 2000,
          `T7: coordinator took too long (${settleElapsedMs}ms) to settle after worker exit`,
        );

        // Sending a new call after exit must fail immediately without hanging
        const postExitStart = Date.now();
        let postExitErr = null;
        try {
          await worker.call("PING", {}, { timeoutMs: 5000 });
        } catch (err) {
          postExitErr = err;
        }
        const postExitElapsedMs = Date.now() - postExitStart;
        assert(
          postExitErr !== null,
          "T7: post-exit call must reject immediately",
        );
        assert(
          postExitElapsedMs < 500,
          `T7: post-exit call took too long (${postExitElapsedMs}ms)`,
        );
        return {
          settleElapsedMs,
          postExitElapsedMs,
          eventRejection: settled[0].reason.message,
          callRejection: settled[1].reason.message,
          postExitRejection: postExitErr.message,
        };
      },
    );

    report.verdict = "PASS";
  } catch (err) {
    report.verdict = "FAIL";
    report.failure = {
      message: err instanceof Error ? err.message : String(err),
    };
    process.exitCode = 1;
  } finally {
    for (const worker of [...manager.activeWorkers]) {
      await manager.terminateWorker(worker).catch(() => {});
    }
    report.ipcDiagnostics = manager.getDiagnostics();
    env.db.close();
    const reportPath = archiveReport(report, runId);
    if (report.verdict === "PASS") {
      fs.rmSync(env.tempRoot, { recursive: true, force: true });
    } else {
      console.error(`IPC test failure evidence retained at ${env.tempRoot}`);
    }
    console.log(
      JSON.stringify(
        {
          verdict: report.verdict,
          tests: Object.fromEntries(
            Object.entries(report.tests).map(([k, v]) => [k, v.status]),
          ),
          activeWorkersRemaining: manager.activeWorkers.size,
          reportPath,
        },
        null,
        2,
      ),
    );
  }
}

runIpcTestSuite().catch((err) => {
  console.error("Fatal IPC test suite error:", err);
  process.exit(1);
});
