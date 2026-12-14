# TU-2 disposable SQLite and lease/fencing experiments

These scripts are experimental aids for **TU-2 only**: `harness.mjs` exercises Phases B, B5, and C (plus a supplemental Phase D decision-model fixture), while `phase-d-harness.mjs` exercises real multi-process lease ownership, liveness observations, and fencing for Phase D. They are not V2 application code, do not alter V2 schemas, and do not authorize implementation.

## Safety boundary and evidence preservation

- Creates a unique root directory `kg-tu2-*` under the operating system temporary directory (`os.tmpdir()`).
- Creates a fresh subdirectory and unique `<runId>.sqlite` database file for every Phase B repetition, Phase B5 sub-case, and Phase C scenario.
- Refuses any external or path-related CLI flags in parent mode (`--db`, `--root`, `--dir`, `--path`, `--file`, `--workspace`, `--v1`, `--v2`, `--report-out`).
- Explicitly verifies in both parent and `--worker` modes via `lstatSync` and `realpathSync` that:
  - the harness root is a real directory directly inside `realpathSync(os.tmpdir())` with prefix `kg-tu2-*` (not a symlink);
  - every intermediate directory resolves strictly inside that root (no symlinks);
  - the `.sqlite` target and its sidecars (`-wal`, `-shm`, `-journal`) are never symlinks and never resolve outside the harness root;
  - fresh database initialization rejects any pre-existing `.sqlite` file.
- Writes structured JSON logs to stdout and `<harnessRoot>/harness.log`.
- **Archived structured JSON evidence:** on every run, writes a sanitized JSON report to `experiments/tu-2/reports/tu2-bc-report-<timestamp>-<shortId>.json` containing runtime/SQLite versions, PRAGMAs, per-run metrics, retries, errors, integrity checks, and individual/global verdicts — **without** temporary `.sqlite` files, personal machine paths, or sensitive environment variables.
- **Preservation on failure:** if any assertion, integrity check, worker exit, or workload fails (or on `SIGINT`/`SIGTERM`), the harness terminates remaining child workers and **preserves** the entire temporary directory (SQLite files, `-wal`/`-shm` sidecars, and `harness.log`) for diagnosis.
- **Cleanup on full pass:** the temporary directory is removed automatically **only** after all phases pass completely.
- Do not modify the script to point at a real V1 or V2 database.

## Requirements

- Node.js **22.13 or newer**.
- The runtime must expose the built-in `node:sqlite` module (`DatabaseSync`). On runtimes where it is still gated, use the runtime's documented experimental flag.
- No npm dependencies.

Check availability first:

```sh
node --version
node -e "import('node:sqlite').then(() => console.log('node:sqlite available')).catch(e => { console.error(e); process.exit(1); })"
```

## Run

From this directory:

```sh
node harness.mjs
```

Optional protocol-bounded tuning flags (parent mode rejects values below the protocol minimums):

- `--busy-timeout <ms>` — minimum `5000` (default `5000`).
- `--repetitions <n>` — minimum `3` (default `3`).

`harness.mjs` prints environment metadata, per-run PRAGMA and SQLite version inspections, Phase B workload comparisons (`B1`–`B4`), Phase B5 busy-timeout overflow proof, Phase C recovery reports (`C1`–`C4`), a supplemental Phase D model check, and a final `summary` JSON line pointing to the archived report under `experiments/tu-2/reports/`. Run `phase-d-harness.mjs` separately for the real multi-process lease/fencing cases described below. Do not treat a successful local run as proof of Antigravity's actual process topology.

## What is exercised

### Phase B — SQLite contention (`B1`–`B4`)

Implements workloads `B1`–`B4` from `../TU-2_EXPERIMENT_PROTOCOL.md` without altering their sizes or lowering `busy_timeout`:

- **Workloads:**
  - `B1`: 2 processes × 500 ops (`holdMs = 1`)
  - `B2`: 2 processes × 2,000 ops (`holdMs = 1`)
  - `B3`: 4 processes × 1,000 ops (`holdMs = 1`)
  - `B4`: 2 processes × 500 ops (`holdMs = 8`, longer write-lock hold)
