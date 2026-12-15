# Milestone 3 Walkthrough — Session Continuity, Context Transparency & Authorization

> **Milestone:** `M3` · **Branches:** `feat/m3-0..3`, `feat/m3-4-freshness-authorization`, `feat/m3-5-integration-acceptance` · **Date:** `2026-12-15`  
> **Plan:** [M3_IMPLEMENTATION_PLAN.md](./M3_IMPLEMENTATION_PLAN.md)

## 1. Summary of Implemented Deliverables (`M3-0` → `M3-5`)

1. **Governance & Evidence (`M3-0`, PR #14):**
   - Recorded `TU-1` documentation trust-boundary assessment in [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) (fail-closed posture for privileged operations until runtime host probe completes).
   - Recorded `TU-2 D5` process-identity assessment and synthetic `D5-2S` harness evidence (`5/5` scenarios) in [D5_PROCESS_IDENTITY_REPORT.md](../../experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md).
   - Approved `POD-08` (`Option A`: 3-tier supervision profile) and `POD-12` (`Option A`: non-destructive default retention in M3).

2. **Schema & Storage (`M3-1`, PR #14):**
   - Created [session.ts](../../src/shared/schemas/session.ts) with strict Zod contracts for `AgentSession`, `ExecutionRun`, `SessionCheckpoint`, `ContextSnapshot`, and `ContextRetrievalEvent`.
   - Created migration [0003_m3_session_continuity.ts](../../src/server/storage/migrations/0003_m3_session_continuity.ts) (`version: 3`, registered in `ALL_MIGRATIONS`) adding `agent_sessions`, `execution_runs` (with lease timestamps, `fencing_token`, monotonic `heartbeat_seq`, `owner_boot_id`, `owner_pid`, `owner_process_start_id`, and `parent_run_id`), `session_checkpoints`, `context_snapshots`, and `context_retrieval_events`.
   - Added repositories: [AgentSessionRepository.ts](../../src/server/storage/repositories/AgentSessionRepository.ts), [ExecutionRunRepository.ts](../../src/server/storage/repositories/ExecutionRunRepository.ts), [SessionCheckpointRepository.ts](../../src/server/storage/repositories/SessionCheckpointRepository.ts), and [ContextSnapshotRepository.ts](../../src/server/storage/repositories/ContextSnapshotRepository.ts).

3. **Session Lifecycle, Process Identity & Crash Recovery (`M3-2`, PR #14):**
   - Implemented portable OS process-start identity & liveness verification in [processIdentity.ts](../../src/server/runtime/processIdentity.ts) (`linux` `/proc/<pid>/stat` + boot ID, `darwin` `ps -o lstart=`, `win32` intentionally fail-closed).
   - Implemented [SessionService.ts](../../src/server/services/SessionService.ts) with `startSession`, `heartbeat` (fencing + monotonic `heartbeatSeq`), idempotent `checkpoint`, `endSession` (pause/blocked/awaiting_review/failed), and `recoverStaleRuns` (protects live sibling processes, detects PID reuse via changed start identity, links retry runs via `parentRunId`).

4. **Context Transparency & Audit (`M3-3`, PR #14):**
   - Implemented [ContextAssembler.ts](../../src/server/services/ContextAssembler.ts) assembling deterministic context bundles, persisting `ContextSnapshot` (`availableCountsJson`, `providedItemsJson` with exact SHA-256 content hashes and memory revision numbers, `tokenBudget`, `truncationDetailsJson`), excluding unapproved governed memory, and strictly separating `system_observed_retrieval` from `agent_reported_reference` in `ContextRetrievalEvent`.

5. **Read-Only Git, Checkpoint Freshness & Fail-Closed Authorization (`M3-4`, PR #15):**
   - Implemented read-only, workspace-confined [GitService.ts](../../src/server/services/GitService.ts) (strict allowlist `rev-parse` only; rejects path traversal, absolute paths, NUL bytes, and symlink escapes).
   - Implemented [CheckpointFreshnessService.ts](../../src/server/services/CheckpointFreshnessService.ts) detecting Git HEAD/branch drift, `staleIfPaths` mtime/SHA-256 drift, task drift, and memory revision drift.
   - Implemented server-side [AuthorizationService.ts](../../src/server/services/AuthorizationService.ts) enforcing `POD-08` Option A supervision tiers, rejecting untrusted agent principals, forged `VerifiedHumanPrincipal` objects, and advisory `_meta.ui.visibility` claims, auditing denials without leaking credentials, and keeping privileged human channels fail-closed by default in M3 (`TU-1`/`POD-09`).

6. **Hardened Shell Action Runner & End-to-End Acceptance (`M3-5`):**
   - Implemented [ActionRunnerService.ts](../../src/server/services/ActionRunnerService.ts) wired strictly behind `AuthorizationService.assertAuthorized("shell_action_execute")` (fail-closed in M3), preserving V1 `SAFE_ENV_KEYS` environment allowlist, workspace directory validation, injection-safe POSIX template quoting, bounded timeout, POSIX process-group termination (`SIGTERM` → `SIGKILL`), UTF-8 safe `64 KiB` (`65_536` bytes) output cap, `TimelineEvent(category: "shell")` auditing, zero automatic retries, and leaving `Task.columnId` untouched.
   - Added unit/security suite [actionRunner.test.ts](../../tests/services/actionRunner.test.ts) and end-to-end M3 acceptance suite [m3Acceptance.test.ts](../../tests/integration/m3Acceptance.test.ts).

---

## 2. Verification Results (`2026-12-15`)

| Check      | Command             | Result                                           |
| :--------- | :------------------ | :----------------------------------------------- |
| TypeScript | `npm run typecheck` | **Passed** (`0` errors)                          |
| Build      | `npm run build`     | **Passed** (clean `dist/` output)                |
| Test Suite | `npm test`          | **Passed** (`17/17` test files, `104/104` tests) |

### Acceptance Criteria Traceability (`#8`, `#9`, `#11`, `#12`)

| Criterion | Description                                        | Automated Verification Evidence                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :-------- | :------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`#8`**  | Task interrupted & resumed using checkpoint        | [m3Acceptance.test.ts](../../tests/integration/m3Acceptance.test.ts) (`Acceptance #8`: real SQLite DB close/reopen on new `bootId`, dead owner recovered to `interrupted`, live sibling protected, resumed with `inheritedCheckpoint` + `parentRunId` + validated freshness) + [sessionLifecycle.test.ts](../../tests/services/sessionLifecycle.test.ts)                                                                                              |
| **`#9`**  | Another agent resumes same work with context       | [m3Acceptance.test.ts](../../tests/integration/m3Acceptance.test.ts) (`Acceptance #9`: Agent A pause handover to Agent B with `staleIfPaths` file edit + memory rev 2 drift detected as `stale` with `stale_path_modified` & `memory_revision_changed`, plus updated `ContextAssembler` bundle) + [gitAndCheckpointFreshness.test.ts](../../tests/services/gitAndCheckpointFreshness.test.ts)                                                         |
| **`#11`** | Operation requiring approval cannot bypass auth    | [m3Acceptance.test.ts](../../tests/integration/m3Acceptance.test.ts) (`Acceptance #11`: `AgentPrincipal`, forged `VerifiedHumanPrincipal`, and advisory `_meta.ui.visibility` denied across `AuthorizationService`, `TaskService.moveTask(done)`, `MemoryService`, and `ActionRunnerService`) + [authorizationService.test.ts](../../tests/services/authorizationService.test.ts) + [actionRunner.test.ts](../../tests/services/actionRunner.test.ts) |
| **`#12`** | System explains available vs provided vs retrieved | [m3Acceptance.test.ts](../../tests/integration/m3Acceptance.test.ts) (`Acceptance #12`: `session_start` → `ContextAssembler` snapshot with exact SHA-256 hashes & `availableCounts` → `memory_query` `system_observed_retrieval` → `session_checkpoint` `agent_reported_reference` → zero conflation + clean `PRAGMA integrity_check` & `foreign_key_check`) + [contextTransparency.test.ts](../../tests/services/contextTransparency.test.ts)        |

---

## 3. Known Limitations & Remaining Open Release Gates

In accordance with honest governance rules, M3 implementation is complete and verified for all non-privileged workstreams, while the following release gates remain explicitly **OPEN** and are **not** claimed as resolved:

1. **`G0-A` — `TU-1` Runtime Host Probe (OPEN):** Only the documentation-based trust-boundary assessment has been completed ([TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md)). Empirical probing on a disposable Antigravity host is still pending.
2. **`G0-B` — `POD-09` Privileged Human Channel (BLOCKED BY DESIGN in M3):** Until `TU-1` runtime evidence proves a trustworthy host-mediated or authenticated local IPC channel and the PO approves `POD-09`, `AuthorizationService` defaults to `humanChannel.enabled = false` and all privileged operations (`task_move_to_done`, governed memory approval/rejection/deprecation/overwrite, `run_approve`, `entity_hard_delete`, `shell_action_execute`, `project_admin`, `workflow_admin`) remain fail-closed.
3. **`G0-C` — `TU-2 D5` Genuine OS PID Reuse Verification (OPEN):** `processIdentity.ts` is unit-tested (`23/23` tests) and synthetic `D5-2S` passes (`5/5` harness scenarios in [D5_PROCESS_IDENTITY_REPORT.md](../../experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md)), but genuine OS-level PID wraparound/reuse remains `NOT_TESTED`. On `win32`, automatic stale-run interruption intentionally fails closed.
4. **`TU-4` — `ContextSnapshot` Retention & Pruning (Post-M3, Non-Blocking):** Under `POD-12` Option A, destructive snapshot pruning remains disabled by default in M3 until `TU-4` validates retention thresholds.
