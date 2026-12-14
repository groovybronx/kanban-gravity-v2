# TU-2 — Multi-Process SQLite Contention & Lease Recovery Experiment Protocol

**Status:** Executed on `HEAD` (`81b2499`, `2026-12-14`) — Phases A (IDE R1–R3), B (`B1`–`B4`), B5, C (`C1`–`C4`), and Phase D real (`D1`–`D4`, `D6`–`D8B` + IPC `T1`–`T7`) passed; **`D5` (OS PID reuse) remains explicitly `NOT_TESTED` (not validated; deferred by PO on `2026-12-14` to M3)**; Phase A inter-window routing (`R1`) and brutal host crash (`R4`) remain known scope limits.  
**Baseline:** `4955fdebcfc76c39efebee008e77f313eed5637b` (verified rerun on `81b2499`)  
**Evidence:** [PHASE_A_DOC_ANALYSIS.md](./tu-2/PHASE_A_DOC_ANALYSIS.md), [PHASE_A_RUNTIME_REPORT.md](./tu-2/PHASE_A_RUNTIME_REPORT.md), [PHASE_D_REAL_REPORT.md](./tu-2/PHASE_D_REAL_REPORT.md), [tu2-bc-report-2026-12-14T20-05-11-618Z-e8175f67.json](./tu-2/reports/tu2-bc-report-2026-12-14T20-05-11-618Z-e8175f67.json), [phase-d-real-report-6657d9a5-bac0-4fb0-9546-d28a7c420da4.json](./tu-2/reports/phase-d-real-report-6657d9a5-bac0-4fb0-9546-d28a7c420da4.json), [phase-d-ipc-tests-3bb3dbf2-244e-41f9-b630-27d714d4bd68.json](./tu-2/reports/phase-d-ipc-tests-3bb3dbf2-244e-41f9-b630-27d714d4bd68.json)  
**Scope:** Empirical investigation only. No application implementation and no use of V1 or real V2 project databases.

## 1. Purpose

TU-2 must establish whether the V2 persistence and session-continuity assumptions remain safe when more than one independent process can access the same SQLite database.

The investigation has three separate questions:

1. **Host topology:** What MCP server process topology does Antigravity actually create across multiple workspace windows?
2. **SQLite correctness:** Can independent Node.js processes safely perform concurrent transactions against one local SQLite WAL database without corruption, lost acknowledged commits, or partial transactions?
3. **Run ownership and recovery:** Can one process reliably distinguish its own runs, a live sibling process, and a genuinely dead process without falsely interrupting another process's active run?

These questions must be reported independently. Passing SQLite contention tests does not validate lease recovery. Observing one Antigravity server process does not prove that multiple processes cannot occur in another supported configuration.

## 2. Safety boundaries

- Never open, write, checkpoint, migrate, or otherwise manipulate a V1 database.
- Never point the harness at a real V2 project database or the normal plugin data directory.
- All write, crash, and recovery tests use a newly created disposable directory and database file.
- The harness must print and verify the absolute database path before starting child writers. Abort unless the path is inside the explicitly created temporary experiment directory.
- Use a unique experiment ID and database filename for every run. Do not reuse a database after an interrupted experiment.
- Do not run destructive tests against Antigravity's own live database. Host topology inspection is observational only.
- Record OS, architecture, filesystem location/type, Node version, SQLite version, and Antigravity version. This protocol initially covers a local filesystem; network filesystems and synchronized folders are out of scope unless tested separately.
- A test failure must preserve its logs and disposable database for diagnosis. Cleanup is a separate explicit step.

## 3. Critical terminology correction: process identity is not OS boot identity

The current documents use `bootId` in ways that can be read as either an OS boot identifier or a server-process instance identifier. Those meanings are not interchangeable.

- **OS boot ID:** Identifies the operating-system boot session. Multiple Node processes on the same machine share it. It cannot distinguish sibling server processes.
- **Server instance ID:** A cryptographically random UUID generated once when a server process starts. It distinguishes one server-process lifetime from another.
- **PID:** The operating-system process identifier. It is useful for diagnostics and liveness checks, but can be reused after a process exits.
- **Process start identity:** A platform-specific process start timestamp/token, where available, used with PID to reduce PID-reuse ambiguity.
- **Heartbeat:** A persisted timestamp updated by the owner while it is active. It is evidence of recent activity, not by itself proof that a process is dead.

