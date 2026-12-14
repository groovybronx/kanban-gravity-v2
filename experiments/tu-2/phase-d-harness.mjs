#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { fork, spawnSync } from "node:child_process";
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
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const LOCAL_FILESYSTEMS = new Set([
  "apfs",
  "hfs",
  "ext2",
  "ext3",
  "ext4",
  "xfs",
  "btrfs",
  "zfs",
  "tmpfs",
  "ntfs",
  "refs",
]);

const NETWORK_FILESYSTEMS = new Set([
  "nfs",
  "nfs4",
  "smbfs",
  "cifs",
  "smb3",
  "afpfs",
  "webdav",
  "fuse.sshfs",
  "fuse.rclone",
  "glusterfs",
  "ceph",
  "lustre",
]);

function normalizeRedactedPrefixes(prefixes) {
  const unique = new Set();
  for (const prefix of prefixes) {
    if (typeof prefix !== "string" || prefix.length === 0) continue;
    unique.add(prefix);
    if (os.platform() === "darwin" && prefix.startsWith("/private/")) {
      unique.add(prefix.slice("/private".length));
    }
    try {
      const real = fs.realpathSync(prefix);
      unique.add(real);
      if (os.platform() === "darwin" && real.startsWith("/private/")) {
        unique.add(real.slice("/private".length));
      }
    } catch {
      // Ignore unresolvable paths during redaction setup.
    }
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

function sanitizeString(value, prefixes) {
  let result = value;
  for (const prefix of prefixes) {
    if (result.includes(prefix)) {
      result = result.split(prefix).join("private-temp-root");
    }
  }
  return result;
}

function sanitizeReportData(value, prefixes) {
  if (typeof value === "string") {
    return sanitizeString(value, prefixes);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeReportData(item, prefixes));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = sanitizeReportData(val, prefixes);
    }
    return out;
  }
  return value;
}

function detectStorageInfo(targetPath) {
  const syncedHint =
    /(?:Mobile Documents|CloudStorage|Dropbox|OneDrive|Google Drive)/i.test(
      targetPath,
    );
  const currentPlatform = os.platform();

  if (currentPlatform === "darwin") {
    const dfRes = spawnSync("df", ["-P", targetPath], { encoding: "utf8" });
    const mountRes = spawnSync("mount", [], { encoding: "utf8" });
    if (dfRes.status === 0 && mountRes.status === 0) {
      const dfLines = dfRes.stdout.trim().split("\n");
      const dataLine = dfLines[dfLines.length - 1] ?? "";
      const parts = dataLine.trim().split(/\s+/);
      const mountPoint = parts.slice(5).join(" ");
      if (mountPoint) {
        const mountLine = mountRes.stdout
          .split("\n")
          .find((line) => line.includes(` on ${mountPoint} (`));
        const match = mountLine?.match(/\(([^)]+)\)\s*$/);
        if (match) {
          const tokens = match[1]
            .split(",")
            .map((t) => t.trim().toLowerCase())
            .filter(Boolean);
          const filesystem = tokens[0] ?? "unknown";
          const flags = new Set(tokens.slice(1));
          let storageType = "unknown";
          if (syncedHint) {
            storageType = "synced";
          } else if (NETWORK_FILESYSTEMS.has(filesystem)) {
            storageType = "network";
          } else if (flags.has("local") || LOCAL_FILESYSTEMS.has(filesystem)) {
            storageType = "local";
          }
          return {
            filesystem,
            storageType,
            detectionMethod: "df+mount",
          };
        }
      }
    }
    return {
      filesystem: "unknown",
      storageType: syncedHint ? "synced" : "unknown",
      detectionMethod: "df+mount-failed",
    };
  }

  if (currentPlatform === "linux") {
    const dfRes = spawnSync("df", ["-PT", targetPath], { encoding: "utf8" });
    if (dfRes.status === 0) {
      const dfLines = dfRes.stdout.trim().split("\n");
      const dataLine = dfLines[dfLines.length - 1] ?? "";
      const parts = dataLine.trim().split(/\s+/);
      const filesystem = (parts[1] ?? "unknown").toLowerCase();
      let storageType = "unknown";
      if (syncedHint) {
        storageType = "synced";
      } else if (NETWORK_FILESYSTEMS.has(filesystem)) {
        storageType = "network";
      } else if (LOCAL_FILESYSTEMS.has(filesystem)) {
        storageType = "local";
      }
      return {
        filesystem,
        storageType,
        detectionMethod: "df-PT",
      };
    }
    return {
      filesystem: "unknown",
      storageType: syncedHint ? "synced" : "unknown",
      detectionMethod: "df-PT-failed",
    };
  }

  return {
    filesystem: "unknown",
    storageType: syncedHint ? "synced" : "unknown",
    detectionMethod: "unsupported-platform",
  };
}

function getProcessIdentity(
  label,
  overridePid = null,
  overrideSyntheticStartId = null,
) {
  return {
    label,
    serverInstanceId: `${label}-${randomUUID().slice(0, 8)}`,
    pid: overridePid ?? process.pid,
    // Deliberately synthetic: this harness does not query the OS process start time.
    syntheticProcessStartIdentity:
      overrideSyntheticStartId ??
      `${process.pid}-${Date.now()}-${randomUUID().slice(0, 6)}`,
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
      owner_synthetic_process_start_identity TEXT NOT NULL,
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
      validated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES project_leases(project_id)
    );

    CREATE TABLE IF NOT EXISTS lease_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      actor_instance_id TEXT NOT NULL,
      actor_pid INTEGER NOT NULL,
      actor_synthetic_process_start_identity TEXT NOT NULL,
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
      actor_synthetic_process_start_identity, fencing_token, outcome, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    projectId,
    eventType,
    actor.serverInstanceId,
    actor.pid,
    actor.syntheticProcessStartIdentity,
    fencingToken ?? null,
    outcome,
    details ? JSON.stringify(details) : null,
    Date.now(),
  );
}

