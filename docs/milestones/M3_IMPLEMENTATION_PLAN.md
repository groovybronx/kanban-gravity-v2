# Milestone M3 — Session Continuity, Context Transparency & Authorization

> **Status:** Proposed implementation plan  
> **Baseline:** `main` at `77201ce14d032532e27c7ab7352e185b8589dca5`  
> **Scope:** M3 acceptance criteria #8, #9, #11 and #12, as referenced by the V2 roadmap.  
> **Important:** This document plans M3; it does not claim that M3 functionality is implemented. Product decisions and host/runtime investigations marked pending remain gates.

## 1. Goal

Deliver reliable, auditable session continuity for agent work while making context delivery transparent and enforcing privileged actions at the server boundary.

M3 must ensure that:

- work can be resumed from a durable checkpoint after a normal pause, process restart, or failure;
- stale workspace, task, and memory state is detected before continuation;
- a live sibling process is never interrupted merely because a heartbeat expired;
- the system distinguishes context that was available, actually provided, explicitly retrieved, and agent-reported as referenced;
- model-accessible operations cannot approve governed memory, approve runs, complete tasks, delete entities, or execute shell actions;
- privileged human operations remain disabled unless a trustworthy human authorization channel has been experimentally established.

## 2. Non-goals

Unless explicitly added through an approved scope change, M3 does not:

- implement the full React product UI or the complete 37-tool MCP contract;
- expose private host transcripts or model chain-of-thought;
- treat `_meta.ui.visibility: ["app"]`, client-supplied actor identity, or a token embedded in an MCP-readable resource as authentication;
- enable privileged shell execution or destructive actions over an untrusted shared stdio channel;
- introduce semantic/vector memory search (tracked separately under ADR-05);
- implement a configurable memory-theme editor.

## 3. Mandatory pre-implementation gates

Do not start privileged authorization implementation or claim secure session recovery until the relevant evidence is recorded.

### Gate G0-A — TU-1: Antigravity host trust boundary

Run the documented isolated, read-only host probe in a disposable environment. Record raw evidence for:

1. whether app-only tools are absent from the model tool catalog and whether direct model invocation is blocked;
2. whether the server receives trustworthy caller attribution or a host-mediated human confirmation/elicitation;
3. whether `_meta` or `getHostContext()` contains a host-attested session identity;
4. whether loopback IPC is reachable from the UI WebView and, separately, whether credentials can be delivered through a channel inaccessible to model callers;
5. whether resource-update notifications are delivered;
6. whether `ui/message(target: "new")` reliably returns a conversation ID in supported UI modes.

**Evidence rule:** Network reachability and UI metadata alone do not prove human origin or authorization.

**Exit:** A written TU-1 report labels every capability as confirmed by official documentation, confirmed experimentally, assumed but unverified, or unsupported/unavailable.

### Gate G0-B — POD-09: privileged human channel decision

Obtain explicit Product Owner approval after TU-1.

- If host isolation and trusted human confirmation are experimentally proven, document the exact enforcement mechanism and its limitations.
- Otherwise, evaluate a dedicated localhost IPC path against the complete trust requirements in the target architecture: loopback-only binding, per-boot secret delivered out-of-band, strict Host/Origin checks, authenticated requests, replay protection, and server-side authorization.
- If no trustworthy path can be proven, keep sensitive privileged operations blocked. Do not substitute a client-side check.

**Exit:** POD-09 is approved and the selected trust model has a threat model plus negative tests. If the result is “no trusted channel available”, blocked operations and product limitations are explicitly documented.

### Gate G0-C — TU-2 D5: process identity

Complete the deferred real-runtime test for PID reuse with differing process-start identity. The process-liveness implementation must use an identity stronger than PID alone (for example, PID plus OS process start identity where supported), and must fail closed when identity cannot be established.

**Exit:** Reproducible D5 report, platform scope, limitations, and tests committed. A live owner must never be declared dead solely from lease expiry. Gate closure additionally requires an observed kernel PID reuse with a distinct start identity (synthetic metadata mismatch does not qualify), unless the acceptance criterion is explicitly changed by Product Owner decision.

### Gate G0-D — Product decisions and retention

Obtain explicit Product Owner decisions for:

- **POD-08:** default supervision profile;
- **POD-12:** retention/archival policy for temporary context snapshots, retrieval payloads, idempotency keys, and raw shell output.