- **Policies compared per workload:**
  - `no-retry` baseline (`maxAttempts = 0`)
  - `bounded-retry` (`maxAttempts = 8`, `retryDeadlineMs = 10000`, capped exponential backoff with jitter)
- **Repetitions & isolation:** at least 3 repetitions per `(workload, policy)` pair (24 runs = **60,000** attempted operations across both policies at default settings), each on a fresh disposable database.
- **Configuration & PRAGMAs:** `PRAGMA busy_timeout >= 5000` applied first, then `WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, queried and recorded from init and every worker alongside `sqlite_version()`.
- **Retry classification:** only `SQLITE_BUSY` (`errcode & 0xff === 5`) is retried with bounded backoff/deadline. `SQLITE_LOCKED` (`errcode & 0xff === 6`) is counted separately and is non-retryable; constraint, syntax, and other non-busy errors fail immediately. Full transactions are rolled back without swallowing unexpected rollback errors and retried from `BEGIN IMMEDIATE`.
- **Missing-worker & `outcomeUnknown` reconciliation:** if any worker disappears without sending `worker-result`, the parent reconciles the ledger to separate `committedAcknowledged`, `reconciledCommittedUnacknowledged`, `reconciledAbsent`, and truly unresolved `outcomeUnknown`, **never** marks the run as passed, and preserves the temporary directory for diagnosis.
- **Integrity & metrics:** checks `PRAGMA quick_check`, `PRAGMA foreign_key_check`, exact per-worker operation counts, `1:3` `operations`↔`operation_parts` atomicity, zero orphans/duplicates, and reports P50/P95/P99/max latency, throughput, elapsed time, and full operation accounting.

### Phase B5 — Dedicated `busy_timeout` overflow & bounded-retry proof (`B5-busy-timeout-overflow`)

Because `busy_timeout = 5000 ms` absorbs all contention in `B1`–`B4`, `B5-busy-timeout-overflow` provides a dedicated, deterministic proof of the application retry path without lowering `busy_timeout`:

- **Setup:** fresh disposable database seeded with 2 prior committed operations; a timed holder (`b5-timed-holder`) acquires `BEGIN IMMEDIATE`, inserts 1 operation + 3 parts, waits for the contender to signal `entering-write`, then holds the write lock for **`busyTimeoutMs + 800 ms`** (`5800 ms` at default `busy_timeout = 5000 ms`) before committing.
- **Sub-case 1 (`B5-no-retry`, `maxAttempts = 0`):** contender exceeds `busy_timeout = 5000 ms`, observes a recognized `SQLITE_BUSY` (`primaryCode = 5`), performs `0` retries, rolls back (`retryExhausted = 1`, `committed = 0`). Ledger reconciles to exactly `3` operations (`2` seed + `1` holder) and `9` parts.
- **Sub-case 2 (`B5-bounded-retry`, `maxAttempts = 8`, `retryDeadlineMs = busyTimeoutMs + 10800 ms`):** contender exceeds `busy_timeout = 5000 ms`, observes `SQLITE_BUSY`, retries with bounded backoff, acquires the lock after holder commits, and commits atomically (`retries >= 1`, `committed = 1`, `retryExhausted = 0`). Ledger reconciles to exactly `4` operations (`2` seed + `1` holder + `1` contender) and `12` parts.

### Phase C — process-kill recovery (`C1`–`C4`)

Runs four disposable scenarios, each on a **fresh database seeded with 2 prior committed operations**:

1. `C1-crash-before-commit`: `SIGKILL` after `BEGIN IMMEDIATE` and inserts before `COMMIT` — prior seeded commits must survive; uncommitted operation and its 3 child rows must be absent.
2. `C2-crash-after-commit`: `SIGKILL` after `COMMIT` and parent acknowledgement — prior seeded commits and the acknowledged commit must survive.
3. `C3-uncertain-ack`: `COMMIT` followed immediately by self-`SIGKILL` before sending IPC acknowledgement — parent tracks it as `outcomeUnknownBeforeRecovery` and reconciles it against the ledger after recovery.
4. `C4-kill-holder-with-waiter`: holder acquires `BEGIN IMMEDIATE` and signals `lock-held`; waiter probes `BEGIN IMMEDIATE` with `PRAGMA busy_timeout=0`, confirms `SQLITE_BUSY`, restores the configured timeout, and sends `busy-observed`; parent kills the holder immediately after that confirmed probe. The harness verifies probe → kill → retry commit ordering and ledger integrity. It does **not** claim to observe the waiter already blocked inside SQLite's busy handler when the kill occurs.

Each scenario records PRAGMAs before and after recovery, `-wal`/`-shm` presence and byte sizes before and after recovery, `PRAGMA quick_check`, `PRAGMA foreign_key_check`, and relational ledger reconciliation. Recovery checks run in a separate verifier process. C3's uncertain commit is counted as reconciled only after the exact operation ID and all three expected child payloads are observed. This tests process termination at selected transaction boundaries; it is **not** a power-loss, kernel-crash, filesystem-failure, or full Antigravity-host crash test.

### Phase D — real multi-process lease/fencing harness

Run the separate real-process harness with:

```bash
node experiments/tu-2/phase-d-harness.mjs
```

The harness uses independent Node child processes and SQLite connections. Its acceptance matrix explicitly maps protocol D1–D8; D5 OS PID-reuse identity remains untested and is not reported as PASS. The coordinator observes child-process exit independently from the SQLite heartbeat, captures a lease snapshot, and passes that evidence to the worker. The worker validates the exact owner/token/heartbeat snapshot inside `BEGIN IMMEDIATE`; stale or unknown observations fail closed, and a confirmed live owner cannot be evicted solely because its TTL expired.

The protocol's D1–D8 coverage is listed in [PHASE_D_REAL_REPORT.md](./PHASE_D_REAL_REPORT.md). Initial-acquisition, stale-write and write-ordering tests are supplemental cases, not substitutes for the protocol scenarios. Synthetic PID metadata is not evidence of OS PID-reuse detection or real process-start identity.

The earlier archived Phase D PASS (`phase-d-real-report.json`) predates these corrections and is historical only. The corrected harnesses have been re-executed on `HEAD` (`81b2499`, `2026-12-14`): Phases B/B5/C (`reports/tu2-bc-report-2026-12-14T20-05-11-618Z-e8175f67.json`) and Phase D IPC (`reports/phase-d-ipc-tests-3bb3dbf2-244e-41f9-b630-27d714d4bd68.json`) passed, and Phase D real (`reports/phase-d-real-report-6657d9a5-bac0-4fb0-9546-d28a7c420da4.json`) passed all 16 executed scenarios with verdict `PARTIAL_UNTESTED_D5`. Failure evidence is archived and the private temporary directory is retained on failure; cleanup occurs only after successful archival.

## Interpretation

- A failure is useful evidence; preserve the output and private temporary directory without silently tuning parameters until it passes.
- B/B5/C results remain limited to the exact workloads, local APFS filesystem, and runtime reported (Node `v26.14.0`, SQLite `3.54.1`, macOS `darwin 27.2.0 arm64`).
- **M1 vs. M3 scope:** Phases B/B5/C and Phase D (`D1`–`D4`, `D6`–`D8B`) are verified on `HEAD` (`81b2499`) and satisfy M1 SQLite persistence validation. **`D5` (OS PID reuse with differing OS process-start identity) remains explicitly `NOT_TESTED` and MUST NOT be presented as validated**; on `2026-12-14`, the Product Owner explicitly deferred `D5` to M3 (when portable OS process-start identity and liveness verification are designed/implemented). Phase A R1–R3 observations are limited to the documented IDE runtime run (inter-window routing and brutal host crash `R4` remain known unverified limits).
