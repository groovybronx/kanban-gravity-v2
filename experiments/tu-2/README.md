# TU-2 disposable SQLite harness

This harness is an experimental aid for **TU-2 only**. It is not V2 application code, does not alter V2 schemas, and does not authorize implementation.

## Safety boundary

- Creates a fresh directory under the operating system temporary directory.
- Creates and uses only `tu2-disposable.sqlite` inside that new directory.
- Does not accept a database path, workspace path, V1 path, or V2 data path from the command line.
- Deletes the temporary experiment directory on normal completion.
- If the process is forcibly terminated, the temporary directory may remain; remove only the exact `kg-tu2-*` directory printed by the harness after verifying its path.
- Do not modify the script to point at a real project database.

## Requirements

- Node.js **22.13 or newer**.
- The runtime must expose the built-in `node:sqlite` module. On runtimes where it is still gated, use the runtime's documented experimental flag.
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

The harness prints the temporary DB path, per-scenario metrics, integrity results, and a summary. Keep the complete terminal output as experiment evidence. Do not treat a successful local run as proof of Antigravity's actual process topology.

## What is exercised

### Phase B — SQLite contention

- Two and four independent Node child processes open the same newly-created database.
- Each worker uses WAL, `busy_timeout`, `BEGIN IMMEDIATE`, and bounded retry for explicit `SQLITE_BUSY` errors only.
- Each operation inserts one ledger row and three dependent rows in one transaction.
- Exact operation/child-row accounting and duplicate checks run after each workload.
- Retry counts, busy errors, accumulated retry wait, and maximum per-operation latency are reported.

This is a controlled contention baseline, not a production workload benchmark. The retry/error-code behavior must be checked against the exact Node version used in the Antigravity environment.

### Phase C — process-kill recovery

Three disposable cases are run:

1. Kill a worker after inserts but before commit: no operation or child row should survive.
2. Kill a worker after commit: the committed operation and child row should survive.
3. Commit and immediately self-terminate before acknowledgement: the committed row should survive despite the missing acknowledgement.

Each case runs `PRAGMA quick_check` and verifies the ledger. This tests process termination at selected transaction boundaries; it is **not** a power-loss, kernel-crash, filesystem-failure, or full Antigravity-host crash test.

### Phase D — lease decision-model fixture only

The script checks five decision cases, including a stale heartbeat while the owner is still alive, dead owner with matching identity, PID/start-identity mismatch, and a lost compare-and-swap race.

**Important:** this is only a pure decision-model fixture. It does not prove real process liveness, PID reuse protection, cross-platform process-start identity, or atomic lease reclamation in SQLite. Those remain explicit TU-2 evidence requirements and must not be marked passed based on this fixture.

## Evidence to retain

Record:
- OS and version;
- Node version and exact command;
- Antigravity version;
- whether Phase A observed one or multiple MCP server processes (record separately);
- full stdout/stderr;
- whether any manual rerun was needed;
- any runtime-specific errors, especially SQLite busy error shape.

Do not infer Phase A host topology from this standalone Node harness. Do not infer Phase D host-level correctness from the model fixture.

## Interpretation

- A failure is useful evidence; preserve the output and do not silently tune parameters until it passes.
- Do not change timeout, retry budget, workload, or transaction hold time without recording the changed configuration.
- Passing B/C establishes only the tested SQLite/runtime behavior for this environment and these workloads.
- TU-2 overall remains open until the host topology and all required lease/live-sibling/crash-recovery evidence in `../TU-2_EXPERIMENT_PROTOCOL.md` have been collected and reviewed.
