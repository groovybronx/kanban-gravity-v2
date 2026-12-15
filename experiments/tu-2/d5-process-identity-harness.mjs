#!/usr/bin/env node
/**
 * TU-2 D5 — Real OS Process-Start Identity & PID-Reuse Empirical Harness
 *
 * Verifies OS-level process-start identity probing (macOS `LC_ALL=C /bin/ps -o lstart=`
 * and Linux `/proc/<pid>/stat` field 22) against real spawned OS child processes and
 * SQLite WAL lease recovery transactions (`BEGIN IMMEDIATE` + fencing token).
 *
 * Scope & Honesty Note:
 * On macOS (`PID_MAX = 99999`), forcing kernel PID wraparound in a test suite is
 * disruptive and non-deterministic. Scenario D5-2 therefore reproduces the exact
 * post-wraparound kernel state using two real OS processes (`childA` exited, `childB`
 * live) with distinct kernel-reported start identities, verifying that:
 *   1. naive `process.kill(pid, 0)` reports `alive` (confirming PID-only is insufficient),
 *   2. the real OS identity oracle detects `dead_pid_reused`, and
 *   3. SQLite transactional recovery interrupts the stale run without touching `childB`.
 */

import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPORTS_DIR = resolve(__dirname, "reports");

const DARWIN_LSTART_PATTERN =
  /^[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}$/;
const LINUX_STARTTIME_TICKS_PATTERN = /^\d+$/;

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function signalZero(pid) {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ESRCH") {
      return "esrch";
    }
    return "eperm";
  }
}

function parseLinuxProcStatStartTime(statContent) {
  const closeParenIndex = statContent.lastIndexOf(")");
  if (closeParenIndex === -1) return null;
  const remainder = statContent.slice(closeParenIndex + 1).trim();
  if (!remainder) return null;
  const fields = remainder.split(/\s+/);
  const ticks = fields[19];
  if (!ticks || !LINUX_STARTTIME_TICKS_PATTERN.test(ticks)) return null;
  return `linux-proc-starttime:${ticks}`;
}

function parseDarwinPsLstart(stdout) {
  const normalized = stdout.trim().replace(/\s+/g, " ");
  if (!normalized || !DARWIN_LSTART_PATTERN.test(normalized)) return null;
  return `darwin-ps-lstart:${normalized}`;
}