Approval of POD-12 Option A does not lift the pruning hold: implement no destructive retention job until `TU-4` validates concrete thresholds and the Product Owner explicitly selects them; do not silently assume a default policy. Permanent `TimelineEvent` history and `MemoryRevision` lineage must not be pruned by operational retention.

## 4. Proposed implementation phases

### Phase 1 — Domain model, schemas, and migrations

**Scope**

- Define Zod schemas and typed domain models for `AgentSession`, `ExecutionRun`, `SessionCheckpoint`, `ContextSnapshot`, and `ContextRetrievalEvent`.
- Define lifecycle enums, ownership fields, timestamps, lease/heartbeat fields, checkpoint freshness, staleness reasons, and attribution confidence.
- Add a forward-only SQLite migration with foreign keys, uniqueness constraints, indexes, and transaction-safe defaults.
- Add repositories with explicit transaction boundaries; do not put policy decisions in repositories.
- Add migration rollback/failure tests using the existing storage test conventions.

**Candidate code locations**

- `src/shared/schemas/session.ts` (or the established shared-schema convention)
- `src/server/storage/migrations/0003_m3_session_continuity.ts`
- `src/server/storage/repositories/AgentSessionRepository.ts`
- `src/server/storage/repositories/ExecutionRunRepository.ts`
- `src/server/storage/repositories/SessionCheckpointRepository.ts`
- `src/server/storage/repositories/ContextSnapshotRepository.ts`

**Exit criteria**

- Fresh database migration and upgrade from the latest M2 schema both pass.
- Foreign-key, uniqueness, invalid-state, and transaction rollback tests pass.
- Historical M1/M2 data and memory revision immutability remain intact.

### Phase 2 — Session lifecycle and continuity

**Scope**

- Implement `SessionService` operations for session start, checkpoint, and end.
- Create a durable checkpoint at pause, blocked, awaiting-review, and failed boundaries; allow explicit checkpoints at meaningful milestones.
- Persist objective, current state, completed work, recent actions, decisions, assumptions, blockers, memory revision references, next safe action, Git branch/head, and stale-path metadata.
- Implement run lifecycle and ownership using `bootId`, process identity, lease expiry, heartbeat, and fencing.
- Recover a run as interrupted only when all required conditions hold: owner boot differs, lease expired, and independent process identity/liveness verification confirms the owner is no longer alive.
- Treat failed runs as terminal; retries create a new run linked by `parentRunId` and inherit the latest valid checkpoint/failure summary.
- Emit Timeline events for meaningful lifecycle transitions.

**Safety invariants**

- Lease expiry alone must never interrupt a process.
- A stale owner/fencing token must not mutate a run after ownership has moved.
- Ambiguous process identity must fail closed and surface an operational diagnostic, not guess.
- Checkpoint writes and corresponding lifecycle transitions must be atomic.

**Exit criteria**

- Pause/restart/resume, blocked resume, failed retry, stale-owner rejection, and concurrent sibling-process tests pass.
- No double ownership or lost committed checkpoint is observed under the supported concurrency model.
- Crash-recovery claims match the tested platforms and TU-2 evidence.

### Phase 3 — Context transparency

**Scope**

- Implement a deterministic `ContextAssembler` for `session_start` and `project_get_context`.
- Assemble ranked candidates from project instructions, tasks, memory, checkpoints, and other approved context sources.
- Enforce the caller's token budget; return explicit truncation information.
- Persist a `ContextSnapshot` with available counts and the exact provided items, including entity type/ID, revision, content hash, section, and token estimate.
- Record explicit tool retrievals as `system_observed_retrieval`.
- Record agent-declared memory references as `agent_reported_reference`; never label those as system-observed use.
- Provide scoped query/read paths for inspecting snapshots and retrieval events without exposing private host transcripts or chain-of-thought.

**Exit criteria**

- Snapshot contents exactly match the serialized context bundle.
- Available, Provided, Retrieved, and Agent-Reported Referenced states remain distinct in storage and API responses.
- Token budget is never exceeded according to the project's chosen tokenizer/estimator contract.
- Memory revision references and content hashes allow later drift inspection.
- Tests verify truncation, empty context, deterministic ordering, retrieval attribution, and no unsupported “agent used this” claim.

### Phase 4 — Freshness and safe restoration

