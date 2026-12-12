# TU-2 disposable SQLite harness

This harness is an experimental aid for **TU-2 only** (hardened for **Phases B and C**; Phase D remains a decision-model fixture only). It is not V2 application code, does not alter V2 schemas, and does not authorize implementation.

## Safety boundary and evidence preservation

- Creates a unique root directory `kg-tu2-*` under the operating system temporary directory (`os.tmpdir()`).
- Creates a fresh subdirectory and unique `<runId>.sqlite` database file for every Phase B repetition and every Phase C scenario.
- Refuses any external or path-related CLI flags in parent mode (`--db`, `--root`, `--dir`, `--path`, `--file`, `--workspace`, `--v1`, `--v2`).
- Explicitly verifies in both parent and `--worker` modes that the target database path resolves strictly inside `os.tmpdir()/kg-tu2-*`.
- Writes structured JSON logs to stdout and `<harnessRoot>/harness.log`.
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

The harness prints environment metadata, per-run PRAGMA and SQLite version inspections, Phase B workload comparisons, Phase C recovery reports, Phase D model checks, and a final `summary` JSON line. Keep the complete terminal output as experiment evidence. Do not treat a successful local run as proof of Antigravity's actual process topology.

## What is exercised

### Phase B — SQLite contention

Implements workloads `B1`–`B4` from `../TU-2_EXPERIMENT_PROTOCOL.md`:

- **Workloads:**
  - `B1`: 2 processes × 500 ops (`holdMs = 1`)
  - `B2`: 2 processes × 2,000 ops (`holdMs = 1`)
  - `B3`: 4 processes × 1,000 ops (`holdMs = 1`)
  - `B4`: 2 processes × 500 ops (`holdMs = 8`, longer write-lock hold)
- **Policies compared per workload:**
  - `no-retry` baseline (`maxAttempts = 0`)
  - `bounded-retry` (`maxAttempts = 8`, `retryDeadlineMs = 10000`, capped exponential backoff with jitter)
- **Repetitions & isolation:** at least 3 repetitions per `(workload, policy)` pair, each on a fresh disposable database.
- **Configuration & PRAGMAs:** `WAL`, `synchronous=NORMAL`, `busy_timeout >= 5000 ms`, `foreign_keys=ON`, queried and recorded from both init and every worker alongside `sqlite_version()`.
- **Retry classification:** retries only recognized SQLite contention errors (`SQLITE_BUSY` primary/extended `errcode & 0xff === 5` and `SQLITE_LOCKED` `errcode & 0xff === 6`); constraint, syntax, and other non-busy errors fail immediately. Full transactions are rolled back (without swallowing unexpected rollback errors) and retried from `BEGIN IMMEDIATE`.
- **Integrity & metrics:** checks `PRAGMA quick_check`, `PRAGMA foreign_key_check`, exact per-worker operation counts, `1:3` `operations`↔`operation_parts` atomicity, zero orphans/duplicates, and reports P50/P95/P99/max latency, throughput, elapsed time, and `attempted` / `committedAcknowledged` / `rolledBack` / `retryExhausted` / `outcomeUnknown` accounting.

### Phase C — process-kill recovery

Runs four disposable scenarios, each on a **fresh database seeded with 2 prior committed operations**:

1. `C1-crash-before-commit`: `SIGKILL` after `BEGIN IMMEDIATE` and inserts before `COMMIT` — prior seeded commits must survive; uncommitted operation and its 3 child rows must be absent.
2. `C2-crash-after-commit`: `SIGKILL` after `COMMIT` and parent acknowledgement — prior seeded commits and the acknowledged commit must survive.
3. `C3-uncertain-ack`: `COMMIT` followed immediately by self-`SIGKILL` before sending IPC acknowledgement — parent tracks it as `outcomeUnknownBeforeRecovery` and reconciles it against the ledger after recovery.
4. `C4-kill-holder-with-waiter`: `SIGKILL` a holder inside an uncommitted `BEGIN IMMEDIATE` while a second independent writer process is waiting on the lock — holder's transaction must roll back cleanly, prior seeded commits must remain intact, and the surviving waiter must proceed and commit atomically.

Each scenario records PRAGMAs before and after recovery, `-wal`/`-shm` presence and byte sizes before and after recovery, `PRAGMA quick_check`, `PRAGMA foreign_key_check`, and full relational ledger reconciliation. This tests process termination at selected transaction boundaries; it is **not** a power-loss, kernel-crash, filesystem-failure, or full Antigravity-host crash test.

### Phase D — lease decision-model fixture only (out of scope for this batch)

The script checks five pure in-memory decision cases (`runLeaseModelChecks`), including stale heartbeat while owner is alive, dead owner with matching identity, PID/start-identity mismatch, and a lost compare-and-swap race.

**Important:** this is only a pure decision-model fixture and was intentionally left unimplemented at the process/SQLite level in this batch. It does not prove real process liveness, PID reuse protection, cross-platform process-start identity, or atomic lease reclamation in SQLite. Those remain explicit TU-2 evidence requirements in `../TU-2_EXPERIMENT_PROTOCOL.md`.

## Evidence to retain

Record:

- OS and version;
- Node version and exact command;
- Antigravity version;
- whether Phase A observed one or multiple MCP server processes (record separately);
- full stdout/stderr (and `<harnessRoot>/harness.log` if preserved on failure);
- whether any manual rerun was needed;
- any runtime-specific errors, especially SQLite busy/locked error shapes.

Do not infer Phase A host topology from this standalone Node harness. Do not infer Phase D host-level correctness from the model fixture.

## Interpretation

- A failure is useful evidence; preserve the output and preserved temporary directory without silently tuning parameters until it passes.
- Passing B/C establishes only the tested SQLite/runtime behavior for this environment and these workloads.
- TU-2 overall remains open until Phase A host topology and all required Phase D lease/live-sibling/crash-recovery evidence in `../TU-2_EXPERIMENT_PROTOCOL.md` have been collected and reviewed.
