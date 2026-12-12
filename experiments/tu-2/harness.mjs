#!/usr/bin/env node
/**
 * TU-2 disposable SQLite experiment harness.
 * Requires Node.js >= 22.13 with node:sqlite available.
 * This is an experiment, not V2 application code.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const script = fileURLToPath(import.meta.url);
const args = new Map(process.argv.slice(2).map((v, i, a) => v.startsWith('--') ? [v, a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : 'true'] : null).filter(Boolean));
const arg = (k, fallback) => args.get('--' + k) ?? fallback;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const now = () => performance.now();

function openDb(path, enableWal = false) {
  const db = new DatabaseSync(path);
  if (enableWal) db.exec('PRAGMA journal_mode=WAL;');
  db.exec('PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON;');
  return db;
}

function initDb(path) {
  const db = openDb(path, true);
  db.exec(`
    CREATE TABLE IF NOT EXISTS operations (
      op_id TEXT PRIMARY KEY, worker_id TEXT NOT NULL, seq INTEGER NOT NULL,
      committed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS operation_parts (
      op_id TEXT NOT NULL REFERENCES operations(op_id),
      part_no INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (op_id, part_no)
    );
  `);
  db.close();
}

function isBusy(err) {
  // Node's SQLite error shape can vary by runtime version. Retry only an explicit
  // SQLITE_BUSY signal; never retry arbitrary SQL, constraint, or I/O errors.
  return err?.errcode === 5 || err?.code === 'SQLITE_BUSY' ||
    /SQLITE_BUSY|database is (?:busy|locked)/i.test(String(err?.message ?? ''));
}

function send(message) {
  if (typeof process.send === 'function') process.send(message);
}

async function workerMain() {
  const mode = arg('mode', 'write');
  const dbPath = arg('db');
  const workerId = arg('worker-id', 'worker');
  if (!dbPath) throw new Error('Missing --db');
  const db = openDb(dbPath);

  if (mode === 'write') {
    const count = Number(arg('count', '100'));
    const holdMs = Number(arg('hold-ms', '2'));
    const maxAttempts = Number(arg('max-attempts', '8'));
    let retries = 0, busyErrors = 0, totalWaitMs = 0, maxLatencyMs = 0;
    const insertOp = db.prepare('INSERT INTO operations(op_id, worker_id, seq) VALUES (?, ?, ?)');
    const insertPart = db.prepare('INSERT INTO operation_parts(op_id, part_no, payload) VALUES (?, ?, ?)');
    for (let seq = 0; seq < count; seq++) {
      const opId = workerId + ':' + seq;
      const started = now();
      let attempt = 0;
      for (;;) {
        try {
          db.exec('BEGIN IMMEDIATE');
          insertOp.run(opId, workerId, seq);
          for (let part = 0; part < 3; part++) insertPart.run(opId, part, 'payload-' + part);
          if (holdMs > 0) sleepSync(holdMs);
          db.exec('COMMIT');
          break;
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch {}
          if (!isBusy(err)) throw err;
          busyErrors++;
          if (attempt >= maxAttempts) throw new Error('BUSY retry budget exhausted: ' + err.message);
          const wait = Math.min(250, 8 * (2 ** attempt)) + Math.floor(Math.random() * 17);
          retries++; attempt++; totalWaitMs += wait;
          await delay(wait);
        }
      }
      maxLatencyMs = Math.max(maxLatencyMs, now() - started);
    }
    db.close();
    send({ type: 'worker-result', workerId, count, retries, busyErrors, totalWaitMs, maxLatencyMs });
    return;
  }

  if (mode === 'crash-before-commit') {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO operations(op_id, worker_id, seq) VALUES (?, ?, 0)').run(workerId, workerId);
    db.prepare('INSERT INTO operation_parts(op_id, part_no, payload) VALUES (?, 0, ?)').run(workerId, 'uncommitted');
    send({ type: 'ready-to-kill', workerId });
    await new Promise(() => {});
  }

  if (mode === 'crash-after-commit') {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO operations(op_id, worker_id, seq) VALUES (?, ?, 0)').run(workerId, workerId);
    db.prepare('INSERT INTO operation_parts(op_id, part_no, payload) VALUES (?, 0, ?)').run(workerId, 'committed');
    db.exec('COMMIT');
    send({ type: 'ready-to-kill', workerId });
    await new Promise(() => {});
  }

  if (mode === 'uncertain-ack') {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO operations(op_id, worker_id, seq) VALUES (?, ?, 0)').run(workerId, workerId);
    db.prepare('INSERT INTO operation_parts(op_id, part_no, payload) VALUES (?, 0, ?)').run(workerId, 'committed-before-process-death');
    db.exec('COMMIT');
    // Simulates commit success followed by process death before caller acknowledgement.
    process.kill(process.pid, 'SIGKILL');
  }

  db.close();
  throw new Error('Unknown worker mode: ' + mode);
}

function spawnWorker(dbPath, workerId, mode, extra = {}) {
  const child = fork(script, [
    '--worker', '--db', dbPath, '--worker-id', workerId,
    '--mode', mode,
    ...Object.entries(extra).flatMap(([k, v]) => ['--' + k, String(v)])
  ], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  return child;
}

async function waitForMessage(child, type, timeoutMs = 15000) {
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + type)), timeoutMs);
    child.on('message', (m) => {
      if (m?.type === type) { clearTimeout(timer); resolve(m); }
    });
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function waitExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return { code: child.exitCode, signal: child.signalCode };
  return await new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
}

function assert(condition, message) {
  if (!condition) throw new Error('ASSERTION FAILED: ' + message);
}

async function runContention(dbPath) {
  console.log('\n[Phase B] concurrent writers');
  const reports = [];
  for (const workers of [2, 4]) {
    const runId = 'B' + workers + '-' + randomUUID().slice(0, 8);
    const children = Array.from({ length: workers }, (_, i) =>
      spawnWorker(dbPath, runId + '-w' + i, 'write', { count: 100, 'hold-ms': 2, 'max-attempts': 8 }));
    const messages = await Promise.all(children.map(c => waitForMessage(c, 'worker-result')));
    const exits = await Promise.all(children.map(waitExit));
    assert(exits.every(e => e.code === 0), 'all contention workers exit cleanly');
    const expected = workers * 100;
    const db = openDb(dbPath);
    const actual = db.prepare('SELECT COUNT(*) AS n FROM operations WHERE worker_id LIKE ?').get(runId + '-%').n;
    const parts = db.prepare('SELECT COUNT(*) AS n FROM operation_parts p JOIN operations o USING(op_id) WHERE o.worker_id LIKE ?').get(runId + '-%').n;
    const dupes = db.prepare('SELECT COUNT(*) AS n FROM (SELECT op_id, part_no, COUNT(*) c FROM operation_parts GROUP BY op_id, part_no HAVING c > 1)').get().n;
    db.close();
    assert(actual === expected, 'operation ledger exact count: expected ' + expected + ', got ' + actual);
    assert(parts === expected * 3, 'all child rows committed atomically');
    assert(dupes === 0, 'no duplicate operation parts');
    reports.push({ workers, operations: actual, parts, retries: messages.reduce((s, m) => s + m.retries, 0),
      busyErrors: messages.reduce((s, m) => s + m.busyErrors, 0),
      totalWaitMs: messages.reduce((s, m) => s + m.totalWaitMs, 0),
      maxWorkerOperationLatencyMs: Math.max(...messages.map(m => m.maxLatencyMs)) });
    console.log(JSON.stringify(reports.at(-1)));
  }
  return reports;
}

async function runCrashCase(dbPath, mode, expectedRows, selfKill = false) {
  const id = mode + '-' + randomUUID();
  const child = spawnWorker(dbPath, id, mode);
  if (!selfKill) {
    await waitForMessage(child, 'ready-to-kill');
    child.kill('SIGKILL');
  }
  const exit = await waitExit(child);
  const db = openDb(dbPath);
  const row = db.prepare('SELECT COUNT(*) AS n FROM operations WHERE op_id = ?').get(id).n;
  const integrity = db.prepare('PRAGMA quick_check').all();
  const parts = db.prepare('SELECT COUNT(*) AS n FROM operation_parts WHERE op_id = ?').get(id).n;
  db.close();
  assert(row === expectedRows, mode + ' expected operation rows=' + expectedRows + ', got ' + row);
  assert(parts === expectedRows, mode + ' expected child rows=' + expectedRows + ', got ' + parts);
  assert(integrity.length === 1 && integrity[0].quick_check === 'ok', mode + ' quick_check');
  console.log(JSON.stringify({ mode, exit, expectedRows, observedRows: row, observedParts: parts, quickCheck: integrity[0].quick_check }));
}

async function runCrashTests(dbPath) {
  console.log('\n[Phase C] SIGKILL and recovery');
  await runCrashCase(dbPath, 'crash-before-commit', 0);
  await runCrashCase(dbPath, 'crash-after-commit', 1);
  await runCrashCase(dbPath, 'uncertain-ack', 1, true);
}

function runLeaseModelChecks() {
  console.log('\n[Phase D] lease/ownership decision-model checks (not host liveness proof)');
  const decide = ({ heartbeatAgeMs, leaseMs, ownerAlive, ownerInstanceMatches, pidMatches, startTokenMatches, casWon }) => {
    if (ownerAlive) return 'retain';
    if (heartbeatAgeMs <= leaseMs) return 'retain';
    if (!ownerInstanceMatches || !pidMatches || !startTokenMatches) return 'reconcile-identity';
    return casWon ? 'reclaim' : 'retain-race-lost';
  };
  const cases = [
    ['stale heartbeat but live process', { heartbeatAgeMs: 90000, leaseMs: 30000, ownerAlive: true, ownerInstanceMatches: true, pidMatches: true, startTokenMatches: true, casWon: true }, 'retain'],
    ['dead owner, stale lease, identity matches, CAS wins', { heartbeatAgeMs: 90000, leaseMs: 30000, ownerAlive: false, ownerInstanceMatches: true, pidMatches: true, startTokenMatches: true, casWon: true }, 'reclaim'],
    ['dead owner but PID/start identity differs', { heartbeatAgeMs: 90000, leaseMs: 30000, ownerAlive: false, ownerInstanceMatches: false, pidMatches: false, startTokenMatches: false, casWon: true }, 'reconcile-identity'],
    ['concurrent reclaimer loses CAS', { heartbeatAgeMs: 90000, leaseMs: 30000, ownerAlive: false, ownerInstanceMatches: true, pidMatches: true, startTokenMatches: true, casWon: false }, 'retain-race-lost'],
    ['fresh heartbeat even if liveness oracle is inconclusive', { heartbeatAgeMs: 1000, leaseMs: 30000, ownerAlive: false, ownerInstanceMatches: true, pidMatches: true, startTokenMatches: true, casWon: true }, 'retain']
  ];
  for (const [name, input, expected] of cases) {
    const actual = decide(input);
    assert(actual === expected, name + ': expected ' + expected + ', got ' + actual);
    console.log(JSON.stringify({ scenario: name, result: actual }));
  }
  console.log('LIMITATION: Phase D here validates decision logic only. It does not validate Antigravity process identity, cross-platform PID/start-time inspection, or a real atomic database lease race.');
}

async function main() {
  if (args.has('--worker')) return workerMain();
  const root = await mkdtemp(join(tmpdir(), 'kg-tu2-'));
  const dbPath = join(root, 'tu2-disposable.sqlite');
  console.log(JSON.stringify({ experimentId: randomUUID(), dbPath, node: process.version, warning: 'Disposable temporary database only; never point this harness at a project database.' }));
  try {
    initDb(dbPath);
    const b = await runContention(dbPath);
    await runCrashTests(dbPath);
    runLeaseModelChecks();
    console.log('\nSUMMARY ' + JSON.stringify({ phaseB: 'executed', phaseC: 'executed', phaseD: 'model-only', contention: b }));
  } finally {
    await rm(root, { recursive: true, force: true });
    console.log('Temporary experiment directory removed.');
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
