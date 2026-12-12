#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG = {
  leaseDurationMs: 600,
  heartbeatIntervalMs: 150,
  gracePeriodMs: 150,
  busyTimeoutMs: 2000,
  retryPolicy: {
    maxRetries: 5,
    backoffMs: 25,
  },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getProcessIdentity(label, overridePid = null, overrideStartId = null) {
  return {
    label,
    serverInstanceId: `${label}-${randomUUID().slice(0, 8)}`,
    pid: overridePid ?? process.pid,
    processStartIdentity:
      overrideStartId ??
      `${process.pid}-${Date.now()}-${randomUUID().slice(0, 6)}`,
    osBootId: os.hostname(),
  };
}

function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode = WAL;`);
  db.exec(`PRAGMA foreign_keys = ON;`);
  db.exec(`PRAGMA busy_timeout = ${CONFIG.busyTimeoutMs};`);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_leases (
      project_id TEXT PRIMARY KEY,
      owner_instance_id TEXT NOT NULL,
      owner_pid INTEGER NOT NULL,
      owner_process_start_identity TEXT NOT NULL,
      owner_os_boot_id TEXT NOT NULL,
      fencing_token INTEGER NOT NULL,
      heartbeat_at INTEGER NOT NULL,
      lease_expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS protected_writes (
      write_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      writer_instance_id TEXT NOT NULL,
      fencing_token INTEGER NOT NULL,
      payload TEXT NOT NULL,
      committed_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES project_leases(project_id)
    );

    CREATE TABLE IF NOT EXISTS lease_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      actor_instance_id TEXT NOT NULL,
      actor_pid INTEGER NOT NULL,
      actor_process_start_identity TEXT NOT NULL,
      fencing_token INTEGER,
      outcome TEXT NOT NULL,
      details TEXT,
      created_at INTEGER NOT NULL
    );
  `);
}

function logEvent(
  db,
  projectId,
  eventType,
  actor,
  fencingToken,
  outcome,
  details = null,
) {
  const stmt = db.prepare(`
    INSERT INTO lease_events (
      project_id, event_type, actor_instance_id, actor_pid,
      actor_process_start_identity, fencing_token, outcome, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    projectId,
    eventType,
    actor.serverInstanceId,
    actor.pid,
    actor.processStartIdentity,
    fencingToken ?? null,
    outcome,
    details ? JSON.stringify(details) : null,
    Date.now(),
  );
}

function acquireLease(db, projectId, actor) {
  const now = Date.now();
  const expiresAt = now + CONFIG.leaseDurationMs;

  db.exec("BEGIN IMMEDIATE;");
  try {
    const current = db
      .prepare("SELECT * FROM project_leases WHERE project_id = ?")
      .get(projectId);

    if (!current) {
      const token = 1;
      db.prepare(
        `
        INSERT INTO project_leases (
          project_id, owner_instance_id, owner_pid, owner_process_start_identity,
          owner_os_boot_id, fencing_token, heartbeat_at, lease_expires_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        projectId,
        actor.serverInstanceId,
        actor.pid,
        actor.processStartIdentity,
        actor.osBootId,
        token,
        now,
        expiresAt,
        now,
      );
      logEvent(db, projectId, "ACQUIRE", actor, token, "ACQUIRE_SUCCESS", {
        initial: true,
      });
      db.exec("COMMIT;");
      return { ok: true, fencingToken: token, acquiredAt: now, expiresAt };
    }

    const effectiveExpiry = current.lease_expires_at + CONFIG.gracePeriodMs;
    const isExpired = now > effectiveExpiry;
    const isSameOwner = current.owner_instance_id === actor.serverInstanceId;

    if (!isExpired && !isSameOwner) {
      logEvent(
        db,
        projectId,
        "ACQUIRE",
        actor,
        current.fencing_token,
        "ACQUIRE_DENIED",
        {
          reason: "LEASE_ACTIVE",
          currentOwner: current.owner_instance_id,
          now,
          effectiveExpiry,
        },
      );
      db.exec("COMMIT;");
      return {
        ok: false,
        reason: "LEASE_ACTIVE",
        currentToken: current.fencing_token,
      };
    }

    const nextToken = current.fencing_token + 1;
    const res = db
      .prepare(
        `
      UPDATE project_leases
      SET owner_instance_id = ?,
          owner_pid = ?,
          owner_process_start_identity = ?,
          owner_os_boot_id = ?,
          fencing_token = ?,
          heartbeat_at = ?,
          lease_expires_at = ?,
          updated_at = ?
      WHERE project_id = ?
        AND owner_instance_id = ?
        AND fencing_token = ?
        AND lease_expires_at = ?
    `,
      )
      .run(
        actor.serverInstanceId,
        actor.pid,
        actor.processStartIdentity,
        actor.osBootId,
        nextToken,
        now,
        expiresAt,
        now,
        projectId,
        current.owner_instance_id,
        current.fencing_token,
        current.lease_expires_at,
      );

    if (res.changes !== 1) {
      db.exec("ROLLBACK;");
      return { ok: false, reason: "CAS_CONFLICT" };
    }

    logEvent(db, projectId, "ACQUIRE", actor, nextToken, "ACQUIRE_SUCCESS", {
      previousOwner: current.owner_instance_id,
      previousToken: current.fencing_token,
      isExpired,
    });
    db.exec("COMMIT;");
    return { ok: true, fencingToken: nextToken, acquiredAt: now, expiresAt };
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {}
    return { ok: false, reason: "ERROR", error: err.message };
  }
}