**Scope**

- On resume, validate checkpoint freshness against:
  - Git HEAD and declared stale paths (existence and modification metadata);
  - task state (column, blocked, archived);
  - referenced memory revisions.
- Mark stale checkpoints with explicit machine-readable reasons and human-readable diagnostics.
- Return a resume instruction requiring re-verification of affected files/rules; never silently treat stale state as current.
- Implement a read-only `GitService` for branch, HEAD, and path metadata.
- Keep filesystem inspection bounded to the configured workspace and reject path traversal/out-of-workspace paths.

**Exit criteria**

- Each drift source independently marks a checkpoint stale with the correct reason.
- A fresh checkpoint remains resumable.
- GitService performs no write operation and rejects paths outside the workspace.
- Tests cover missing paths, changed HEAD, changed task state, revised memory, and inaccessible workspace metadata.

### Phase 5 — Authorization and supervision

**Scope**

- Implement `AuthorizationService` as a server-side policy boundary used by services before state mutation.
- Define explicit actor, operation, resource, and decision inputs; do not trust agent-supplied `actorType`, role, permission, or channel claims.
- Enforce unconditional domain guards on model-accessible services:
  - no model approval/rejection/deprecation of governed memory or approved entries;
  - no model approval of an ExecutionRun;
  - no model transition into the `done` role;
  - no model hard-delete of protected entities;
  - no model shell execution or project/workflow administration.
- Implement the selected human channel only after G0-A/G0-B pass.
- Apply the approved POD-08 supervision profile. If POD-08 remains pending, keep the default profile explicitly unresolved rather than silently choosing one.
- Record authorization denials and privileged approvals in an auditable event trail without leaking credentials.

**Exit criteria**

- Direct service calls and MCP calls are both covered by authorization tests.
- Forged actor metadata, replayed requests, missing credentials, wrong origin, expired credentials, and unauthorized operations are rejected.
- If the host cannot provide a trustworthy human channel, privileged operations remain unavailable by design.
- No test treats UI visibility metadata as server authorization.

### Phase 6 — Integration, resilience, and release

**Scope**

- Integrate session, context, memory, task, timeline, authorization, GitService, and existing actionRunner boundaries.
- Harden actionRunner invocation so command execution cannot be reached through model-accessible paths; preserve existing environment allowlist, timeout, process-group termination, and output caps, and test any changed behavior.
- Add end-to-end scenarios for pause/resume, agent handover, crash recovery, stale checkpoint, context audit, and privileged-action denial/approval.
- Add deterministic CI jobs for typecheck, build, unit tests, migration tests, and integration tests.
- Keep timing-sensitive benchmarks separate from required PR checks unless stable thresholds and environments are agreed.
- Update roadmap, architecture decisions, implementation walkthrough, and known limitations.

**Exit criteria**

- Acceptance criteria #8, #9, #11, and #12 have explicit test-to-requirement traceability.
- Required CI is green on the final M3 head commit.
- No unresolved critical/high authorization or data-integrity defect remains.
- TU/POD evidence and known platform limitations are linked from the milestone walkthrough.
- M3 is not marked complete solely because code is merged; acceptance evidence and documentation must also be complete.

## 5. Test matrix

| Area                 | Required scenarios                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration/storage    | Fresh install, M2 upgrade, FK constraints, rollback, corruption/failure path                                                                          |
| Session lifecycle    | Start, checkpoint, pause, blocked, awaiting review, end, failed                                                                                       |
| Ownership            | Heartbeat, lease expiry, fencing, stale owner, two live sibling processes, same-millisecond renewal vs. recovery ordering (monotonic `heartbeat_seq`) |
| Process identity     | PID reuse with changed process-start identity (TU-2 D5), unavailable identity fail-closed                                                             |
| Recovery             | Process restart, confirmed dead owner, live owner protection, retry parent linkage                                                                    |
| Checkpoint freshness | Git HEAD/path drift, task drift, memory revision drift, fresh checkpoint                                                                              |
| Context              | Exact provided payload, token budget, truncation, retrieval event, agent-reported reference                                                           |
| Authorization        | Direct service bypass attempts, forged actor, model approval denial, done/delete/shell denial                                                         |
| Human channel        | Host isolation/confirmation or IPC authentication, origin, replay, expiry, missing secret                                                             |
| Git/action runner    | Read-only Git behavior, workspace path confinement, shell invocation policy                                                                           |
| Integration          | Agent handover, interruption and resume, audit inspection, timeline consistency                                                                       |

