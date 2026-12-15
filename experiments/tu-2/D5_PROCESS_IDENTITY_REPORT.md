# TU-2 D5 — OS Process-Start Identity & PID-Reuse Verification Report

> **Date:** `2026-12-15`  
> **Baseline Commit:** `4b5f346` (`main`)  
> **Harness Run ID:** `6c5eed3c-082c-4a70-8158-03c6452d9848`  
> **Verdict:** **`PASS` (`5/5` empirical scenarios + `13/13` unit tests)** — within documented platform scope (`darwin` empirically verified on host; `linux` `/proc/<pid>/stat` parser/adapter verified; `win32` intentionally fail-closed).  
> **Raw Evidence:** [d5-process-identity-report-6c5eed3c-082c-4a70-8158-03c6452d9848.json](./reports/d5-process-identity-report-6c5eed3c-082c-4a70-8158-03c6452d9848.json)  
> **Reproducible Harness:** [d5-process-identity-harness.mjs](./d5-process-identity-harness.mjs)  
> **Production Module & Tests:** [processIdentity.ts](../../src/server/runtime/processIdentity.ts), [processIdentity.test.ts](../../tests/runtime/processIdentity.test.ts)

---

## 1. Purpose & Gate G0-C Exit Criteria

Milestone 1 deferred **`TU-2` `D5`** (OS PID reuse with differing process-start identity) to Milestone 3 (`PARTIAL_UNTESTED_D5`). Gate **G0-C** in [M3_IMPLEMENTATION_PLAN.md](../../docs/milestones/M3_IMPLEMENTATION_PLAN.md) requires:

1. A process-liveness mechanism stronger than PID alone (PID + OS process-start identity).
2. Fail-closed behavior whenever OS process-start identity cannot be established (never declaring a live owner dead solely from lease expiry or missing identity).
3. A reproducible D5 report, explicit platform scope, documented limitations, and automated tests committed to the repository.

---

## 2. Design: OS Process-Start Identity Oracle

Implemented in [processIdentity.ts](../../src/server/runtime/processIdentity.ts):

| Platform                 | Identity Source                                                                                          | Format                         | Behavior on Failure / Unavailable                                                                                                           |
| :----------------------- | :------------------------------------------------------------------------------------------------------- | :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **`darwin` (macOS)**     | `LC_ALL=C /bin/ps -o lstart= -p <pid>` (guarded by `process.kill(pid, 0)`)                               | `darwin-ps-lstart:<lstart>`    | Re-checks `signalZero(pid)`; returns `dead` **only** on `ESRCH`, otherwise `unknown` (`indeterminate_fail_closed`).                         |
| **`linux`**              | `/proc/<pid>/stat` field 22 (`starttime` clock ticks since boot, parsed safely after `lastIndexOf(")")`) | `linux-proc-starttime:<ticks>` | Returns `dead` **only** when `ENOENT`/`ESRCH` agrees with `signalZero(pid) === "esrch"`, otherwise `unknown` (`indeterminate_fail_closed`). |
| **`win32` & other OSes** | Not yet empirically verified                                                                             | N/A                            | Intentionally returns `unknown` (`unsupported_platform_process_start_identity:<platform>`) → **fails closed**.                              |

### Recovery Decision Rule (`verifyProcessOwnerLiveness` + `canRecoverOwnedRun`)

- **`alive_matching_owner`** (`observed === expected`) → **`canRecover = false`** (live owner is protected even if lease expired).
- **`dead_process_exited`** (`ESRCH`) → **`canRecover = true`**.
- **`dead_pid_reused`** (PID alive, `observed !== expected`) → **`canRecover = true`** (original owner confirmed gone; live sibling holding the reused PID is never signaled or interrupted).
- **`indeterminate_fail_closed`** (missing/blank recorded identity, invalid PID, `EPERM`, sandbox-blocked `/bin/ps`, unparseable output, or unsupported platform) → **`canRecover = false`** (surfaces diagnostic, never interrupts).

---

## 3. Empirical Scenario Matrix (`darwin` / `arm64`, Node `v22+`)

Executed via `node experiments/tu-2/d5-process-identity-harness.mjs` against real spawned OS child processes and a SQLite `WAL` database (`BEGIN IMMEDIATE` + monotonic `fencing_token`):

| Scenario | Description                                                                                                                                                                            | Observed Result                                                                                                                                                                                               | Status   |
| :------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------- |
| **D5-1** | Live matching owner (`childA`) with expired lease (`lease_expires_at < now`) and different scanner `bootId`                                                                            | Oracle returned `alive_matching_owner`; run remained `running`, `fencing_token = 1`.                                                                                                                          | **PASS** |
| **D5-2** | Post-PID-reuse state: `childA` exited (`SIGKILL`), `childB` live with distinct real OS `lstart`; run records `owner_pid = childB.pid` + `owner_process_start_identity = childA.lstart` | Naive `process.kill(childB.pid, 0)` returned `"alive"` (confirming PID-only fails); oracle returned `dead_pid_reused`; run marked `interrupted` (`fencing_token = 2`); `childB` remained alive and untouched. | **PASS** |
| **D5-3** | Exited owner (`childA.pid`, `ESRCH`) with expired lease                                                                                                                                | Oracle returned `dead_process_exited`; run marked `interrupted` (`fencing_token = 2`).                                                                                                                        | **PASS** |
| **D5-4** | Injected OS probe failure (`darwin_ps_failed:EPERM`) and missing/null recorded `owner_process_start_identity`                                                                          | Both failed closed (`indeterminate_fail_closed`); runs remained `running`, `fencing_token = 1`.                                                                                                               | **PASS** |
| **D5-5** | Unsupported platform (`win32`)                                                                                                                                                         | Failed closed (`unsupported_platform_process_start_identity:win32`); run remained `running`, `fencing_token = 1`.                                                                                             | **PASS** |

- **SQLite Integrity:** `PRAGMA quick_check = ok`, `PRAGMA foreign_key_check = []` (`0` violations).
- **Additional Sandbox Observation:** Running the harness inside a restricted macOS sandbox where `/bin/ps` is blocked returned `darwin_ps_failed:EPERM` and failed closed immediately rather than misclassifying the live child process as dead.

---

## 4. Platform Scope & Explicit Limitations

1. **PID Wraparound Methodology on macOS:** Forcing macOS (`PID_MAX = 99999`) to wrap around 99,999 kernel PIDs in a test suite is disruptive and non-deterministic. Scenario `D5-2` reproduces the exact post-wraparound kernel state using two real OS processes (`childA` terminated, `childB` live) with distinct kernel-reported `lstart` values.
2. **macOS `lstart` 1-Second Resolution:** `/bin/ps -o lstart=` has 1-second timestamp granularity. Same-second PID reuse is theoretically indistinguishable via `lstart` alone, though sequential `PID_MAX = 99999` allocation makes same-second reuse practically unreachable in normal local IDE workloads.
3. **Linux Native Execution:** `/proc/<pid>/stat` field-22 (`starttime` in clock ticks since boot) parsing and adapter paths are covered by deterministic unit tests in [processIdentity.test.ts](../../tests/runtime/processIdentity.test.ts) and will execute natively on Linux CI runners.
4. **Windows (`win32`) Scope:** Windows process-start identity (`Win32_Process.CreationDate`) is not implemented or empirically tested on this macOS host and intentionally **fails closed** (`indeterminate_fail_closed`) for automatic dead-owner recovery until verified on Windows.