function renewHeartbeat(db, projectId, actor, expectedToken) {
  const now = Date.now();
  const expiresAt = now + CONFIG.leaseDurationMs;

  db.exec("BEGIN IMMEDIATE;");
  try {
    const current = db
      .prepare("SELECT * FROM project_leases WHERE project_id = ?")
      .get(projectId);
    if (
      !current ||
      current.owner_instance_id !== actor.serverInstanceId ||
      current.fencing_token !== expectedToken
    ) {
      logEvent(
        db,
        projectId,
        "HEARTBEAT",
        actor,
        expectedToken,
        "HEARTBEAT_DENIED",
        {
          reason: "STALE_OWNER",
          actualOwner: current?.owner_instance_id ?? null,
          actualToken: current?.fencing_token ?? null,
        },
      );
      db.exec("COMMIT;");
      return { ok: false, reason: "STALE_OWNER" };
    }

    const res = db
      .prepare(
        `
      UPDATE project_leases
      SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
      WHERE project_id = ? AND owner_instance_id = ? AND fencing_token = ?
    `,
      )
      .run(
        now,
        expiresAt,
        now,
        projectId,
        actor.serverInstanceId,
        expectedToken,
      );

    if (res.changes !== 1) {
      db.exec("ROLLBACK;");
      return { ok: false, reason: "CAS_CONFLICT" };
    }

    logEvent(db, projectId, "HEARTBEAT", actor, expectedToken, "HEARTBEAT_OK", {
      expiresAt,
    });
    db.exec("COMMIT;");
    return { ok: true, expiresAt };
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {}
    return { ok: false, reason: "ERROR", error: err.message };
  }
}