function acquireLease(db, projectId, actor, livenessObservation = null) {
  db.exec("BEGIN IMMEDIATE;");
  try {
    // Read the clock only after SQLite grants the write lock.
    const now = Date.now();
    const expiresAt = now + CONFIG.leaseDurationMs;
    const current = db
      .prepare("SELECT * FROM project_leases WHERE project_id = ?")
      .get(projectId);

    if (!current) {
      const token = 1;
      db.prepare(
        `
        INSERT INTO project_leases (
          project_id, owner_instance_id, owner_pid, owner_synthetic_process_start_identity,
          fencing_token, heartbeat_at, lease_expires_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        projectId,
        actor.serverInstanceId,
        actor.pid,
        actor.syntheticProcessStartIdentity,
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

    const isSameOwner = current.owner_instance_id === actor.serverInstanceId;
    if (isSameOwner) {
      const wasExpired = now > current.lease_expires_at + CONFIG.gracePeriodMs;
      const res = db
        .prepare(
          `
          UPDATE project_leases
          SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
          WHERE project_id = ?
            AND owner_instance_id = ?
            AND fencing_token = ?
        `,
        )
        .run(
          now,
          expiresAt,
          now,
          projectId,
          actor.serverInstanceId,
          current.fencing_token,
        );
      if (res.changes !== 1) {
        db.exec("ROLLBACK;");
        return { ok: false, reason: "CAS_CONFLICT" };
      }
      logEvent(
        db,
        projectId,
        "ACQUIRE",
        actor,
        current.fencing_token,
        "ACQUIRE_SUCCESS",
        {
          reused: true,
          renewed: true,
          wasExpired,
        },
      );
      db.exec("COMMIT;");
      return {
        ok: true,
        fencingToken: current.fencing_token,
        reused: true,
        renewed: true,
        wasExpired,
        acquiredAt: now,
        expiresAt,
      };
    }

    const observationMatches =
      livenessObservation &&
      livenessObservation.ownerInstanceId === current.owner_instance_id &&
      livenessObservation.fencingToken === current.fencing_token &&
      livenessObservation.heartbeatAt === current.heartbeat_at;
    if (!observationMatches) {
      logEvent(
        db,
        projectId,
        "ACQUIRE",
        actor,
        current.fencing_token,
        "ACQUIRE_DENIED",
        {
          reason: "LIVENESS_OBSERVATION_STALE_OR_UNKNOWN",
          observedOwner: livenessObservation?.ownerInstanceId ?? null,
          currentOwner: current.owner_instance_id,
        },
      );
      db.exec("COMMIT;");
      return { ok: false, reason: "LIVENESS_OBSERVATION_STALE_OR_UNKNOWN" };
    }
    if (livenessObservation.state === "alive") {
      logEvent(
        db,
        projectId,
        "ACQUIRE",
        actor,
        current.fencing_token,
        "ACQUIRE_DENIED",
        {
          reason: "OWNER_ALIVE",
          currentOwner: current.owner_instance_id,
          heartbeatAt: current.heartbeat_at,
        },
      );
      db.exec("COMMIT;");
      return {
        ok: false,
        reason: "OWNER_ALIVE",
        currentToken: current.fencing_token,
      };
    }
    if (livenessObservation.state !== "dead") {
      db.exec("COMMIT;");
      return { ok: false, reason: "OWNER_LIVENESS_UNKNOWN" };
    }

    const effectiveExpiry = current.lease_expires_at + CONFIG.gracePeriodMs;
    const isExpired = now > effectiveExpiry;

    if (!isExpired) {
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
          owner_synthetic_process_start_identity = ?,
          fencing_token = ?,
          heartbeat_at = ?,
          lease_expires_at = ?,
          updated_at = ?
      WHERE project_id = ?
        AND owner_instance_id = ?
        AND fencing_token = ?
        AND lease_expires_at = ?
        AND heartbeat_at = ?
    `,
      )
      .run(
        actor.serverInstanceId,
        actor.pid,
        actor.syntheticProcessStartIdentity,
        nextToken,
        now,
        expiresAt,
        now,
        projectId,
        current.owner_instance_id,
        current.fencing_token,
        current.lease_expires_at,
        current.heartbeat_at,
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
  db.exec("BEGIN IMMEDIATE;");
  try {
    // Read the clock only after SQLite grants the write lock.
    const now = Date.now();
    const expiresAt = now + CONFIG.leaseDurationMs;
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
  const writeId = `w-${randomUUID().slice(0, 8)}`;

  db.exec("BEGIN IMMEDIATE;");
  try {
    // Lease validity is evaluated against the time at which this transaction owns the lock.
    const now = Date.now();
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
      INSERT INTO protected_writes (write_id, project_id, writer_instance_id, fencing_token, payload, validated_at)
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
    return {
      ok: true,
      writeId,
      fencingToken: expectedToken,
      commitObservedAt: Date.now(),
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {}
    return { ok: false, reason: "ERROR", error: err.message };
  }
}

// ============================================================================
// WORKER MODE (Child Process)
// ============================================================================
function validateWorkerDatabasePath(rootPath, dbPath) {
  if (!rootPath || !dbPath) {
    throw new Error("Missing required --root or --db worker arguments");
  }
  const statRoot = fs.lstatSync(rootPath);
  const statDb = fs.lstatSync(dbPath);
  const realRoot = fs.realpathSync(rootPath);
  const realDb = fs.realpathSync(dbPath);
  if (
    !statRoot.isDirectory() ||
    statRoot.isSymbolicLink() ||
    !statDb.isFile() ||
    statDb.isSymbolicLink() ||
    path.dirname(realDb) !== realRoot ||
    realDb !== path.join(realRoot, "phase-d.sqlite")
  ) {
    throw new Error(
      `Refusing database path outside the private experiment root (root=${rootPath}, realRoot=${realRoot}, db=${dbPath}, realDb=${realDb})`,
    );
  }
  return { realRoot, realDb };
}

function runWorker() {
  let lastStage = "worker_boot";
  let db = null;
  let heartbeatTimer = null;
  let stagedTx = null;
  let fatalHandled = false;

  function safeSend(payload, onSent = null) {
    if (typeof process.send !== "function" || !process.connected) {
      if (typeof onSent === "function")
        onSent(new Error("IPC channel is not connected"));
      return false;
    }
    try {
      process.send(payload, (err) => {
        if (typeof onSent === "function") onSent(err ?? null);
      });
      return true;
    } catch (err) {
      if (typeof onSent === "function") onSent(err);
      return false;
    }
  }

  function cleanupResources() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (stagedTx && db) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error during teardown
      }
      stagedTx = null;
    }
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error during teardown
      }
      db = null;
    }
  }

  function handleFatal(kind, err) {
    if (fatalHandled) return;
    fatalHandled = true;
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : null;
    console.error(
      `[worker ${process.pid}] ${kind} at stage=${lastStage}: ${stack ?? message}`,
    );
    cleanupResources();
    const forceExitTimer = setTimeout(() => process.exit(1), 150);
    forceExitTimer.unref();
    safeSend(
      {
        event: "worker-error",
        kind,
        stage: lastStage,
        pid: process.pid,
        message,
        stack,
        at: new Date().toISOString(),
      },
      () => {
        clearTimeout(forceExitTimer);
        process.exit(1);
      },
    );
  }

  process.on("uncaughtException", (err) =>
    handleFatal("uncaughtException", err),
  );
  process.on("unhandledRejection", (reason) =>
    handleFatal("unhandledRejection", reason),
  );
  process.on("SIGTERM", () => {
    lastStage = "sigterm_cleanup";
    cleanupResources();
    process.exit(0);
  });

  const dbIdx = process.argv.indexOf("--db");
  const rootIdx = process.argv.indexOf("--root");
  const labelIdx = process.argv.indexOf("--label");
  const dbPath = dbIdx !== -1 ? process.argv[dbIdx + 1] : null;
  const rootPath = rootIdx !== -1 ? process.argv[rootIdx + 1] : null;
  const label = labelIdx !== -1 ? process.argv[labelIdx + 1] : "UNKNOWN";

  const { realDb } = validateWorkerDatabasePath(rootPath, dbPath);
  lastStage = "path_validated";

  const overridePidIdx = process.argv.indexOf("--override-pid");
  const overridePid =
    overridePidIdx !== -1 ? Number(process.argv[overridePidIdx + 1]) : null;
  const overrideSyntheticStartIdx = process.argv.indexOf(
    "--override-synthetic-start",
  );
  const overrideStart =
    overrideSyntheticStartIdx !== -1
      ? process.argv[overrideSyntheticStartIdx + 1]
      : null;

  const actor = getProcessIdentity(label, overridePid, overrideStart);
  db = openDb(realDb);
  lastStage = "sqlite_opened";

  if (typeof process.send !== "function" || !process.connected) {
    throw new Error("Worker started without an active IPC channel");
  }

  process.on("message", async (msg) => {
    if (!msg || typeof msg !== "object" || typeof msg.cmd !== "string") {
      safeSend({
        event: "protocol-error",
        reason: "INVALID_MESSAGE_ENVELOPE",
        pid: process.pid,
        at: new Date().toISOString(),
      });
      return;
    }
    if (!Number.isInteger(msg.id) || msg.id <= 0) {
      safeSend({
        event: "protocol-error",
        reason: "INVALID_REQUEST_ID",
        cmd: msg.cmd,
        rawId: msg.id ?? null,
        pid: process.pid,
        at: new Date().toISOString(),
      });
      return;
    }

    lastStage = `handling:${msg.cmd}`;
    try {
      if (msg.cmd === "IDENTITY") {
        safeSend({ id: msg.id, result: actor });
      } else if (msg.cmd === "ACQUIRE") {
        const result = acquireLease(
          db,
          msg.projectId,
          actor,
          msg.livenessObservation ?? null,
        );
        safeSend({ id: msg.id, result });
      } else if (msg.cmd === "HEARTBEAT") {
        const result = renewHeartbeat(db, msg.projectId, actor, msg.token);
        safeSend({ id: msg.id, result });
      } else if (msg.cmd === "START_HEARTBEAT") {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => {
          renewHeartbeat(db, msg.projectId, actor, msg.token);
        }, CONFIG.heartbeatIntervalMs);
        safeSend({ id: msg.id, result: { ok: true } });
      } else if (msg.cmd === "STOP_HEARTBEAT") {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        safeSend({ id: msg.id, result: { ok: true } });
      } else if (msg.cmd === "WRITE") {
        const result = protectedWrite(
          db,
          msg.projectId,
          actor,
          msg.token,
          msg.payload,
        );
        safeSend({ id: msg.id, result });
      } else if (msg.cmd === "STAGE_WRITE") {
        const writeId = `w-${randomUUID().slice(0, 8)}`;
        db.exec("BEGIN IMMEDIATE;");
        // Evaluate lease validity only after the staged transaction owns the write lock.
        const now = Date.now();
        const current = db
          .prepare("SELECT * FROM project_leases WHERE project_id = ?")
          .get(msg.projectId);
        if (
          !current ||
          current.owner_instance_id !== actor.serverInstanceId ||
          current.fencing_token !== msg.token ||
          now > current.lease_expires_at + CONFIG.gracePeriodMs
        ) {
          db.exec("ROLLBACK;");
          safeSend({
            id: msg.id,
            result: { ok: false, reason: "STALE_OR_EXPIRED" },
          });
          return;
        }
        db.prepare(
          `
          INSERT INTO protected_writes (write_id, project_id, writer_instance_id, fencing_token, payload, validated_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `,
        ).run(
          writeId,
          msg.projectId,
          actor.serverInstanceId,
          msg.token,
          msg.payload,
          now,
        );
        logEvent(db, msg.projectId, "WRITE", actor, msg.token, "WRITE_OK", {
          writeId,
          payload: msg.payload,
          staged: true,
        });
        stagedTx = { writeId, fencingToken: msg.token };
        safeSend({
          id: msg.id,
          result: { ok: true, staged: true, writeId },
        });
      } else if (msg.cmd === "COMMIT_STAGED") {
        if (!stagedTx) {
          safeSend({
            id: msg.id,
            result: { ok: false, reason: "NO_STAGED_TX" },
          });
          return;
        }
        db.exec("COMMIT;");
        const res = { ok: true, ...stagedTx, commitObservedAt: Date.now() };
        stagedTx = null;
        safeSend({ id: msg.id, result: res });
      } else if (msg.cmd === "HOLD_LOCK") {
        db.exec("BEGIN IMMEDIATE;");
        const lockHeldAt = Date.now();
        safeSend({ event: "lock-held", pid: process.pid, lockHeldAt });
        await new Promise((resolve) => setTimeout(resolve, msg.durationMs));
        db.exec("COMMIT;");
        safeSend({
          id: msg.id,
          result: { ok: true, heldMs: Date.now() - lockHeldAt },
        });
      } else if (msg.cmd === "WAIT") {
        const waitStartedAt = Date.now();
        safeSend({
          event: "wait-started",
          id: msg.id,
          pid: process.pid,
          waitStartedAt,
        });
        await sleep(Number(msg.durationMs) || 0);
        safeSend({
          id: msg.id,
          result: { ok: true, waitedMs: Date.now() - waitStartedAt },
        });
      } else if (msg.cmd === "PING") {
        safeSend({ id: msg.id, result: { alive: true, pid: process.pid } });
      } else if (msg.cmd === "EXIT") {
        lastStage = "exiting";
        cleanupResources();
        const forceExitTimer = setTimeout(() => process.exit(0), 150);
        forceExitTimer.unref();
        safeSend({ id: msg.id, result: { exited: true } }, () => {
          clearTimeout(forceExitTimer);
          process.exit(0);
        });
      } else {
        safeSend({ id: msg.id, error: `Unknown command: ${msg.cmd}` });
      }
    } catch (err) {
      safeSend({
        id: msg.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  lastStage = "ipc_registered";
  lastStage = "ready";
  safeSend({
    event: "READY",
    pid: process.pid,
    label,
    actor,
    stage: lastStage,
    at: new Date().toISOString(),
  });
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

function getScenarioEvents(db, projectId) {
  return db
    .prepare(
      `
    SELECT event_id, project_id, event_type, actor_instance_id, actor_pid,
           actor_synthetic_process_start_identity, fencing_token, outcome, details, created_at
    FROM lease_events
    WHERE project_id = ?
    ORDER BY event_id ASC
  `,
    )
    .all(projectId);
}

export function createWorkerManager({
  dbPath,
  tempRoot,
  rawTempRoot = null,
  db = null,
  knownWorkers = new Map(),
  workerScriptPath = __filename,
  defaultReadyTimeoutMs = 10000,
  defaultCallTimeoutMs = 15000,
  disconnectExitGraceMs = 250,
}) {
  const activeWorkers = new Set();
  const allWorkers = [];
  let workerSeq = 0;
  const redactedPrefixes = normalizeRedactedPrefixes([
    tempRoot,
    rawTempRoot,
    dbPath ? path.dirname(dbPath) : null,
  ]);

  function spawnWorker(label, extraArgs = [], options = {}) {
    const workerDbPath = options.dbPath ?? dbPath;
    const workerRootPath = options.rootPath ?? tempRoot;
    const spawnArgs = [
      "--worker",
      "--db",
      workerDbPath,
      "--root",
      workerRootPath,
      "--label",
      label,
      ...extraArgs,
    ];
    const sanitizedSpawnArgs = spawnArgs.map((arg) =>
      sanitizeString(arg, redactedPrefixes),
    );
    const createdMs = Date.now();
    let eventSeq = 0;
    let msgCounter = 0;
    const pending = new Map();
    const eventWaiters = new Map();
    const queuedEvents = new Map();

    const diagnostics = {
      workerId: `${label}-${++workerSeq}`,
      label,
      pid: null,
      spawnArgs: sanitizedSpawnArgs,
      createdAt: new Date(createdMs).toISOString(),
      spawnedAt: null,
      ipcOpenAt: null,
      readyAt: null,
      ipcClosedAt: null,
      disconnectedAt: null,
      exitedAt: null,
      closedAt: null,
      exitCode: null,
      signal: null,
      lastStage: "created",
      ready: false,
      disconnected: false,
      exited: false,
      stdout: "",
      stderr: "",
      uncaughtErrors: [],
      sendErrors: [],
      requests: [],
      timeline: [],
    };

    function recordEvent(type, details = {}) {
      diagnostics.timeline.push({
        seq: ++eventSeq,
        at: new Date().toISOString(),
        elapsedMs: Date.now() - createdMs,
        type,
        ...details,
      });
    }

    recordEvent("created", { label, spawnArgs: sanitizedSpawnArgs });

    const child = fork(workerScriptPath, spawnArgs, {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });

    let resolveReady;
    let rejectReady;
    let readySettled = false;
    let disconnectGraceTimer = null;
    let exitCloseGraceTimer = null;
    let terminalSettled = false;

    const readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    // Prevent unhandledRejection when a worker fails before any caller awaits waitUntilReady().
    readyPromise.catch(() => {});

    const readyTimeoutMs = options.readyTimeoutMs ?? defaultReadyTimeoutMs;
    const readyTimer = setTimeout(() => {
      if (!readySettled) {
        readySettled = true;
        recordEvent("ready_timeout", { timeoutMs: readyTimeoutMs });
        rejectReady(
          buildDiagnosticError(
            `Worker ${label} did not emit READY within ${readyTimeoutMs}ms`,
          ),
        );
      }
    }, readyTimeoutMs);
    readyTimer.unref();

    function buildDiagnosticError(prefix) {
      const parts = [prefix];
      if (diagnostics.pid !== null) parts.push(`pid=${diagnostics.pid}`);
      if (diagnostics.exited) {
        parts.push(`exitCode=${diagnostics.exitCode}`);
        parts.push(`signal=${diagnostics.signal}`);
      } else if (diagnostics.disconnected) {
        parts.push("ipc=disconnected");
      }
      parts.push(`lastStage=${diagnostics.lastStage}`);
      if (diagnostics.uncaughtErrors.length > 0) {
        const firstErr = diagnostics.uncaughtErrors[0];
        parts.push(`workerError=${firstErr.kind}:${firstErr.message}`);
      }
      const stderrSummary = diagnostics.stderr.trim();
      if (stderrSummary) {
        const clipped =
          stderrSummary.length > 600
            ? `${stderrSummary.slice(0, 600)}...`
            : stderrSummary;
        parts.push(`stderr=${clipped}`);
      }
      const err = new Error(parts.join(" | "));
      err.workerDiagnostics = {
        workerId: diagnostics.workerId,
        label: diagnostics.label,
        pid: diagnostics.pid,
        exitCode: diagnostics.exitCode,
        signal: diagnostics.signal,
        lastStage: diagnostics.lastStage,
        disconnected: diagnostics.disconnected,
        exited: diagnostics.exited,
        stderr: diagnostics.stderr,
        uncaughtErrors: diagnostics.uncaughtErrors,
      };
      return err;
    }

    function clearGraceTimers() {
      if (disconnectGraceTimer) {
        clearTimeout(disconnectGraceTimer);
        disconnectGraceTimer = null;
      }
      if (exitCloseGraceTimer) {
        clearTimeout(exitCloseGraceTimer);
        exitCloseGraceTimer = null;
      }
    }

    function settlePendingOnTermination(reasonLabel) {
      if (terminalSettled) return;
      terminalSettled = true;
      clearGraceTimers();
      clearTimeout(readyTimer);

      if (!readySettled) {
        readySettled = true;
        rejectReady(
          buildDiagnosticError(
            `Worker ${label} failed before READY (${reasonLabel})`,
          ),
        );
      }

      for (const [id, request] of pending) {
        clearTimeout(request.timer);
        const err = buildDiagnosticError(
          `Worker ${label} terminated before replying to ${request.cmd} (#${id}, ${reasonLabel})`,
        );
        request.record.status = "rejected_on_termination";
        request.record.completedAt = new Date().toISOString();
        request.record.error = err.message;
        recordEvent("request_rejected", {
          id,
          cmd: request.cmd,
          reason: reasonLabel,
          exitCode: diagnostics.exitCode,
          signal: diagnostics.signal,
        });
        pending.delete(id);
        request.reject(err);
      }

      for (const [eventName, waiter] of eventWaiters) {
        clearTimeout(waiter.timer);
        const err = buildDiagnosticError(
          `Worker ${label} terminated while waiting for event ${eventName} (${reasonLabel})`,
        );
        recordEvent("event_wait_rejected", { eventName, reason: reasonLabel });
        eventWaiters.delete(eventName);
        waiter.reject(err);
      }
    }

    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        diagnostics.stdout += text;
        recordEvent("stdout", { bytes: chunk.length });
      });
    }

    if (child.stderr) {
      child.stderr.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        diagnostics.stderr += text;
        recordEvent("stderr", { bytes: chunk.length });
      });
    }

    const worker = {
      label,
      workerId: diagnostics.workerId,
      child,
      identity: null,
      ready: false,
      disconnected: false,
      exited: false,
      diagnostics,
      waitUntilReady(timeoutMs = null) {
        if (worker.ready) return Promise.resolve(worker.identity);
        if (timeoutMs === null || timeoutMs === undefined) {
          return readyPromise;
        }
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(
              buildDiagnosticError(
                `Worker ${label} waitUntilReady timed out after ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
          timer.unref();
          readyPromise.then(
            (val) => {
              clearTimeout(timer);
              resolve(val);
            },
            (err) => {
              clearTimeout(timer);
              reject(err);
            },
          );
        });
      },
      async call(cmd, payload = {}, callOptions = {}) {
        if (!callOptions.skipReadyWait) {
          await worker.waitUntilReady(callOptions.readyTimeoutMs ?? null);
        }

        if (cmd === "ACQUIRE" && !payload.livenessObservation && db) {
          const current = db
            .prepare("SELECT * FROM project_leases WHERE project_id = ?")
            .get(payload.projectId);
          if (current) {
            const owner = knownWorkers.get(current.owner_instance_id);
            const state = !owner ? "unknown" : owner.exited ? "dead" : "alive";
            payload = {
              ...payload,
              livenessObservation: {
                state,
                ownerInstanceId: current.owner_instance_id,
                fencingToken: current.fencing_token,
                heartbeatAt: current.heartbeat_at,
              },
            };
          }
        }

        if (worker.exited || worker.disconnected || !child.connected) {
          const err = buildDiagnosticError(
            `Cannot send ${cmd} to Worker ${label}: IPC channel is closed`,
          );
          recordEvent("send_after_disconnect", { cmd, error: err.message });
          diagnostics.sendErrors.push({
            at: new Date().toISOString(),
            cmd,
            error: err.message,
          });
          throw err;
        }

        return new Promise((resolve, reject) => {
          const id = ++msgCounter;
          const timeoutMs = callOptions.timeoutMs ?? defaultCallTimeoutMs;
          const requestRecord = {
            id,
            cmd,
            sentAt: new Date().toISOString(),
            completedAt: null,
            status: "pending",
            error: null,
          };
          diagnostics.requests.push(requestRecord);
          recordEvent("request_sent", { id, cmd });

          const timer = setTimeout(() => {
            pending.delete(id);
            const err = buildDiagnosticError(
              `Worker ${label} request ${cmd} (#${id}) timed out after ${timeoutMs}ms`,
            );
            requestRecord.status = "timed_out";
            requestRecord.completedAt = new Date().toISOString();
            requestRecord.error = err.message;
            recordEvent("request_timeout", { id, cmd, timeoutMs });
            reject(err);
          }, timeoutMs);
          timer.unref();

          pending.set(id, {
            resolve,
            reject,
            timer,
            cmd,
            record: requestRecord,
          });
          try {
            child.send({ id, cmd, ...payload }, (err) => {
              if (err) {
                clearTimeout(timer);
                pending.delete(id);
                const sendErr = buildDiagnosticError(
                  `Worker ${label} child.send(${cmd} #${id}) failed: ${err.message}`,
                );
                requestRecord.status = "send_error";
                requestRecord.completedAt = new Date().toISOString();
                requestRecord.error = sendErr.message;
                diagnostics.sendErrors.push({
                  at: new Date().toISOString(),
                  id,
                  cmd,
                  error: err.message,
                });
                recordEvent("send_error", { id, cmd, error: err.message });
                reject(sendErr);
              }
            });
          } catch (err) {
            clearTimeout(timer);
            pending.delete(id);
            const message = err instanceof Error ? err.message : String(err);
            const sendErr = buildDiagnosticError(
              `Worker ${label} child.send(${cmd} #${id}) threw: ${message}`,
            );
            requestRecord.status = "send_error";
            requestRecord.completedAt = new Date().toISOString();
            requestRecord.error = sendErr.message;
            diagnostics.sendErrors.push({
              at: new Date().toISOString(),
              id,
              cmd,
              error: message,
            });
            recordEvent("send_error", { id, cmd, error: message });
            reject(sendErr);
          }
        });
      },
      waitForEvent(eventName, timeoutMs = 10000) {
        if (queuedEvents.has(eventName)) {
          const queued = queuedEvents.get(eventName);
          queuedEvents.delete(eventName);
          return Promise.resolve(queued);
        }
        if (worker.exited || worker.disconnected) {
          return Promise.reject(
            buildDiagnosticError(
              `Cannot wait for event ${eventName} on Worker ${label}: worker already terminated`,
            ),
          );
        }
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            eventWaiters.delete(eventName);
            recordEvent("event_wait_timeout", { eventName, timeoutMs });
            reject(
              buildDiagnosticError(
                `Worker ${label} event ${eventName} timed out after ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
          timer.unref();
          eventWaiters.set(eventName, {
            timer,
            resolve: (value) => {
              clearTimeout(timer);
              eventWaiters.delete(eventName);
              resolve(value);
            },
            reject,
          });
        });
      },
    };

    activeWorkers.add(worker);
    allWorkers.push(worker);

    child.on("spawn", () => {
      diagnostics.pid = child.pid ?? null;
      diagnostics.spawnedAt = new Date().toISOString();
      diagnostics.lastStage = "spawned";
      recordEvent("spawn", { pid: diagnostics.pid });
      if (child.connected) {
        diagnostics.ipcOpenAt = new Date().toISOString();
        recordEvent("ipc_open", { pid: diagnostics.pid });
      }
    });

    child.on("error", (err) => {
      recordEvent("child_error", { message: err.message });
      diagnostics.uncaughtErrors.push({
        at: new Date().toISOString(),
        kind: "child_process_error",
        stage: diagnostics.lastStage,
        message: err.message,
        stack: err.stack ?? null,
      });
      settlePendingOnTermination("child_error");
    });

    child.on("message", (msg) => {
      if (!msg || typeof msg !== "object") {
        recordEvent("message_received", { malformed: true });
        return;
      }

      if (msg.event === "READY") {
        worker.ready = true;
        diagnostics.ready = true;
        diagnostics.readyAt = new Date().toISOString();
        diagnostics.lastStage = msg.stage ?? "ready";
        if (msg.actor) {
          worker.identity = msg.actor;
          knownWorkers.set(msg.actor.serverInstanceId, worker);
        }
        recordEvent("ready", {
          pid: msg.pid ?? diagnostics.pid,
          stage: diagnostics.lastStage,
        });
        if (!readySettled) {
          readySettled = true;
          clearTimeout(readyTimer);
          resolveReady(worker.identity);
        }
        return;
      }

      if (msg.event === "worker-error") {
        diagnostics.lastStage = msg.stage ?? diagnostics.lastStage;
        diagnostics.uncaughtErrors.push({
          at: msg.at ?? new Date().toISOString(),
          kind: msg.kind ?? "worker-error",
          stage: msg.stage ?? diagnostics.lastStage,
          message: msg.message ?? "Unknown worker error",
          stack: msg.stack ?? null,
        });
        recordEvent("worker_error", {
          kind: msg.kind,
          stage: msg.stage,
          message: msg.message,
        });
        return;
      }

      if (msg.event) {
        recordEvent("event_received", { event: msg.event });
        const waiter = eventWaiters.get(msg.event);
        if (waiter) {
          waiter.resolve(msg);
        } else {
          queuedEvents.set(msg.event, msg);
        }
        return;
      }

      if (!Number.isInteger(msg.id) || msg.id <= 0) {
        recordEvent("unmatched_response", {
          rawId: msg.id ?? null,
          reason: "invalid_id",
        });
        return;
      }

      const request = pending.get(msg.id);
      if (!request) {
        recordEvent("unmatched_response", {
          id: msg.id,
          reason: "unknown_or_settled_id",
        });
        return;
      }

      pending.delete(msg.id);
      clearTimeout(request.timer);
      request.record.completedAt = new Date().toISOString();
      if (msg.error) {
        request.record.status = "error";
        request.record.error = msg.error;
        recordEvent("request_error", {
          id: msg.id,
          cmd: request.cmd,
          error: msg.error,
        });
        request.reject(new Error(msg.error));
      } else {
        request.record.status = "ok";
        recordEvent("request_response", { id: msg.id, cmd: request.cmd });
        if (request.cmd === "IDENTITY" && msg.result) {
          worker.identity = msg.result;
          knownWorkers.set(msg.result.serverInstanceId, worker);
        }
        request.resolve(msg.result);
      }
    });

    child.on("disconnect", () => {
      worker.disconnected = true;
      diagnostics.disconnected = true;
      const nowIso = new Date().toISOString();
      diagnostics.disconnectedAt = nowIso;
      diagnostics.ipcClosedAt = nowIso;
      recordEvent("ipc_disconnected", {
        exited: worker.exited,
        exitCode: diagnostics.exitCode,
        signal: diagnostics.signal,
      });
      if (worker.exited) {
        // Exit already observed; wait briefly for close/stderr flush if not yet settled.
        if (!terminalSettled && !exitCloseGraceTimer) {
          exitCloseGraceTimer = setTimeout(() => {
            settlePendingOnTermination("exit_after_disconnect");
          }, 100);
          exitCloseGraceTimer.unref();
        }
      } else if (!terminalSettled && !disconnectGraceTimer) {
        // Do not mask a subsequent exit event: allow a short bounded window for exit/close to arrive.
        disconnectGraceTimer = setTimeout(() => {
          settlePendingOnTermination("ipc_disconnected_process_alive");
        }, disconnectExitGraceMs);
        disconnectGraceTimer.unref();
      }
    });

    child.on("exit", (code, signal) => {
      worker.exited = true;
      diagnostics.exited = true;
      diagnostics.exitCode = code;
      diagnostics.signal = signal;
      diagnostics.exitedAt = new Date().toISOString();
      if (diagnostics.lastStage === "exiting") {
        diagnostics.lastStage = "exited";
      }
      activeWorkers.delete(worker);
      recordEvent("exit", { code, signal });
      if (disconnectGraceTimer) {
        clearTimeout(disconnectGraceTimer);
        disconnectGraceTimer = null;
      }
      // Allow stdio pipes to flush before settling pending requests on close, with a bounded fallback.
      if (!terminalSettled && !exitCloseGraceTimer) {
        exitCloseGraceTimer = setTimeout(() => {
          settlePendingOnTermination(`exit(code=${code},signal=${signal})`);
        }, 150);
        exitCloseGraceTimer.unref();
      }
    });

    child.on("close", (code, signal) => {
      diagnostics.closedAt = new Date().toISOString();
      if (diagnostics.exitCode === null) diagnostics.exitCode = code;
      if (diagnostics.signal === null) diagnostics.signal = signal;
      recordEvent("close", { code, signal });
      settlePendingOnTermination(
        `exit(code=${diagnostics.exitCode},signal=${diagnostics.signal})`,
      );
    });

    return worker;
  }

  async function waitForWorkerExit(worker, timeoutMs = 2000) {
    if (worker.exited || worker.child.exitCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref();
      worker.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async function terminateWorker(worker) {
    if (!worker) return;
    if (worker.exited || worker.child.exitCode !== null) return;
    if (worker.ready && !worker.disconnected && worker.child.connected) {
      try {
        await worker.call("EXIT", {}, { timeoutMs: 500, skipReadyWait: true });
      } catch {
        // Expected if worker exits or disconnects concurrently
      }
    }
    await waitForWorkerExit(worker, 500);
    if (!worker.exited && worker.child.exitCode === null) {
      try {
        worker.child.kill("SIGKILL");
      } catch {
        // Process may already have exited
      }
      await waitForWorkerExit(worker, 2000);
    }
    assert(
      worker.exited || worker.child.exitCode !== null,
      `Worker ${worker.label} did not exit`,
    );
  }

  function getDiagnostics() {
    return {
      totalSpawned: allWorkers.length,
      readyCount: allWorkers.filter((w) => w.diagnostics.ready).length,
      activeCount: activeWorkers.size,
      allWorkersReachedReady:
        allWorkers.length > 0 && allWorkers.every((w) => w.diagnostics.ready),
      workers: allWorkers.map((w) => w.diagnostics),
    };
  }

  return {
    activeWorkers,
    knownWorkers,
    allWorkers,
    spawnWorker,
    waitForWorkerExit,
    terminateWorker,
    getDiagnostics,
  };
}

async function runCoordinator() {
  const simulateFailure = process.argv.includes("--simulate-failure");
  const runId = randomUUID();
  const rawTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kg-tu2-phase-d-"));
  fs.chmodSync(rawTempRoot, 0o700);
  const tempRoot = fs.realpathSync(rawTempRoot);
  const dbPath = path.join(tempRoot, "phase-d.sqlite");
  const dbFd = fs.openSync(dbPath, "wx", 0o600);
  fs.closeSync(dbFd);
  const db = openDb(dbPath);
  initSchema(db);
  const sqliteVersion = db.prepare("SELECT sqlite_version() AS v").get().v;

  const workerManager = createWorkerManager({
    dbPath,
    tempRoot,
    rawTempRoot,
    db,
  });
  const redactedPrefixes = normalizeRedactedPrefixes([tempRoot, rawTempRoot]);
  const storageInfo = detectStorageInfo(tempRoot);
  const { activeWorkers, spawnWorker, waitForWorkerExit, terminateWorker } =
    workerManager;

  const revisionResult = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: path.resolve(__dirname, "../.."),
    encoding: "utf8",
  });
  const report = {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    sqliteVersion,
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    storage: storageInfo,
    dbRef: "private-temp-root/phase-d.sqlite",
    runId,
    invocation: {
      command: "node experiments/tu-2/phase-d-harness.mjs",
      arguments: process.argv.slice(2),
      sourceRevision:
        revisionResult.status === 0 ? revisionResult.stdout.trim() : null,
    },
    config: CONFIG,
    scenarios: {},
    verdict: "RUNNING",
    executionStatus: "RUNNING",
  };

  try {
    // Supplemental — Concurrent initial acquisition
    {
      const projectId = "proj-supplemental-initial-acquire";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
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
      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.SUPPLEMENTAL_INITIAL_ACQUIRE_RACE = {
        status: "PASS",
        identities: { A: idA, B: idB },
        resA,
        resB,
        events: getScenarioEvents(db, projectId),
      };
    }

    if (simulateFailure) {
      const wOrphan = spawnWorker("OrphanTest");
      await wOrphan.call("IDENTITY");
      throw new Error("SIMULATED_FAILURE_FOR_CLEANUP_TEST");
    }

    // D1 — Fresh heartbeat from a live owner
    {
      const projectId = "proj-d1";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok && acqB.fencingToken === 1, "D1: B should acquire");
      const initialLease = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);
      await wB.call("START_HEARTBEAT", { projectId, token: acqB.fencingToken });
      const waitDeadline = Date.now() + CONFIG.heartbeatIntervalMs * 3;
      let freshLease = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);
      while (
        freshLease.heartbeat_at <= initialLease.heartbeat_at &&
        Date.now() < waitDeadline
      ) {
        await sleep(20);
        freshLease = db
          .prepare("SELECT * FROM project_leases WHERE project_id = ?")
          .get(projectId);
      }
      const heartbeatAgeMs = Date.now() - freshLease.heartbeat_at;
      const heartbeatEvents = getScenarioEvents(db, projectId).filter(
        (e) => e.event_type === "HEARTBEAT" && e.outcome === "HEARTBEAT_OK",
      );
      assert(
        freshLease.heartbeat_at > initialLease.heartbeat_at,
        `D1: heartbeat loop must advance heartbeat_at (initial=${initialLease.heartbeat_at}, current=${freshLease.heartbeat_at})`,
      );
      assert(
        heartbeatEvents.length >= 1,
        `D1: expected at least 1 HEARTBEAT_OK event, got ${heartbeatEvents.length}`,
      );
      assert(
        heartbeatAgeMs <= CONFIG.heartbeatIntervalMs * 2,
        `D1: heartbeat must be fresh, age=${heartbeatAgeMs}ms`,
      );
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        !acqA.ok && acqA.reason === "OWNER_ALIVE",
        `D1: A must not recover a confirmed live owner, got ${JSON.stringify(acqA)}`,
      );
      await wB.call("STOP_HEARTBEAT");
      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.D1_LIVE_FRESH_HEARTBEAT = {
        status: "PASS",
        identities: { A: idA, B: idB },
        acqB,
        heartbeatAgeMs,
        acqA,
        events: getScenarioEvents(db, projectId),
      };
    }

    // D2 — Heartbeat delayed but still inside the grace period
    {
      const projectId = "proj-d2";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D2: B should acquire");
      await sleep(
        CONFIG.leaseDurationMs + Math.floor(CONFIG.gracePeriodMs / 3),
      );
      const lease = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);
      const heartbeatAgeMs = Date.now() - lease.heartbeat_at;
      assert(
        Date.now() > lease.lease_expires_at &&
          Date.now() <= lease.lease_expires_at + CONFIG.gracePeriodMs,
        `D2: delayed heartbeat must still be inside grace, age=${heartbeatAgeMs}ms`,
      );
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        !acqA.ok && acqA.reason === "OWNER_ALIVE",
        "D2: live owner must be retained inside grace",
      );
      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.D2_LIVE_OWNER_WITHIN_GRACE = {
        status: "PASS",
        identities: { A: idA, B: idB },
        acqB,
        acqA,
        heartbeatAgeMs,
        events: getScenarioEvents(db, projectId),
      };
    }

    // D3 — Dead-owner recovery after independently observed process exit
    {
      const projectId = "proj-d3";
      const wB = spawnWorker("B");
      const idB = await wB.call("IDENTITY");
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok && acqB.fencingToken === 1, "D3: B should acquire");
      wB.child.kill("SIGKILL");
      await waitForWorkerExit(wB);
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const wA = spawnWorker("A");
      const idA = await wA.call("IDENTITY");
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "D3: dead B lease should be recoverable",
      );
      const writeA = await wA.call("WRITE", {
        projectId,
        token: acqA.fencingToken,
        payload: "dead-owner-recovered",
      });
      assert(writeA.ok, "D3: replacement write should succeed");
      await terminateWorker(wA);
      report.scenarios.D3_DEAD_OWNER_RECOVERY = {
        status: "PASS",
        identities: { A: idA, B: idB },
        acqB,
        acqA,
        writeA,
        ownerExitObserved: wB.exited,
        events: getScenarioEvents(db, projectId),
      };
    }

    // D4 — Replacement process starts only after the previous owner exits
    {
      const projectId = "proj-d4";
      const wB = spawnWorker("B");
      const idB = await wB.call("IDENTITY");
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D4: B should acquire");
      wB.child.kill("SIGKILL");
      await waitForWorkerExit(wB);
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const wReplacement = spawnWorker("Replacement");
      const idReplacement = await wReplacement.call("IDENTITY");
      assert(
        idReplacement.serverInstanceId !== idB.serverInstanceId,
        "D4: replacement instance ID must be new",
      );
      const replacementAcquire = await wReplacement.call("ACQUIRE", {
        projectId,
      });
      assert(
        replacementAcquire.ok && replacementAcquire.fencingToken === 2,
        "D4: replacement should acquire token 2",
      );
      await terminateWorker(wReplacement);
      report.scenarios.D4_REPLACEMENT_AFTER_EXIT = {
        status: "PASS",
        previousOwner: idB,
        replacement: idReplacement,
        previousOwnerExitObserved: wB.exited,
        previousAcquire: acqB,
        replacementAcquire,
        events: getScenarioEvents(db, projectId),
      };
    }

    // D6 — Live sibling retained after TTL expiry
    {
      const projectId = "proj-d6";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(
        acqB.ok && acqB.fencingToken === 1,
        "Supplemental dead-owner recovery: B should acquire",
      );

      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const expiredLease = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);
      assert(
        Date.now() > expiredLease.lease_expires_at + CONFIG.gracePeriodMs,
        "D6: lease must be beyond grace",
      );

      const deniedWhileAlive = await wA.call("ACQUIRE", { projectId });
      assert(
        !deniedWhileAlive.ok && deniedWhileAlive.reason === "OWNER_ALIVE",
        `D6: expired lease must not evict live B, got ${JSON.stringify(deniedWhileAlive)}`,
      );
      const pingB = await wB.call("PING");
      assert(pingB.alive, "D6: B must still be alive");
      await terminateWorker(wB);
      await waitForWorkerExit(wB);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        `D6: A should acquire token 2 only after B exits, got ${JSON.stringify(acqA)}`,
      );

      const writeB = protectedWrite(
        db,
        projectId,
        idB,
        acqB.fencingToken,
        "stale-d3",
      );
      assert(
        !writeB.ok && writeB.reason === "STALE_OWNER",
        "D6: stale B write must be fenced",
      );
      const hbB = renewHeartbeat(db, projectId, idB, acqB.fencingToken);
      assert(
        !hbB.ok && hbB.reason === "STALE_OWNER",
        "D6: stale B heartbeat must be fenced",
      );

      const writeA = await wA.call("WRITE", {
        projectId,
        token: acqA.fencingToken,
        payload: "valid-d6",
      });
      assert(writeA.ok, `D6: A write must succeed`);

      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.D6_LIVE_SIBLING_AFTER_TTL = {
        status: "PASS",
        identities: { A: idA, B: idB },
        acqB,
        deniedWhileAlive,
        acqA,
        pingB,
        writeB,
        hbB,
        writeA,
        events: getScenarioEvents(db, projectId),
      };
    }

    // Supplemental — Stale write fencing after owner exit
    {
      const projectId = "proj-supplemental-stale-write";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const deniedWhileAlive = await wA.call("ACQUIRE", { projectId });
      assert(
        !deniedWhileAlive.ok && deniedWhileAlive.reason === "OWNER_ALIVE",
        "Supplemental stale write: live B must be retained",
      );
      await terminateWorker(wB);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "Supplemental stale write: A recovers only after B exits",
      );

      const lateWrites = [];
      for (let i = 0; i < 3; i++) {
        const res = protectedWrite(
          db,
          projectId,
          idB,
          acqB.fencingToken,
          `late-${i}`,
        );
        assert(
          !res.ok && res.reason === "STALE_OWNER",
          `Supplemental stale write: late write ${i} must be rejected`,
        );
        lateWrites.push(res);
      }

      const rows = db
        .prepare("SELECT * FROM protected_writes WHERE project_id = ?")
        .all(projectId);
      assert(
        rows.length === 0,
        `Supplemental stale write: expected 0 protected_writes, got ${rows.length}`,
      );

      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.SUPPLEMENTAL_STALE_WRITE_FENCING = {
        status: "PASS",
        identities: { A: idA, B: idB },
        lateWrites,
        persistedCount: rows.length,
        events: getScenarioEvents(db, projectId),
      };
    }

    // Supplemental — Stale heartbeat fencing after owner exit
    {
      const projectId = "proj-supplemental-stale-heartbeat";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const deniedWhileAlive = await wA.call("ACQUIRE", { projectId });
      assert(
        !deniedWhileAlive.ok && deniedWhileAlive.reason === "OWNER_ALIVE",
        "D5: live B must not be evicted",
      );
      await terminateWorker(wB);
      const takeover = await wA.call("ACQUIRE", { projectId });
      assert(
        takeover.ok && takeover.fencingToken === 2,
        "D5: A recovers after B exits",
      );
      const leaseBefore = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);

      const lateHb = renewHeartbeat(db, projectId, idB, acqB.fencingToken);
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

      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.SUPPLEMENTAL_STALE_HEARTBEAT_FENCING = {
        status: "PASS",
        identities: { A: idA, B: idB },
        lateHb,
        events: getScenarioEvents(db, projectId),
      };
    }

    // Supplemental — Dead-owner recovery with an already-running coordinator
    {
      const projectId = "proj-supplemental-dead-owner-existing-coordinator";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D6: B should acquire");

      wB.child.kill("SIGKILL");
      await waitForWorkerExit(wB);
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);

      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "Supplemental dead-owner recovery: A should recover project",
      );
      const writeA = await wA.call("WRITE", {
        projectId,
        token: acqA.fencingToken,
        payload: "after-kill",
      });
      assert(
        writeA.ok,
        "Supplemental dead-owner recovery: A write should succeed",
      );

      await terminateWorker(wA);
      report.scenarios.SUPPLEMENTAL_DEAD_OWNER_RECOVERY_EXISTING_COORDINATOR = {
        status: "PASS",
        identities: { A: idA, B: idB },
        acqB,
        acqA,
        writeA,
        events: getScenarioEvents(db, projectId),
      };
    }

    // Supplemental — Concurrent recoveries
    {
      const projectId = "proj-supplemental-concurrent-recovery";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const wC = spawnWorker("C");
      const [idA, idB, idC] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
        wC.call("IDENTITY"),
      ]);
      await wB.call("ACQUIRE", { projectId });
      wB.child.kill("SIGKILL");
      await waitForWorkerExit(wB);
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

      await terminateWorker(wA);
      await terminateWorker(wC);
      report.scenarios.SUPPLEMENTAL_CONCURRENT_RECOVERY = {
        status: "PASS",
        identities: { A: idA, B: idB, C: idC },
        resA,
        resC,
        events: getScenarioEvents(db, projectId),
      };
    }

    // D8-A — Heartbeat committed before a recovery using a stale snapshot
    {
      const projectId = "proj-d8-heartbeat-first";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D8-A: B acquires initial lease");
      const before = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);
      const staleObservation = {
        state: "alive",
        ownerInstanceId: before.owner_instance_id,
        fencingToken: before.fencing_token,
        heartbeatAt: before.heartbeat_at,
      };
      // Ensure the wall clock advances past the acquisition millisecond so
      // the renewal deterministically changes heartbeat_at.
      while (Date.now() <= before.heartbeat_at) {
        await sleep(2);
      }
      const heartbeat = await wB.call("HEARTBEAT", {
        projectId,
        token: acqB.fencingToken,
      });
      assert(heartbeat.ok, "D8-A: B heartbeat commits before recovery");
      const afterHeartbeat = db
        .prepare("SELECT * FROM project_leases WHERE project_id = ?")
        .get(projectId);
      assert(
        afterHeartbeat.heartbeat_at > before.heartbeat_at,
        `D8-A: heartbeat must advance heartbeat_at (before=${before.heartbeat_at}, after=${afterHeartbeat.heartbeat_at})`,
      );
      const recovery = await wA.call("ACQUIRE", {
        projectId,
        livenessObservation: staleObservation,
      });
      assert(
        !recovery.ok &&
          recovery.reason === "LIVENESS_OBSERVATION_STALE_OR_UNKNOWN",
        "D8-A: stale heartbeat snapshot must never authorize takeover",
      );
      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.D8_A_HEARTBEAT_FIRST = {
        status: "PASS",
        identities: { A: idA, B: idB },
        heartbeat,
        recovery,
        observedHeartbeatBefore: before.heartbeat_at,
        observedHeartbeatAfter: db
          .prepare(
            "SELECT heartbeat_at FROM project_leases WHERE project_id = ?",
          )
          .get(projectId).heartbeat_at,
        events: getScenarioEvents(db, projectId),
      };
    }

    // D8-B — Recovery check runs before the live owner's heartbeat
    {
      const projectId = "proj-d8-recovery-first";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D8-B: B acquires initial lease");
      const recovery = await wA.call("ACQUIRE", { projectId });
      assert(
        !recovery.ok && recovery.reason === "OWNER_ALIVE",
        "D8-B: live owner must be retained",
      );
      const heartbeat = await wB.call("HEARTBEAT", {
        projectId,
        token: acqB.fencingToken,
      });
      assert(heartbeat.ok, "D8-B: heartbeat succeeds after recovery is denied");
      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.D8_B_RECOVERY_FIRST = {
        status: "PASS",
        identities: { A: idA, B: idB },
        recovery,
        heartbeat,
        events: getScenarioEvents(db, projectId),
      };
    }

    // D11-A — Supplemental write-ordering case (not the protocol heartbeat race)
    {
      const projectId = "proj-supplemental-write-order-a";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok && acqB.fencingToken === 1, "D11-A: B should acquire");

      // B stages write inside BEGIN IMMEDIATE while lease is still valid
      const staged = await wB.call("STAGE_WRITE", {
        projectId,
        token: acqB.fencingToken,
        payload: "d8a-before-takeover",
      });
      assert(staged.ok && staged.staged, "D11-A: B write must be staged");

      // Wait for lease expiry while B holds the SQLite write lock
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 50);

      // A attempts takeover (will wait on SQLite busy_timeout until B commits)
      const acqAPromise = wA.call("ACQUIRE", { projectId });
      await sleep(50);
      const commitB = await wB.call("COMMIT_STAGED");
      const deniedWhileAlive = await acqAPromise;

      assert(commitB.ok, "D11-A: B commit must succeed");
      assert(
        !deniedWhileAlive.ok && deniedWhileAlive.reason === "OWNER_ALIVE",
        "D11-A: a staged write must not permit takeover from a confirmed live B",
      );
      await terminateWorker(wB);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "D11-A: A takeover must succeed with token 2 only after B exits",
      );

      const writes = db
        .prepare("SELECT * FROM protected_writes WHERE project_id = ?")
        .all(projectId);
      assert(
        writes.length === 1 && writes[0].write_id === commitB.writeId,
        "D11-A: B write must be persisted once",
      );

      const events = getScenarioEvents(db, projectId);
      const writeOkEv = events.find((e) => e.outcome === "WRITE_OK");
      const acq2Ev = events.find(
        (e) => e.outcome === "ACQUIRE_SUCCESS" && e.fencing_token === 2,
      );
      assert(
        writeOkEv && acq2Ev && writeOkEv.event_id < acq2Ev.event_id,
        "D11-A: WRITE_OK event_id must precede ACQUIRE_SUCCESS(2)",
      );

      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.D11_A_WRITE_ORDER = {
        status: "PASS",
        identities: { A: idA, B: idB },
        commitB,
        deniedWhileAlive,
        acqA,
        persistedWrites: writes,
        events,
      };
    }

    // D11-B — Supplemental stale-write fencing after owner exit
    {
      const projectId = "proj-supplemental-write-order-b";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const [idA, idB] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
      ]);
      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok && acqB.fencingToken === 1, "D11-B: B should acquire");

      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);

      const deniedWhileAlive = await wA.call("ACQUIRE", { projectId });
      assert(
        !deniedWhileAlive.ok && deniedWhileAlive.reason === "OWNER_ALIVE",
        "D11-B: live B must be retained",
      );
      await terminateWorker(wB);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "D11-B: A recovers after B exits",
      );

      // Simulate a delayed stale operation reaching the DB guard after owner exit.
      const writeB = protectedWrite(
        db,
        projectId,
        idB,
        acqB.fencingToken,
        "d8b-after-takeover",
      );
      assert(
        !writeB.ok && writeB.reason === "STALE_OWNER",
        "D11-B: B write must be rejected with STALE_OWNER",
      );

      const writes = db
        .prepare("SELECT * FROM protected_writes WHERE project_id = ?")
        .all(projectId);
      assert(writes.length === 0, "D11-B: 0 writes must be persisted");

      const events = getScenarioEvents(db, projectId);
      const acq2Ev = events.find(
        (e) => e.outcome === "ACQUIRE_SUCCESS" && e.fencing_token === 2,
      );
      const writeDeniedEv = events.find((e) => e.outcome === "WRITE_DENIED");
      assert(
        acq2Ev && writeDeniedEv && acq2Ev.event_id < writeDeniedEv.event_id,
        "D11-B: ACQUIRE_SUCCESS(2) must precede WRITE_DENIED",
      );

      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.D11_B_STALE_WRITE = {
        status: "PASS",
        identities: { A: idA, B: idB },
        deniedWhileAlive,
        acqA,
        writeB,
        persistedWrites: writes,
        events,
      };
    }

    // D7 — Heartbeat delayed by SQLite contention
    {
      const projectId = "proj-d7";
      const wA = spawnWorker("A");
      const wB = spawnWorker("B");
      const wBlocker = spawnWorker("Blocker");
      const [idA, idB, idBlocker] = await Promise.all([
        wA.call("IDENTITY"),
        wB.call("IDENTITY"),
        wBlocker.call("IDENTITY"),
      ]);

      const acqB = await wB.call("ACQUIRE", { projectId });
      assert(acqB.ok, "D7: B should acquire");
      await sleep(
        CONFIG.leaseDurationMs + Math.floor(CONFIG.gracePeriodMs / 4),
      );

      const lockPromise = wBlocker.call("HOLD_LOCK", { durationMs: 40 });
      const lockHeld = await wBlocker.waitForEvent("lock-held", 5000);
      assert(
        lockHeld.pid === idBlocker.pid,
        "D7: blocker lock-held barrier must identify blocker",
      );
      const heartbeatAttemptStartedAt = Date.now();
      assert(
        heartbeatAttemptStartedAt > acqB.expiresAt &&
          heartbeatAttemptStartedAt <= acqB.expiresAt + CONFIG.gracePeriodMs,
        "D7: heartbeat must be attempted after lease expiry but within grace",
      );
      const heartbeatPromise = wB.call("HEARTBEAT", {
        projectId,
        token: acqB.fencingToken,
      });
      const acquirePromise = wA.call("ACQUIRE", { projectId });
      const [hbB, acqA] = await Promise.all([heartbeatPromise, acquirePromise]);
      await lockPromise;
      assert(
        hbB.ok,
        "D7: B heartbeat should succeed after observed lock contention",
      );
      const heartbeatCommittedAt = hbB.expiresAt - CONFIG.leaseDurationMs;
      assert(
        heartbeatCommittedAt <= acqB.expiresAt + CONFIG.gracePeriodMs,
        "D7: heartbeat must commit before grace expires",
      );
      assert(
        !acqA.ok &&
          ["OWNER_ALIVE", "LIVENESS_OBSERVATION_STALE_OR_UNKNOWN"].includes(
            acqA.reason,
          ),
        `D7: A must not recover while B is live and heartbeat is delayed, got ${JSON.stringify(acqA)}`,
      );

      await terminateWorker(wA);
      await terminateWorker(wB);
      await terminateWorker(wBlocker);
      report.scenarios.D7_HEARTBEAT_CONTENTION = {
        status: "PASS",
        identities: { A: idA, B: idB, Blocker: idBlocker },
        hbB,
        acqA,
        heartbeatAttemptStartedAt,
        heartbeatCommittedAt,
        heartbeatAttemptedAfterLeaseExpiry: true,
        heartbeatAttemptedWithinGrace: true,
        blockerHeldAt: lockHeld.lockHeldAt,
        events: getScenarioEvents(db, projectId),
      };
    }

    // Supplemental — duplicate synthetic PID metadata (not OS PID reuse)
    {
      const projectId = "proj-supplemental-duplicate-pid";
      const wB = spawnWorker("B", [
        "--override-pid",
        "99999",
        "--override-synthetic-start",
        "start-gen-1",
      ]);
      const wA = spawnWorker("A", [
        "--override-pid",
        "99999",
        "--override-synthetic-start",
        "start-gen-2",
      ]);
      const [idB, idA] = await Promise.all([
        wB.call("IDENTITY"),
        wA.call("IDENTITY"),
      ]);
      assert(
        idB.pid === idA.pid &&
          idB.syntheticProcessStartIdentity !==
            idA.syntheticProcessStartIdentity,
        "PID reuse setup",
      );

      const acqB = await wB.call("ACQUIRE", { projectId });
      await sleep(CONFIG.leaseDurationMs + CONFIG.gracePeriodMs + 100);
      const deniedWhileAlive = await wA.call("ACQUIRE", { projectId });
      assert(
        !deniedWhileAlive.ok && deniedWhileAlive.reason === "OWNER_ALIVE",
        "PID metadata: live owner retained",
      );
      await terminateWorker(wB);
      const acqA = await wA.call("ACQUIRE", { projectId });
      assert(
        acqA.ok && acqA.fencingToken === 2,
        "PID metadata: replacement acquires after original exits",
      );

      const writeB = protectedWrite(
        db,
        projectId,
        idB,
        acqB.fencingToken,
        "pid-reuse-stale",
      );
      assert(
        !writeB.ok && writeB.reason === "STALE_OWNER",
        "PID reuse: B must be rejected despite same PID",
      );

      await terminateWorker(wA);
      await terminateWorker(wB);
      report.scenarios.SUPPLEMENTAL_DUPLICATE_PID_METADATA = {
        status: "PASS",
        scope:
          "duplicate synthetic PID metadata with distinct instance IDs; not an OS PID-reuse identity test",
        identities: { A: idA, B: idB },
        deniedWhileAlive,
        writeB,
        events: getScenarioEvents(db, projectId),
      };
    }

    report.protocolCoverage = {
      D1: report.scenarios.D1_LIVE_FRESH_HEARTBEAT?.status ?? "NOT_RUN",
      D2: report.scenarios.D2_LIVE_OWNER_WITHIN_GRACE?.status ?? "NOT_RUN",
      D3: report.scenarios.D3_DEAD_OWNER_RECOVERY?.status ?? "NOT_RUN",
      D4: report.scenarios.D4_REPLACEMENT_AFTER_EXIT?.status ?? "NOT_RUN",
      D5: "NOT_TESTED: no OS PID-reuse/process-start identity oracle in this harness",
      D6: report.scenarios.D6_LIVE_SIBLING_AFTER_TTL?.status ?? "NOT_RUN",
      D7: report.scenarios.D7_HEARTBEAT_CONTENTION?.status ?? "NOT_RUN",
      D8A: report.scenarios.D8_A_HEARTBEAT_FIRST?.status ?? "NOT_RUN",
      D8B: report.scenarios.D8_B_RECOVERY_FIRST?.status ?? "NOT_RUN",
    };

    verifyDbIntegrity(db);
    report.integrity = { quickCheck: "ok", foreignKeyCheck: "ok" };
    report.totalEvents = db
      .prepare("SELECT COUNT(*) as c FROM lease_events")
      .get().c;
    const persistedWrites = db
      .prepare(
        "SELECT write_id, project_id, writer_instance_id, fencing_token, payload, validated_at FROM protected_writes ORDER BY validated_at ASC, write_id ASC",
      )
      .all();
    report.totalWrites = persistedWrites.length;
    report.persistedWrites = persistedWrites;
    report.ipcDiagnostics = workerManager.getDiagnostics();
    report.executionStatus = "COMPLETED";
    report.verdict = report.protocolCoverage.D5.startsWith("NOT_TESTED")
      ? "PARTIAL_UNTESTED_D5"
      : "PASS";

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
    const reportJsonPath = path.join(
      reportsDir,
      `phase-d-real-report-${runId}.json`,
    );
    const sanitizedReport = sanitizeReportData(report, redactedPrefixes);
    const reportFd = fs.openSync(reportJsonPath, "wx", 0o600);
    try {
      fs.writeFileSync(reportFd, JSON.stringify(sanitizedReport, null, 2));
    } finally {
      fs.closeSync(reportFd);
    }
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
  } catch (err) {
    report.verdict = "FAIL";
    report.executionStatus = "FAILED";
    report.failure = {
      message: err?.message ?? String(err),
      workerDiagnostics: err?.workerDiagnostics ?? null,
    };
    for (const worker of [...activeWorkers]) {
      await terminateWorker(worker);
    }
    report.ipcDiagnostics = workerManager.getDiagnostics();
    try {
      report.partialEvidence = {
        scenarioStatuses: Object.fromEntries(
          Object.entries(report.scenarios).map(([name, value]) => [
            name,
            value.status,
          ]),
        ),
        eventCount: db
          .prepare("SELECT COUNT(*) AS count FROM lease_events")
          .get().count,
        writeCount: db
          .prepare("SELECT COUNT(*) AS count FROM protected_writes")
          .get().count,
        persistedWrites: db
          .prepare(
            "SELECT write_id, project_id, writer_instance_id, fencing_token, payload, validated_at FROM protected_writes ORDER BY validated_at ASC, write_id ASC",
          )
          .all(),
        events: db
          .prepare("SELECT * FROM lease_events ORDER BY event_id")
          .all(),
      };
      const reportsDir = path.join(__dirname, "reports");
      if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { mode: 0o700 });
      const reportsStat = fs.lstatSync(reportsDir);
      if (
        !reportsStat.isDirectory() ||
        reportsStat.isSymbolicLink() ||
        fs.realpathSync(reportsDir) !== reportsDir
      )
        throw new Error("Refusing unsafe reports directory");
      const failurePath = path.join(
        reportsDir,
        `phase-d-real-failure-${runId}.json`,
      );
      const sanitizedFailureReport = sanitizeReportData(
        report,
        redactedPrefixes,
      );
      const failureFd = fs.openSync(failurePath, "wx", 0o600);
      try {
        fs.writeFileSync(
          failureFd,
          JSON.stringify(sanitizedFailureReport, null, 2),
        );
      } finally {
        fs.closeSync(failureFd);
      }
      console.error(`Failure evidence archived at ${failurePath}`);
    } catch (archiveError) {
      report.failureArchiveError = archiveError.message;
      console.error(
        "Could not archive failure evidence:",
        archiveError.message,
      );
    }
    throw err;
  } finally {
    for (const worker of [...activeWorkers]) {
      await terminateWorker(worker);
    }
    db.close();
    if (report.executionStatus === "COMPLETED") {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } else {
      console.error(
        `Phase D evidence retained at private temporary directory: ${tempRoot}`,
      );
    }
  }
}

const isEntryPoint =
  Boolean(process.argv[1]) &&
  fs.realpathSync(path.resolve(process.argv[1])) ===
    fs.realpathSync(__filename);

if (isEntryPoint) {
  if (process.argv.includes("--worker")) {
    runWorker();
  } else {
    runCoordinator().catch((err) => {
      console.error("Fatal harness error:", err.message);
      process.exit(1);
    });
  }
}
