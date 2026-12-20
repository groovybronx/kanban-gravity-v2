# TU-2 — Phase D Real: Multi-Process Lease, Liveness & Fencing

## Evidence Status

**Executed and re-verified on `HEAD` (`81b2499`, `2026-12-14`) — verdict `PARTIAL_UNTESTED_D5` (run `6657d9a5-bac0-4fb0-9546-d28a7c420da4`).**

- **IPC validation suite (`T1`–`T7`):** `PASS` (`reports/phase-d-ipc-tests-3bb3dbf2-244e-41f9-b630-27d714d4bd68.json`, post-Qodo rerun on `81b2499`; previous run `67f626d3` also `PASS`), 7/7 tests passing, 0 active workers remaining.
- **Phase D run (completed on `81b2499`):** `PARTIAL_UNTESTED_D5` (`reports/phase-d-real-report-6657d9a5-bac0-4fb0-9546-d28a7c420da4.json`, post-Qodo rerun on `81b2499`; previous run `22cf9090` also `PARTIAL_UNTESTED_D5`), 16/16 executed scenarios `PASS` (`D1`, `D2`, `D3`, `D4`, `D6`, `D7`, `D8A`, `D8B` + 8 supplemental scenarios), **`D5` explicitly `NOT_TESTED` (not validated; deferred to M3 by PO decision on `2026-12-14`)**, `quick_check: ok`, `foreign_key_check: ok`, `0` active workers remaining.
- **Observed `D8-A` same-millisecond flake (preserved evidence):** `reports/phase-d-real-failure-ea451e64-8684-4924-a3cb-c6601eafb964.json` captured a genuine non-IPC timing race in `D8_A_HEARTBEAT_FIRST` where `ACQUIRE` and `HEARTBEAT` executed within the same millisecond (`1797268437830`), leaving `heartbeat_at` unchanged so `staleObservation` matched `current.heartbeat_at` and triggered `OWNER_ALIVE` instead of `LIVENESS_OBSERVATION_STALE_OR_UNKNOWN`. Business logic and scenarios were intentionally left unmodified during this IPC remediation.
- **Historical archives preserved:** `phase-d-real-report.json` (pre-remediation) and `phase-d-real-failure-d09aceb3...json` / `phase-d-real-failure-aa383815...json` (pre-IPC-fix macOS path-check failures).

### IPC Root Cause & Remediation Summary

1. **Root cause of initial `Worker A/B IPC disconnected` failures (`d09aceb3`, `aa383815`):**
   - On macOS (`darwin`), `os.tmpdir()` returns `/var/folders/...` where `/var` is a symlink to `/private/var`.
   - In `--worker` startup validation, `fs.realpathSync(rootPath)` resolved to `/private/var/folders/...`, whereas `path.resolve(dbPath)` kept `/var/folders/...`, causing `path.resolve(dbPath) !== path.join(realRoot, "phase-d.sqlite")` to throw `Refusing database path outside the private experiment root` before SQLite initialization or `process.on("message")` registration.
   - Because the coordinator piped `stdout`/`stderr` without consuming them and rejected all pending calls immediately on `child.on("disconnect")` (which fires before `child.on("exit")` in Node.js), the real exception on `stderr` and `exitCode=1` were lost behind a bare `Worker A/B IPC disconnected` error.
2. **Remediation:**
   - Canonicalized `tempRoot` via `fs.realpathSync` and compared `fs.realpathSync(dbPath)` against `path.join(realRoot, "phase-d.sqlite")` while preserving `lstatSync` non-symlink checks on both root and DB file.
   - Added explicit `READY` handshake after SQLite initialization and IPC registration, request ID validation, bounded timeouts, safe post-disconnect handling, full per-worker diagnostic timelines (`stdout`, `stderr`, `exitCode`, `signal`, `uncaughtErrors`, `sendErrors`, `requests`, `lastStage`), and `close`-aware termination settlement so `disconnect` never masks `exit`/`stderr`.