**Important:** `serverInstanceId !== currentServerInstanceId` only means “owned by another server instance.” It does not mean “owner is dead.” The existing shorthand `bootId !== self && heartbeatAge > RUN_LEASE_MS` must not be accepted as a safe recovery rule without a liveness design and empirical evidence.

The experiment must evaluate a candidate ownership tuple such as:

`ownerInstanceId + pid + processStartIdentity + hostBootId? + heartbeatAt`

This is a test candidate, not an approved schema decision. Do not silently convert it into an ADR or implementation requirement.

## 4. Experimental phases

### Phase A — Antigravity process topology (observational)

**Question:** Does Antigravity launch one MCP server per workspace window, or reuse/share a process?

Procedure:

1. Record a clean baseline process listing with Antigravity closed.
2. Launch Antigravity with one workspace window and allow the Kanban Gravity plugin to initialize.
3. Identify the relevant MCP server process using executable path, command line, parent PID, process start time, and open-file information where available. Do not record environment variables or command-line secrets.
4. Open a second independent workspace window using the same plugin installation.
5. Repeat the process observation. Record whether the server PID is reused, a second server process appears, or the topology is ambiguous.
6. Close only the second window and observe process lifecycle; then close the first window and observe again.
7. Repeat once to rule out a one-off startup artifact.
8. Do not infer shared database access merely from a shared plugin installation. Record database path/open-file evidence only if it can be observed without reading or changing database contents.

Record a table with: window count, server PID(s), parent PID(s), process start identity, executable/entrypoint, observed database path (if available), and confidence.

**Phase A outcomes:**

- A1: one server process demonstrably shared by both windows;
- A2: separate server process per window;
- A3: mixed/conditional topology;
- A4: inconclusive (insufficient process or database-path evidence).

A1 does not remove the need for Phase B. A2 makes multi-process safety a normal operating condition. A4 must remain explicitly inconclusive.

### Phase B — SQLite multi-writer contention

**Question:** Can two or more independent processes safely write to the same disposable local WAL database?

Harness requirements:

- Node.js `>= 22.13.0`, using built-in `node:sqlite` and `DatabaseSync`.
- One parent coordinator and at least two independent child Node processes. Each child must open its own database connection; no shared in-memory connection or in-process promise queue.
- Database journal mode must be queried after setting WAL; record the actual returned mode.
- Record `PRAGMA busy_timeout`, `PRAGMA synchronous`, `PRAGMA foreign_keys`, and SQLite version from every child.
- Use a deterministic schema with an operation ledger and rows written by each worker. Every logical operation has a globally unique operation ID.
- Each transaction uses `BEGIN IMMEDIATE`, performs a small multi-row mutation, validates its own invariant, and commits.
- Inject a configurable delay while holding the write transaction to create contention.
- Test both no-retry baseline and a bounded retry policy. Only `SQLITE_BUSY` is eligible for bounded retry with capped exponential backoff, jitter, and a finite total deadline/attempt budget. `SQLITE_LOCKED` is a distinct non-retryable class and must be counted separately. Never retry arbitrary SQL or constraint errors.
- A transaction must be retried as a whole after rollback; never retry only the last statement of a failed transaction.
- The parent must distinguish attempted, committed-and-acknowledged, rolled-back, retry-exhausted, and outcome-unknown operations.

Workloads:

| Workload | Processes |                        Operations | Purpose                                    |
| -------- | --------: | --------------------------------: | ------------------------------------------ |
| B1       |         2 |                          500 each | Minimum contention and accounting baseline |
| B2       |         2 |                        2,000 each | Sustained contention                       |
| B3       |         4 |                        1,000 each | Higher writer contention                   |
| B4       |         2 | 500 each, longer transaction hold | Busy timeout and retry behavior            |

Run each workload at least three times with a fresh database. Do not tune the retry policy between repetitions without recording a new configuration.

Assertions after clean shutdown:

- `PRAGMA quick_check` returns `ok`.
- Every acknowledged committed operation exists exactly once in the operation ledger.
- No operation is partially applied (all rows/invariants for an operation are present together or absent together).
- No duplicate operation IDs.
- The total operation accounting reconciles exactly; unexplained outcome-unknown operations fail the run.
- Constraint violations and non-busy SQL errors are surfaced, not hidden as contention.
- Report throughput, transaction latency P50/P95/P99, busy/locked count, retry count, retry exhaustion, transaction hold duration, and total elapsed time.

Do not declare success solely because the process exits with code zero.

### Phase C — Transaction interruption and WAL recovery

**Question:** What survives if a process is terminated at controlled points in a transaction?

Use a fresh disposable database for every scenario. The parent coordinator must use explicit IPC barriers so the kill point is deterministic.

| Scenario | Kill point                                                                           | Expected result                                                                                                             |
| -------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| C1       | After `BEGIN IMMEDIATE` and partial uncommitted writes, before COMMIT                | Transaction's uncommitted changes absent after recovery; prior acknowledged commits intact                                  |
| C2       | After COMMIT returns successfully, after parent records acknowledgement              | All acknowledged rows intact after recovery                                                                                 |
| C3       | Immediately after COMMIT returns but before the child can send its acknowledgement   | Outcome may be unknown to the parent; database must be internally consistent and ledger must reveal whether commit occurred |
| C4       | During a held write transaction while another process is waiting for the writer lock | Killed transaction rolls back; surviving writer proceeds within bounded time or reports a bounded, explicit failure         |

After each restart:

1. Open the database with a fresh process.
2. Record journal mode and WAL/SHM file presence before and after recovery.
3. Run `PRAGMA quick_check` and a full operation-ledger reconciliation.
4. Verify all acknowledged commits remain and all uncommitted partial transactions are absent.
5. Record whether the waiting writer resumed, timed out, or required restart.

**Interpretation limit:** SIGKILL of one child process tests process termination, not power loss, kernel panic, storage-controller failure, or sudden machine shutdown. Do not describe C1–C4 as proof of full host-crash durability. Durability claims must state the tested `synchronous` setting and filesystem/storage environment.

### Phase D — Lease ownership and live-sibling protection

**Question:** Can recovery interrupt only genuinely abandoned runs?

Use a disposable schema representing server instances, sessions, and execution runs. Do not use production services or the application database.

Candidate test data:

- Process A and Process B each create a unique server instance ID.
- Both processes share the same simulated OS boot ID.
- Each process records its PID and process-start identity.
- Process B owns a run and updates its heartbeat at a configurable interval.
- Process A performs recovery scans while B remains alive.
- The recovery decision is executed transactionally and records the exact evidence and reason.

Scenarios (these IDs are the protocol acceptance cases; supplemental harness cases must use separate IDs):

| Scenario | Setup                                                                               | Required result                                                                                            |
| -------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| D1       | A and B alive; B heartbeat fresh; A scans                                           | B's run remains running                                                                                    |
| D2       | A and B alive; B heartbeat delayed but still inside configured grace                | B's run remains running                                                                                    |
| D3       | B is terminated; heartbeat becomes older than lease; A scans                        | B's run may become interrupted only after independent liveness and lease policy both classify it stale     |
| D4       | B is terminated and a replacement process starts with a new instance ID             | Old B run is recoverable; replacement process does not inherit ownership implicitly                        |
| D5       | PID value is genuinely reused and process-start identity differs                    | Old process must not be mistaken for the new process; synthetic PID metadata alone is not a pass           |
| D6       | Both processes are alive on the same OS boot but have different server instance IDs | Neither process may mark the other's run stale merely because IDs differ                                   |
| D7       | Heartbeat writer is temporarily delayed by SQLite contention                        | Recovery must not falsely interrupt a live owner during the defined grace period                           |
| D8       | Recovery scan races with a heartbeat update in both orderings                       | Transactional ordering must produce one deterministic outcome; no stale decision based on an obsolete read |

Initial acquisition races, stale-write fencing and write-vs-takeover ordering are supplemental cases and must not be labelled D1–D8.

The harness must include an independent liveness oracle for the child processes (parent-observed process state plus process-start identity where supported). The test must not use the same heartbeat value both as the only evidence of death and as the only evidence that the lease is healthy.