function protectedWrite(db, projectId, actor, expectedToken, payload) {
  const now = Date.now();
  const writeId = `w-${randomUUID().slice(0, 8)}`;

  db.exec("BEGIN IMMEDIATE;");
  try {
    const current = db
      .prepare("SELECT * FROM project_leases WHERE project_id = ?")
      .get(projectId);
    if (
      !current ||
      current.owner_instance_id !== actor.serverInstanceId ||
      current.fencing_token !== expectedToken
    ) {
      db.exec("ROLLBACK;");
      logEvent(db, projectId, "WRITE", actor, expectedToken, "WRITE_DENIED", {
        reason: "STALE_OWNER",
        actualOwner: current?.owner_instance_id ?? null,
        actualToken: current?.fencing_token ?? null,
        payload,
      });
      return { ok: false, reason: "STALE_OWNER" };
    }

    const effectiveExpiry = current.lease_expires_at + CONFIG.gracePeriodMs;
    if (now > effectiveExpiry) {
      db.exec("ROLLBACK;");
      logEvent(db, projectId, "WRITE", actor, expectedToken, "WRITE_DENIED", {
        reason: "LEASE_EXPIRED",
        now,
        effectiveExpiry,
        payload,
      });
      return { ok: false, reason: "LEASE_EXPIRED" };
    }

    db.prepare(
      `
      INSERT INTO protected_writes (write_id, project_id, writer_instance_id, fencing_token, payload, committed_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    ).run(
      writeId,
      projectId,
      actor.serverInstanceId,
      expectedToken,
      payload,
      now,
    );

    logEvent(db, projectId, "WRITE", actor, expectedToken, "WRITE_OK", {
      writeId,
      payload,
    });
    db.exec("COMMIT;");
    return { ok: true, writeId, fencingToken: expectedToken, committedAt: now };
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {}
    return { ok: false, reason: "ERROR", error: err.message };
  }
}

function holdLock(db, durationMs) {
  db.exec("BEGIN IMMEDIATE;");
  const start = Date.now();
  while (Date.now() - start < durationMs) {
    // busy wait to hold SQLite write lock
  }
  db.exec("COMMIT;");
  return { ok: true, heldMs: Date.now() - start };
}

// ============================================================================
// WORKER MODE (Child Process)
// ============================================================================
if (process.argv.includes("--worker")) {
  const dbPath = process.argv[process.argv.indexOf("--db") + 1];
  const label = process.argv[process.argv.indexOf("--label") + 1];
  const overridePidIdx = process.argv.indexOf("--override-pid");
  const overridePid =
    overridePidIdx !== -1 ? Number(process.argv[overridePidIdx + 1]) : null;
  const overrideStartIdx = process.argv.indexOf("--override-start");
  const overrideStart =
    overrideStartIdx !== -1 ? process.argv[overrideStartIdx + 1] : null;

  const actor = getProcessIdentity(label, overridePid, overrideStart);
  const db = openDb(dbPath);
  let heartbeatTimer = null;

  process.on("message", async (msg) => {
    try {
      if (msg.cmd === "IDENTITY") {
        process.send({ id: msg.id, result: actor });
      } else if (msg.cmd === "ACQUIRE") {
        const result = acquireLease(db, msg.projectId, actor);
        process.send({ id: msg.id, result });
      } else if (msg.cmd === "HEARTBEAT") {
        const result = renewHeartbeat(db, msg.projectId, actor, msg.token);
        process.send({ id: msg.id, result });
      } else if (msg.cmd === "START_HEARTBEAT") {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => {
          renewHeartbeat(db, msg.projectId, actor, msg.token);
        }, CONFIG.heartbeatIntervalMs);
        process.send({ id: msg.id, result: { ok: true } });
      } else if (msg.cmd === "STOP_HEARTBEAT") {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        process.send({ id: msg.id, result: { ok: true } });
      } else if (msg.cmd === "WRITE") {
        const result = protectedWrite(
          db,
          msg.projectId,
          actor,
          msg.token,
          msg.payload,
        );
        process.send({ id: msg.id, result });
      } else if (msg.cmd === "HOLD_LOCK") {
        const result = holdLock(db, msg.durationMs);
        process.send({ id: msg.id, result });
      } else if (msg.cmd === "PING") {
        process.send({ id: msg.id, result: { alive: true, pid: process.pid } });
      } else if (msg.cmd === "EXIT") {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        db.close();
        process.send({ id: msg.id, result: { exited: true } });
        process.exit(0);
      }
    } catch (err) {
      process.send({ id: msg.id, error: err.message });
    }
  });
} else {
  // ============================================================================
  // COORDINATOR MODE
  // ============================================================================
  runCoordinator().catch((err) => {
    console.error("Fatal harness error:", err);
    process.exit(1);
  });
}

function spawnWorker(dbPath, label, extraArgs = []) {
  const child = fork(
    __filename,
    ["--worker", "--db", dbPath, "--label", label, ...extraArgs],
    {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  let msgCounter = 0;
  const pending = new Map();

  child.on("message", (msg) => {
    const resolver = pending.get(msg.id);
    if (resolver) {
      pending.delete(msg.id);
      if (msg.error) resolver.reject(new Error(msg.error));
      else resolver.resolve(msg.result);
    }
  });

  function call(cmd, payload = {}) {
    return new Promise((resolve, reject) => {
      const id = ++msgCounter;
      pending.set(id, { resolve, reject });
      child.send({ id, cmd, ...payload });
    });
  }

  return { child, call };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function verifyDbIntegrity(db) {
  const quickCheck = db.prepare("PRAGMA quick_check;").all();
  assert(
    quickCheck.length === 1 && quickCheck[0].quick_check === "ok",
    `PRAGMA quick_check failed: ${JSON.stringify(quickCheck)}`,
  );
  const fkCheck = db.prepare("PRAGMA foreign_key_check;").all();
  assert(
    fkCheck.length === 0,
    `PRAGMA foreign_key_check failed: ${JSON.stringify(fkCheck)}`,
  );
}

async function runCoordinator() {
  const dbPath = path.join(os.tmpdir(), `tu2-phase-d-${Date.now()}.sqlite`);
  const db = openDb(dbPath);
  initSchema(db);

  const report = {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.release()}`,
    dbPath,
    config: CONFIG,
    scenarios: {},
    verdict: "PASS",
  };

  try {
    // D1 — Acquisition concurrente initiale
    {
      const projectId = "proj-d1";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const [resA, resB] = await Promise.all([
        wA.call("ACQUIRE", { projectId }),
        wB.call("ACQUIRE", { projectId }),
      ]);
      const successes = [resA, resB].filter((r) => r.ok);
      assert(
        successes.length === 1,
        `D1: expected 1 winner, got ${successes.length}`,
      );
      assert(
        successes[0].fencingToken === 1,
        `D1: expected token 1, got ${successes[0].fencingToken}`,
      );
      await wA.call("EXIT");
      await wB.call("EXIT");
      report.scenarios.D1 = { status: "PASS", resA, resB };
    }

    // D2 — Propriétaire actif
    {
      const projectId = "proj-d2";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok && acqB.fencingToken === 1, "D2: B should acquire");
      await wB.call("START_HEARTBEAT", { projectId, token: acqB.fencingToken });
      await sleep(200);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        !acqA.ok && acqA.reason === "LEASE_ACTIVE",
        `D2: A should be denied, got ${JSON.stringify(acqA)}`,
      );
      await wB.call("STOP_HEARTBEAT");
      await wA.call("EXIT");
      await wB.call("EXIT");
      report.scenarios.D2 = { status: "PASS", acqB, acqA };
    }

    // D3 — Ancien serveur vivant après expiration
    {
      const projectId = "proj-d3";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok && acqB.fencingToken === 1, "D3: B should acquire");

      // Wait for lease + grace expiration while B stays alive
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);

      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        `D3: A should acquire token 2, got ${JSON.stringify(acqA)}`,
      );

      const pingB = await wB.call("PING");
      assert(pingB.alive, "D3: B must still be alive");

      const writeB = await wB.call("WRITE", {
        projectId,
        token: acqB.fencingToken,
        payload: "stale-d3",
      });
      assert(
        !writeB.ok && writeB.reason === "STALE_OWNER",
        `D3: B write must fail with STALE_OWNER, got ${JSON.stringify(writeB)}`,
      );

      const hbB = await wB.call("HEARTBEAT", {
        projectId,
        token: acqB.fencingToken,
      });
      assert(
        !hbB.ok && hbB.reason === "STALE_OWNER",
        `D3: B heartbeat must fail with STALE_OWNER, got ${JSON.stringify(hbB)}`,
      );

      const writeA = await wA.call("WRITE", {
        projectId,
        token: acqA.fencingToken,
        payload: "valid-d3",
      });
      assert(
        writeA.ok,
        `D3: A write must succeed, got ${JSON.stringify(writeA)}`,
      );

      await wA.call("EXIT");
      await wB.call("EXIT");
      report.scenarios.D3 = {
        status: "PASS",
        acqB,
        acqA,
        pingB,
        writeB,
        hbB,
        writeA,
      };
    }

    // D4 — Écriture tardive de l'ancien propriétaire
    {
      const projectId = "proj-d4";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const acqB = await wB.call("ACQUIRE", { projectId });
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(acqA.ok && acqA.fencingToken === 2, "D4: A should acquire");

      const lateWrites = [];
      for (let i = 0; i < 3; i++) {
        const res = await wB.call("WRITE", {
          projectId,
          token: acqB.fencingToken,
          payload: `late-${i}`,
        });
        assert(
          !res.ok && res.reason === "STALE_OWNER",
          `D4: late write ${i} must be rejected`,
        );
        lateWrites.push(res);
      }

      const rows = db
        .prepare("SELECT * FROM protected_writes WHERE project_id = ?")
        .all(projectId);
      assert(
        rows.length === 0,
        `D4: expected 0 protected_writes, got ${rows.length}`,
      );

      await wA.call("EXIT");
      await wB.call("EXIT");
      report.scenarios.D4 = {
        status: "PASS",
        lateWrites,
        persistedCount: rows.length,
      };
    }

    // D5 — Heartbeat tardif de l'ancien propriétaire
    {
      const projectId = "proj-d5";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const acqB = await wB.call("ACQUIRE", { projectId });
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const acqA = await wA.call("ACQUIRE", { projectId });
      const leaseBefore = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);

      const lateHb = await wB.call("HEARTBEAT", {
        projectId,
        token: acqB.fencingToken,
      });
      assert(
        !lateHb.ok && lateHb.reason === "STALE_OWNER",
        "D5: late heartbeat must be rejected",
      );

      const leaseAfter = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);
      assert(
        leaseBefore.owner_instance_id === leaseAfter.owner_instance_id &&
          leaseBefore.fencing_token === leaseAfter.fencing_token,
        "D5: A lease must be unchanged",
      );

      await wA.call("EXIT");
      await wB.call("EXIT");
      report.scenarios.D5 = { status: "PASS", lateHb };
    }

    // D6 — Mort réelle du propriétaire
    {
      const projectId = "proj-d6";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D6: B should acquire");

      wB.child.kill("SIGKILL");
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);

      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "D6: A should recover project",
      );
      const writeA = await wA.call("WRITE", {
        projectId,
        token: acqA.fencingToken,
        payload: "after-kill",
      });
      assert(writeA.ok, "D6: A write should succeed");

      await wA.call("EXIT");
      report.scenarios.D6 = { status: "PASS", acqB, acqA, writeA };
    }

    // D7 — Deux récupérations concurrentes
    {
      const projectId = "proj-d7";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const wC = spawnWorker(dbPath, "C");
      const acqB = await wB.call("ACQUIRE", { projectId });
      wB.child.kill("SIGKILL");
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);

      const [resA, resC] = await Promise.all([
        wA.call("ACQUIRE", { projectId }),
        wC.call("ACQUIRE", { projectId }),
      ]);
      const winners = [resA, resC].filter((r) => r.ok);
      assert(
        winners.length === 1,
        `D7: expected 1 winner, got ${winners.length}`,
      );
      assert(winners[0].fencingToken === 2, "D7: winner token must be 2");

      await wA.call("EXIT");
      await wC.call("EXIT");
      report.scenarios.D7 = { status: "PASS", resA, resC };
    }

    // D8 — Course entre écriture et reprise
    {
      const runs = [];
      for (let i = 0; i < 5; i++) {
        const projectId = `proj-d8-${i}`;
        const wA = spawnWorker(dbPath, "A");
        const wB = spawnWorker(dbPath, "B");
        const acqB = await wB.call("ACQUIRE", { projectId });
        await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 50);

        const [writeB, acqA] = await Promise.all([
          wB.call("WRITE", {
            projectId,
            token: acqB.fencingToken,
            payload: `race-${i}`,
          }),
          wA.call("ACQUIRE", { projectId }),
        ]);

        // Verify commit order
        const events = db
          .prepare(
            "SELECT event_type, actor_instance_id, fencing_token, outcome, created_at FROM lease_events WHERE project_id = ? ORDER BY event_id ASC",
          )
          .all(projectId);
        const writes = db
          .prepare("SELECT * FROM protected_writes WHERE project_id = ?")
          .all(projectId);

        if (writeB.ok) {
          assert(writes.length === 1, `D8-${i}: writeB ok so 1 row expected`);
        } else {
          assert(
            writes.length === 0,
            `D8-${i}: writeB rejected so 0 rows expected`,
          );
        }

        await wA.call("EXIT");
        await wB.call("EXIT");
        runs.push({
          iteration: i,
          writeB,
          acqA,
          persistedWrites: writes.length,
          eventCount: events.length,
        });
      }
      report.scenarios.D8 = { status: "PASS", runs };
    }

    // D9 — Heartbeat retardé par contention SQLite
    {
      const projectId = "proj-d9";
      const wA = spawnWorker(dbPath, "A");
      const wB = spawnWorker(dbPath, "B");
      const wBlocker = spawnWorker(dbPath, "Blocker");

      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D9: B should acquire");

      // Blocker holds SQLite write lock for 250ms (< leaseDurationMs + gracePeriodMs)
      const lockPromise = wBlocker.call("HOLD_LOCK", { durationMs: 250 });
      await sleep(30);
      const hbB = await wB.call("HEARTBEAT", {
        projectId,
        token: acqB.fencingToken,
      });
      await lockPromise;

      assert(
        hbB.ok,
        `D9: B heartbeat should succeed after contention, got ${JSON.stringify(hbB)}`,
      );
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        !acqA.ok && acqA.reason === "LEASE_ACTIVE",
        "D9: A must not prematurely take over",
      );

      await wA.call("EXIT");
      await wB.call("EXIT");
      await wBlocker.call("EXIT");
      report.scenarios.D9 = { status: "PASS", hbB, acqA };
    }

    // PID reuse simulation
    {
      const projectId = "proj-pid-reuse";
      const wB = spawnWorker(dbPath, "B", [
        "--override-pid",
        "99999",
        "--override-start",
        "start-gen-1",
      ]);
      const wA = spawnWorker(dbPath, "A", [
        "--override-pid",
        "99999",
        "--override-start",
        "start-gen-2",
      ]);
      const idB = await wB.call("IDENTITY");
      const idA = await wA.call("IDENTITY");
      assert(
        idB.pid === idA.pid &&
          idB.processStartIdentity !== idA.processStartIdentity,
        "PID reuse setup",
      );

      const acqB = await wB.call("ACQUIRE", { projectId });
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "PID reuse: A must acquire token 2",
      );

      const writeB = await wB.call("WRITE", {
        projectId,
        token: acqB.fencingToken,
        payload: "pid-reuse-stale",
      });
      assert(
        !writeB.ok && writeB.reason === "STALE_OWNER",
        "PID reuse: B must be rejected despite same PID",
      );

      await wA.call("EXIT");
      await wB.call("EXIT");
      report.scenarios.PID_REUSE = { status: "PASS", idB, idA, writeB };
    }

    verifyDbIntegrity(db);
    report.integrity = { quickCheck: "ok", foreignKeyCheck: "ok" };
    report.totalEvents = db
      .prepare("SELECT COUNT(*) as c FROM lease_events")
      .get().c;
    report.totalWrites = db
      .prepare("SELECT COUNT(*) as c FROM protected_writes")
      .get().c;

    const reportsDir = path.join(__dirname, "reports");
    fs.mkdirSync(reportsDir, { recursive: true });
    const reportJsonPath = path.join(reportsDir, "phase-d-real-report.json");
    fs.writeFileSync(reportJsonPath, JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify(
        {
          verdict: report.verdict,
          scenarios: Object.keys(report.scenarios),
          reportJsonPath,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
    for (const ext of ["", "-wal", "-shm"]) {
      try {
        fs.unlinkSync(dbPath + ext);
      } catch {}
    }
  }
}