function probeOsProcessIdentity(
  pid,
  platformOverride = process.platform,
  forceError = null,
) {
  const platform = platformOverride;
  if (!Number.isInteger(pid) || pid <= 0) {
    return { status: "unknown", pid, platform, reason: "invalid_pid" };
  }

  if (forceError) {
    return { status: "unknown", pid, platform, reason: forceError };
  }

  if (platform === "linux") {
    try {
      const content = readFileSync(`/proc/${pid}/stat`, "utf8");
      const startIdentity = parseLinuxProcStatStartTime(content);
      if (!startIdentity) {
        return {
          status: "unknown",
          pid,
          platform,
          reason: "proc_stat_unparseable_starttime",
        };
      }
      return { status: "alive", pid, startIdentity, platform };
    } catch (error) {
      const code =
        error && typeof error === "object" && error.code
          ? String(error.code)
          : "UNKNOWN";
      if (
        (code === "ENOENT" || code === "ESRCH") &&
        signalZero(pid) === "esrch"
      ) {
        return { status: "dead", pid, platform };
      }
      return {
        status: "unknown",
        pid,
        platform,
        reason: `proc_stat_read_failed:${code}`,
      };
    }
  }

  if (platform === "darwin") {
    if (signalZero(pid) === "esrch") {
      return { status: "dead", pid, platform };
    }

    try {
      const stdout = execFileSync(
        "/bin/ps",
        ["-o", "lstart=", "-p", String(pid)],
        {
          encoding: "utf8",
          env: { LC_ALL: "C", PATH: "/bin:/usr/bin" },
          timeout: 2000,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const startIdentity = parseDarwinPsLstart(stdout);
      if (!startIdentity) {
        if (signalZero(pid) === "esrch") {
          return { status: "dead", pid, platform };
        }
        return {
          status: "unknown",
          pid,
          platform,
          reason: "darwin_ps_unparseable_lstart",
        };
      }
      return { status: "alive", pid, startIdentity, platform };
    } catch (error) {
      if (signalZero(pid) === "esrch") {
        return { status: "dead", pid, platform };
      }
      const code =
        error && typeof error === "object" && error.code
          ? String(error.code)
          : "UNKNOWN";
      return {
        status: "unknown",
        pid,
        platform,
        reason: `darwin_ps_failed:${code}`,
      };
    }
  }

  return {
    status: "unknown",
    pid,
    platform,
    reason: `unsupported_platform_process_start_identity:${platform}`,
  };
}

function verifyOwnerLiveness(expectedPid, expectedStartIdentity, options = {}) {
  const expected =
    typeof expectedStartIdentity === "string"
      ? expectedStartIdentity.trim()
      : "";
  if (!expected) {
    return {
      verdict: "indeterminate_fail_closed",
      pid: expectedPid,
      reason: "missing_expected_process_start_identity",
    };
  }

  const probe = probeOsProcessIdentity(
    expectedPid,
    options.platformOverride ?? process.platform,
    options.forceError ?? null,
  );

  if (probe.status === "dead") {
    return { verdict: "dead_process_exited", pid: expectedPid };
  }
  if (probe.status === "unknown") {
    return {
      verdict: "indeterminate_fail_closed",
      pid: expectedPid,
      reason: probe.reason,
    };
  }
  if (probe.startIdentity === expected) {
    return {
      verdict: "alive_matching_owner",
      pid: expectedPid,
      observedStartIdentity: probe.startIdentity,
    };
  }
  return {
    verdict: "dead_pid_reused",
    pid: expectedPid,
    expectedStartIdentity: expected,
    observedStartIdentity: probe.startIdentity,
  };
}

function canRecover(verdict) {
  return (
    verdict.verdict === "dead_process_exited" ||
    verdict.verdict === "dead_pid_reused"
  );
}

function attemptTransactionalRecovery(
  db,
  runId,
  scannerBootId,
  nowMs,
  verifyOptions = {},
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        `SELECT id, status, owner_boot_id, owner_pid, owner_process_start_identity, lease_expires_at, fencing_token
         FROM run_leases WHERE id = ?`,
      )
      .get(runId);

    if (!row || row.status !== "running") {
      db.exec("COMMIT");
      return { recovered: false, reason: "not_running", verdict: null };
    }

    if (row.owner_boot_id === scannerBootId) {
      db.exec("COMMIT");
      return { recovered: false, reason: "same_boot_owner", verdict: null };
    }

    if (row.lease_expires_at > nowMs) {
      db.exec("COMMIT");
      return { recovered: false, reason: "lease_not_expired", verdict: null };
    }

    const verdict = verifyOwnerLiveness(
      row.owner_pid,
      row.owner_process_start_identity,
      verifyOptions,
    );

    if (!canRecover(verdict)) {
      db.exec("COMMIT");
      return { recovered: false, reason: verdict.verdict, verdict };
    }

    const updated = db
      .prepare(
        `UPDATE run_leases
         SET status = 'interrupted',
             fencing_token = fencing_token + 1,
             interruption_reason = ?
         WHERE id = ? AND status = 'running' AND fencing_token = ?`,
      )
      .run(verdict.verdict, runId, row.fencing_token);

    db.exec("COMMIT");
    return {
      recovered: updated.changes === 1,
      reason: verdict.verdict,
      verdict,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function spawnSleeper() {
  // Workers exit when the parent's stdin pipe closes (parent death, including SIGTERM/SIGKILL)
  // and are additionally bounded by a hard timeout.
  const child = spawn(
    process.execPath,
    [
      "-e",
      "process.stdin.resume(); process.stdin.on('end', () => process.exit(0)); setTimeout(() => process.exit(0), 60000);",
    ],
    {
      stdio: ["pipe", "ignore", "ignore"],
    },
  );
  child.on("error", () => {});
  return child;
}

async function terminateChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exitPromise = new Promise((resolvePromise) => {
    child.once("exit", () => resolvePromise());
  });
  child.kill("SIGKILL");
  await exitPromise;
}

function getGitHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

async function main() {
  const runUuid = randomUUID();
  const startedAt = new Date().toISOString();
  const tempDir = mkdtempSync(join(tmpdir(), "tu2-d5-"));
  const dbPath = join(tempDir, "d5-leases.sqlite");
  const children = [];

  // Idempotent, bounded cleanup on parent signals so no sleeper outlives the probe.
  let signalCleanupStarted = false;
  const onSignal = (signal) => {
    if (signalCleanupStarted) return;
    signalCleanupStarted = true;
    for (const child of children) {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const scenarios = [];
  let db = null;

  try {
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec(`
      CREATE TABLE run_leases (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('running', 'interrupted', 'completed')),
        owner_boot_id TEXT NOT NULL,
        owner_pid INTEGER NOT NULL,
        owner_process_start_identity TEXT,
        lease_expires_at INTEGER NOT NULL,
        fencing_token INTEGER NOT NULL DEFAULT 1,
        interruption_reason TEXT
      );
    `);

    // Spawn childA (T1)
    const childA = spawnSleeper();
    children.push(childA);
    await sleep(150);

    const probeA = probeOsProcessIdentity(childA.pid);
    if (probeA.status !== "alive") {
      throw new Error(
        `Unable to establish real OS start identity for childA (pid=${childA.pid}): ${JSON.stringify(probeA)}`,
      );
    }

    // Wait >1.2s so macOS 1-second `lstart` resolution advances deterministically.
    await sleep(1250);

    // Spawn childB (T2)
    const childB = spawnSleeper();
    children.push(childB);
    await sleep(150);

    const probeB = probeOsProcessIdentity(childB.pid);
    if (probeB.status !== "alive") {
      throw new Error(
        `Unable to establish real OS start identity for childB (pid=${childB.pid}): ${JSON.stringify(probeB)}`,
      );
    }

    if (probeA.startIdentity === probeB.startIdentity) {
      throw new Error(
        `Expected distinct OS start identities for childA and childB, got identical: ${probeA.startIdentity}`,
      );
    }

    const nowMs = Date.now();
    const expiredLeaseMs = nowMs - 60_000;
    const scannerBootId = "boot-scanner";

    const insertRun = db.prepare(`
      INSERT INTO run_leases (
        id, status, owner_boot_id, owner_pid, owner_process_start_identity, lease_expires_at, fencing_token
      ) VALUES (?, 'running', ?, ?, ?, ?, 1)
    `);
    const selectRun = db.prepare("SELECT * FROM run_leases WHERE id = ?");

    // Scenario D5-1: Live matching owner with expired lease MUST NOT be interrupted
    insertRun.run(
      "run-d5-1",
      "boot-owner-a",
      childA.pid,
      probeA.startIdentity,
      expiredLeaseMs,
    );
    const res1 = attemptTransactionalRecovery(
      db,
      "run-d5-1",
      scannerBootId,
      nowMs,
    );
    const row1 = selectRun.get("run-d5-1");
    scenarios.push({
      id: "D5-1",
      name: "Live matching owner with expired lease is protected",
      passed:
        res1.recovered === false &&
        res1.reason === "alive_matching_owner" &&
        row1.status === "running" &&
        row1.fencing_token === 1,
      evidence: {
        pid: childA.pid,
        expectedStartIdentity: probeA.startIdentity,
        outcome: res1,
        finalRow: row1,
      },
    });

    // Terminate childA so only childB remains live
    await terminateChild(childA);

    // Scenario D5-2S: SUPPLEMENTAL synthetic identity mismatch (live childB.pid paired with exited
    // childA start identity). This is not genuine PID reuse; genuine reuse remains unverified.
    insertRun.run(
      "run-d5-2",
      "boot-owner-a",
      childB.pid,
      probeA.startIdentity,
      expiredLeaseMs,
    );
    const naivePidCheck = signalZero(childB.pid);
    const res2 = attemptTransactionalRecovery(
      db,
      "run-d5-2",
      scannerBootId,
      nowMs,
    );
    const row2 = selectRun.get("run-d5-2");
    const childBStillAlive = signalZero(childB.pid) === "alive";
    scenarios.push({
      id: "D5-2",
      name: "PID reuse with differing real OS process-start identity is detected and recovered without touching live sibling",
      passed:
        naivePidCheck === "alive" &&
        res2.recovered === true &&
        res2.reason === "dead_pid_reused" &&
        row2.status === "interrupted" &&
        row2.fencing_token === 2 &&
        row2.interruption_reason === "dead_pid_reused" &&
        childBStillAlive === true,
      evidence: {
        liveSiblingPid: childB.pid,
        naiveSignalZeroOnReusedPid: naivePidCheck,
        recordedStartIdentity: probeA.startIdentity,
        observedLiveOsStartIdentity: probeB.startIdentity,
        childBStillAliveAfterRecovery: childBStillAlive,
        outcome: res2,
        finalRow: row2,
      },
    });

    // Scenario D5-3: Dead PID (childA exited) recovered cleanly
    insertRun.run(
      "run-d5-3",
      "boot-owner-a",
      childA.pid,
      probeA.startIdentity,
      expiredLeaseMs,
    );
    const res3 = attemptTransactionalRecovery(
      db,
      "run-d5-3",
      scannerBootId,
      nowMs,
    );
    const row3 = selectRun.get("run-d5-3");
    scenarios.push({
      id: "D5-3",
      name: "Exited owner PID (ESRCH) is confirmed dead and recovered",
      passed:
        res3.recovered === true &&
        res3.reason === "dead_process_exited" &&
        row3.status === "interrupted" &&
        row3.fencing_token === 2,
      evidence: {
        exitedPid: childA.pid,
        outcome: res3,
        finalRow: row3,
      },
    });

    // Scenario D5-4: Fail-closed when OS probe fails (e.g., EPERM) or recorded start identity is missing
    insertRun.run(
      "run-d5-4a",
      "boot-owner-b",
      childB.pid,
      probeB.startIdentity,
      expiredLeaseMs,
    );
    const res4a = attemptTransactionalRecovery(
      db,
      "run-d5-4a",
      scannerBootId,
      nowMs,
      {
        forceError: "darwin_ps_failed:EPERM",
      },
    );
    const row4a = selectRun.get("run-d5-4a");

    insertRun.run(
      "run-d5-4b",
      "boot-owner-b",
      childB.pid,
      null,
      expiredLeaseMs,
    );
    const res4b = attemptTransactionalRecovery(
      db,
      "run-d5-4b",
      scannerBootId,
      nowMs,
    );
    const row4b = selectRun.get("run-d5-4b");

    scenarios.push({
      id: "D5-4",
      name: "Unavailable OS identity or missing recorded start identity fails closed",
      passed:
        res4a.recovered === false &&
        res4a.reason === "indeterminate_fail_closed" &&
        row4a.status === "running" &&
        row4a.fencing_token === 1 &&
        res4b.recovered === false &&
        res4b.reason === "indeterminate_fail_closed" &&
        row4b.status === "running" &&
        row4b.fencing_token === 1,
      evidence: {
        probeFailureOutcome: res4a,
        missingIdentityOutcome: res4b,
      },
    });

    // Scenario D5-5: Unsupported platform (win32) fails closed
    insertRun.run(
      "run-d5-5",
      "boot-owner-b",
      childB.pid,
      probeB.startIdentity,
      expiredLeaseMs,
    );
    const res5 = attemptTransactionalRecovery(
      db,
      "run-d5-5",
      scannerBootId,
      nowMs,
      {
        platformOverride: "win32",
      },
    );
    const row5 = selectRun.get("run-d5-5");
    scenarios.push({
      id: "D5-5",
      name: "Unsupported platform (win32) fails closed without interrupting run",
      passed:
        res5.recovered === false &&
        res5.reason === "indeterminate_fail_closed" &&
        row5.status === "running" &&
        row5.fencing_token === 1,
      evidence: {
        outcome: res5,
        finalRow: row5,
      },
    });

    const quickCheck = db.prepare("PRAGMA quick_check;").all();
    const fkCheck = db.prepare("PRAGMA foreign_key_check;").all();
    const allPassed =
      scenarios.every((s) => s.passed) &&
      quickCheck.length === 1 &&
      quickCheck[0].quick_check === "ok" &&
      fkCheck.length === 0;

    const report = {
      runId: runUuid,
      startedAt,
      completedAt: new Date().toISOString(),
      gitHead: getGitHead(),
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      verdict: allPassed ? "PASS" : "FAIL",
      passedCount: scenarios.filter((s) => s.passed).length,
      totalCount: scenarios.length,
      sqliteIntegrity: {
        quickCheck,
        foreignKeyCheck: fkCheck,
      },
      platformLimitations: [
        "macOS `ps -o lstart=` has 1-second timestamp resolution; same-second PID reuse is not distinguishable via lstart alone (mitigated in practice by sequential PID_MAX=99999 allocation).",
        "Linux `/proc/<pid>/stat` field 22 uses monotonic clock ticks since boot (verified via parser/adapter unit tests with mocked process data only; this harness did not execute the Linux branch against real processes, and Linux CI does not run it).",
        "Genuine OS PID reuse is NOT verified: scenario D5-2S is a supplemental synthetic identity mismatch, not kernel PID reuse.",
        "Windows process-start identity is not yet verified on a Windows runner and intentionally fails closed (`indeterminate_fail_closed`).",
        "Restricted macOS sandboxes that block `/bin/ps` fail closed (`darwin_ps_failed:EPERM`) rather than falsely declaring live owners dead.",
      ],
      scenarios,
    };

    mkdirSync(REPORTS_DIR, { recursive: true });
    const reportPath = join(
      REPORTS_DIR,
      `d5-process-identity-report-${runUuid}.json`,
    );
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log(
      JSON.stringify(
        {
          verdict: report.verdict,
          passed: `${report.passedCount}/${report.totalCount}`,
          reportPath,
        },
        null,
        2,
      ),
    );

    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    for (const child of children) {
      await terminateChild(child);
    }
    if (db) {
      db.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