## 6. Suggested delivery order and PR strategy

1. **PR M3-0 — Evidence and governance:** TU-1 report, TU-2 D5 report, POD-08/POD-09/POD-12 resolutions or explicit blocked status. No privileged feature enablement.
2. **PR M3-1 — Schema and storage:** migration, schemas, repositories, storage tests.
3. **PR M3-2 — Session lifecycle:** SessionService, leases, heartbeats, fencing, checkpoints, recovery.
4. **PR M3-3 — Context transparency:** ContextAssembler, snapshots, retrieval events, token-budget tests.
5. **PR M3-4 — Freshness and authorization:** GitService, freshness validation, AuthorizationService, negative security tests; human channel only if gates pass.
6. **PR M3-5 — Integration and acceptance:** actionRunner boundary, end-to-end tests, CI, walkthrough, roadmap synchronization.

Keep each PR narrow and independently testable. Do not merge a PR that weakens a previously established M1/M2 invariant.

## 7. Definition of Done

M3 is complete only when all of the following are true:

- [ ] G0-A TU-1 runtime host probe is recorded (documentation assessment completed in [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md); runtime host probe evidence is still pending, so unverified privileged capabilities stay blocked).
- [ ] G0-B POD-09 decision and privileged-channel trust model are documented; unsupported privileged actions remain blocked (fail-closed blocked posture documented in M3-0; PO approval for enabling a privileged channel remains gated on disposable host runtime probe).
- [ ] G0-C TU-2 D5 genuine PID-reuse verification is OPEN (only synthetic `D5-2S` evidence so far; documented in [D5_PROCESS_IDENTITY_REPORT.md](../../experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md), `5/5` harness scenarios incl. synthetic `D5-2S`; genuine reuse unverified; `win32` intentionally fail-closed).
- [x] G0-D POD-08 (`Option A`) and POD-12 (`Option A`, non-destructive default in M3) are approved (`2026-12-15`).
- [x] M3 schemas, migration, repositories, and services are implemented and tested (`M3-1`–`M3-5`).
- [x] Session resume detects workspace, task, and memory drift (`CheckpointFreshnessService` + `m3Acceptance.test.ts`).
- [x] Run recovery protects live sibling processes and uses fencing (`SessionService` + `sessionLifecycle.test.ts` + `m3Acceptance.test.ts`).
- [x] Context snapshots accurately record what was provided; retrieval and agent-reported references are not conflated (`ContextAssembler` + `contextTransparency.test.ts` + `m3Acceptance.test.ts`).
- [x] Authorization is enforced server-side and tested against direct-call bypasses (`AuthorizationService` + `ActionRunnerService` + `authorizationService.test.ts` + `actionRunner.test.ts` + `m3Acceptance.test.ts`).
- [x] GitService is read-only and workspace-confined (`GitService` + `gitAndCheckpointFreshness.test.ts`).
- [x] Acceptance criteria #8, #9, #11, and #12 map to passing automated tests and documented evidence ([M3_WALKTHROUGH.md](./M3_WALKTHROUGH.md)).
- [ ] Required CI checks (`typecheck`, `build`, `test`) pass on the final PR head. Local results (implementation evidence only, not sign-off): `17/17` files, `104/104` tests.
- [x] ROADMAP and milestone walkthrough reflect actual merged status and remaining limitations ([M3_WALKTHROUGH.md](./M3_WALKTHROUGH.md)).

## 8. Open risks

| Risk                                                              | Required response                                                                                                                                     |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Antigravity does not provide a trustworthy human identity channel | Keep sensitive operations blocked; do not weaken the trust model                                                                                      |
| Process identity cannot be established on a platform              | Fail closed for automatic interruption/recovery on that platform; document limitation                                                                 |
| Token estimator differs from host tokenizer                       | State estimator contract and test conservatively; do not claim exact host token counts                                                                |
| Context snapshots grow without a retention decision               | Preserve data; defer destructive pruning until `TU-4` validates thresholds and the PO selects them (POD-12 Option A approval alone is not sufficient) |
| Existing roadmap/ADR status is inconsistent                       | Reconcile documents before marking milestone status complete                                                                                          |