The current harness adds independent coordinator-side liveness observation (child-process exit state observed by the parent), then atomically compares that observation against owner identity, fencing token, and heartbeat read inside the SQLite transaction. A confirmed live owner is never evicted solely due to TTL expiry. If the observation is absent, unknown, or stale, recovery fails conservatively.

## 1. Harness Scope

- **Harness:** [phase-d-harness.mjs](./phase-d-harness.mjs)
- **Database:** SQLite file created exclusively in a private temp directory (`mkdtemp`, restrictive permissions, exclusive creation), never a V1/V2 DB.
- **Processes:** Independent Node workers, each with its own `DatabaseSync` connection.
- **Liveness oracle:** Child-process exit state observed by the coordinator (`exit` / `exitCode` event), distinct from SQLite heartbeat. This harness does not establish a portable OS process-start identity or OS boot ID.
- **Recovery decision:** `BEGIN IMMEDIATE`, read lease row, compare against pre-collected observation (owner, token, heartbeat), then CAS on those same fields. A stale snapshot or unknown liveness is rejected.
- **Fenced write:** Checks owner/token/expiry and inserts within the same transaction.
- **Evidence:** Unique non-overwriting reports; temp dir preserved on failure and deleted only after successful archiving.

## 2. Expected Coverage

| Test | What It Demonstrates | Status |
| :--- | :--- | :--- |
| D1 | A fresh heartbeat from a live owner cannot be recovered | **PASS** (`6657d9a5`) |
| D2 | A delayed heartbeat within the grace period cannot evict a live process | **PASS** (`6657d9a5`) |
| D3 | A confirmed dead owner with an expired lease can be recovered | **PASS** (`6657d9a5`) |
| D4 | A replacement process receives a new instance identity and does not inherit the old owner | **PASS** (`6657d9a5`) |
| D5 | Genuine OS PID reuse with a different process-start identity | **NOT TESTED** — unvalidated; deferred to M3 by PO decision (`2026-12-14`) |
| D6 | Two live processes on the same host do not evict each other because instance IDs differ | **PASS** (`6657d9a5`) |
| D7 | SQLite contention delaying heartbeat does not trigger premature recovery | **PASS** (`6657d9a5`) |
| D8-A | Heartbeat commits before recovery using a stale snapshot: CAS must reject | **PASS** (`6657d9a5`; 1 ms clock-tick race observed in `ea451e64`) |
| D8-B | Recovery check precedes heartbeat: live owner is retained, then heartbeat succeeds | **PASS** (`6657d9a5`) |

Concurrent initial acquisition, stale-write fencing, and write/takeover ordering are tracked separately as supplemental tests and not counted toward `D1`–`D8` coverage.

## 3. Supplemental Tests

- Concurrent initial acquisition.
- Refusal to take over a live owner after TTL expiry.
- Rejection of a write/heartbeat using an old fencing token after ownership change (DB call simulating a delayed op, not a resurrected dead process).
- Write/commit/recovery ordering.
- Duplicate synthetic PID metadata with different instance IDs (does not validate OS PID reuse or real start-time comparison).

## 4. Parameters

Short lease/grace durations are test parameters only, not production defaults. The harness uses the configured SQLite `busy_timeout`. No application-level retry policy is claimed unless actually executed.

## 5. Verdict

No full `PASS` verdict may be claimed while `D5` (genuine OS PID reuse with a different process-start identity) remains untested. The harness may conclude `PARTIAL_UNTESTED_D5` when all other cases pass; reports must include the coverage matrix, observed events, exact assertions, SQLite integrity checks, and run provenance.

## 6. Limitations

- Results apply strictly to the tested environment (Node.js, SQLite, and OS recorded in the report).
- The harness liveness oracle relies on parent observation of child processes; production must validate its own portable identity/liveness strategy.
- `syntheticProcessStartIdentity` is not an OS start identity; hostnames are never used as boot IDs.
- Tests do not cover power loss, kernel crash, or brutal crash of the Antigravity host itself.
- Earlier `D1`–`D9`/`PID_REUSE` results are historical and must not be cited as evidence for `D1`–`D8` above.