Candidate safety rule to evaluate:

- A different server instance ID means “foreign owner,” not “dead owner.”
- A fresh heartbeat means “do not recover.”
- An expired heartbeat alone is insufficient if the owner process can still be independently confirmed alive; define a grace/reconciliation policy for delayed heartbeats.
- PID checks must account for PID reuse; a PID alone is not a durable identity.
- The final stale transition must be guarded by a transaction and a compare-and-set condition against the exact owner identity and heartbeat value that was inspected.
- If liveness is ambiguous, prefer leaving the run recoverable/marked suspect for a later scan over falsely interrupting a live run.

This candidate rule is for experimental evaluation and does not settle the final ADR-06 design.

## 5. Configuration matrix

Every run must record:

- Node version and `node:sqlite` availability;
- SQLite library version;
- OS version, architecture, filesystem and whether the DB is on local or network/synced storage;
- number of writer processes;
- journal mode;
- `busy_timeout`;
- `synchronous`;
- retry policy and deadline;
- transaction size and artificial hold duration;
- heartbeat interval, lease duration, and recovery grace period;
- number of repetitions and random seed (if randomized delays are used).

At minimum, test the proposed `busy_timeout = 5000 ms` configuration. Do not treat 5 seconds as a validated optimum merely because it is specified today. Compare a no-retry baseline with one bounded retry policy; do not endlessly tune until a run happens to pass.

## 6. Pass/fail rules

TU-2 is not a single Boolean test. Report a result for each phase.

**Phase A — Topology**

- Pass only when process topology is repeatable and the evidence is sufficient to identify the relevant server process(es).
- Otherwise report inconclusive, not pass.

**Phase B — Concurrent SQLite writes**

- Pass only with zero corruption, zero missing acknowledged commits, zero partial transactions, exact ledger reconciliation, and bounded handling of contention across all repetitions.
- A retry-exhausted operation is not automatically database corruption, but it is a workload failure and must be reported.

**Phase C — Process interruption**

- Pass only when transaction atomicity and recovery assertions hold for every controlled kill point.
- C3 must explicitly reconcile the unknown acknowledgement boundary rather than count it as a lost acknowledged commit.

**Phase D — Lease safety**

- Pass only if no live sibling run is falsely interrupted in D1, D2, D6, D7, or D8, and genuinely dead-owner recovery works in D3/D4 without PID-reuse confusion in D5.
- Any false interruption is an unconditional failure of the candidate lease algorithm.

**Overall TU-2**

- Do not report TU-2 as passed unless B, C, and D pass. A must be reported separately and used to characterize the host deployment topology.
- If B/C pass but D fails, SQLite concurrency may be viable while the proposed session-recovery model is not.
- If only A1 (single shared server) is observed, retain multi-process tests as a robustness test; do not infer that independent processes are impossible.
- A failure must lead to a documented architecture adjustment and a targeted rerun, not a softened acceptance criterion.

## 7. Required evidence and deliverables

For each phase, retain:

1. Exact command and harness revision.
2. Environment/configuration record.
3. Timestamped parent and child logs, with process IDs and server instance IDs.
4. Raw operation ledger and reconciliation summary.
5. SQLite integrity/quick-check output.
6. Per-run metrics and failures.
7. A concise result: Pass / Fail / Inconclusive, with limitations.

Create a results report only after the experiments have actually run. It must distinguish observed facts, inferred conclusions, and unresolved limitations.

## 8. Explicit non-goals

TU-2 does not validate:

- Antigravity human authentication or privileged UI authorization (TU-1 / POD-09);
- workspace picker behavior (TU-3);
- ContextSnapshot retention (TU-4);
- FTS5 semantic retrieval quality (ADR-05);
- power-loss durability or network-filesystem behavior unless separately tested;
- application-level correctness of every V2 DAO or MCP tool.

## 9. Decision record after experiments

After evidence is reviewed, update ADR-02 / ADR-06 and the TU-2 sections only as needed. Do not pre-approve an implementation design in this protocol. In particular, do not claim that `bootId + PID + heartbeat` is safe until the experiment supports a precise definition of each identity field, stale-owner rule, race handling, and recovery transaction.
