# KBG-34 — Multi-Task Session, Run & Checkpoint Task Binding

> **Series:** `v2.0.1` | **Date:** `2026-12-18` | **PRs:** `#39` (`5c9fc6a`), `#41` (`499c5d6`)
> **Status:** Delivered (merged into `develop`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

- **Task:** `KBG-34`
- **Branch:** `fix/kbg-34-session-task-binding` (branched from `develop` @ `b82a5e0`)
- **Authoritative Specs:** [V2_DOMAIN_MODEL.md](../../specs/domain-model.md) (§3.10–§3.12), [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md) (§3 & §4 MCP Tool Catalog)
- **Selected Option:** Option A (Multi-task `AgentSession` run-closing + `session_checkpoint` auto-run resolution & optional `taskId` + explicit guidance)
- **Status:** Completed — Verified & Ready for Review

---

### 1. Problem Statement & Verified Root Causes

`TaskDetailDrawer` (*History & Agent* tab) displays `detail.latestCheckpoint` and `detail.runs`, which `task_get` queries strictly by `task_id` (`listRunsByTask` / `getLatestCheckpointForTask`). Live dogfooding (`KBG-27`) exposed four root causes behind empty *History & Agent* panels:

1. **Unbound `session_start`:** Calling `session_start` without `taskId` sets `activeTaskId = null` and `run = null` (consistent with `execution_runs.task_id NOT NULL`), leaving all subsequent checkpoints orphaned from any task (`task_id = NULL`, `run_id = NULL`).
2. **No multi-task `awaiting_review` handoff within one `AgentSession`:** `SessionService.endSession()` unconditionally transitions `AgentSession.status` to `completed` on `outcome: "awaiting_review"` or `"failed"`, preventing a single session from chaining multiple completed tasks (`resumeSessionId` fails on terminal sessions, while switching tasks before ending the previous run throws `ConflictError`).
3. **Asymmetry in `SessionService.checkpoint()`:** Unlike `endSession()`, `checkpoint()` does **not** auto-resolve the active `ExecutionRun` from `session.activeTaskId` when `runId` is omitted. As a result, `checkpoint.runId` is saved as `null`, the run's `heartbeatSeq` and `leaseExpiresAt` are not refreshed, and `touchedFiles` is ignored. Furthermore, `session_checkpoint` accepts no `taskId` parameter.
4. **Incomplete agent guidance & unwired `touchedFiles`:** `plugin/rules/AGENTS.md` and `SKILL.md` do not document that omitting `taskId` leaves *History & Agent* empty or how to chain multi-task waves. Additionally, `touchedFiles` (already in `CreateCheckpointInputSchema` / `EndSessionInputSchema` and `V2_TARGET_ARCHITECTURE.md`) is not exposed on `session_checkpoint` / `session_end` in `registerModelTools.ts`.

---

### 2. Design & Implementation Steps

#### 2.1 Shared Schemas ([src/shared/schemas/session.ts](../../../src/shared/schemas/session.ts))

- `CreateCheckpointInputSchema`: add optional `taskId: z.string().min(1).optional()`.
- `EndSessionInputSchema`: add optional `keepSessionActive: z.boolean().optional()`.

#### 2.2 Service Layer ([src/server/services/SessionService.ts](../../../src/server/services/SessionService.ts))

- **`checkpoint()` — auto-resolve active run & validate optional `taskId`:**
  1. Resolve `effectiveRunId`: use `input.runId` if provided; otherwise, if `session.activeTaskId !== null`, look up `runRepo.findActiveByTask(db, projectId, session.activeTaskId)` and auto-select it when `run.sessionId === session.id && run.status === "running"` (matching `endSession()`).
  2. Perform idempotency lookup *after* resolving `effectiveRunId` (matching `existing.runId === (effectiveRunId ?? null)`) so idempotent retries without `runId` on a task-bound session succeed cleanly instead of falsely colliding.
  3. Validate `input.taskId` if supplied:
     - When `effectiveRunId !== undefined`: if `input.taskId !== run.taskId`, throw `ValidationError` (fail loudly, never misattribute a run checkpoint to another task).
     - When `effectiveRunId === undefined`: verify `taskRepo.findById(db, projectId, input.taskId)` exists (throw `NotFoundError` otherwise) and set `resolvedTaskId = input.taskId`.
- **`endSession()` — support `keepSessionActive` for multi-task waves:**
  1. When `input.keepSessionActive === true`:
     - Require `effectiveRunId !== undefined`; otherwise throw `InvalidStateError` (cannot keep a task-less session open via `keepSessionActive`).
     - Transition the `ExecutionRun` normally (`awaiting_review`, `failed`, `blocked`, or `interrupted` for `paused`).
     - Keep `AgentSession.status = "active"`, `endedAt = null`, and clear `activeTaskId = null` via `sessionRepo.updateStatus(...)` so the next `session_start({ resumeSessionId, taskId: nextTaskId, agentIdentity })` cleanly binds the next task and creates a fresh `ExecutionRun`.
     - Persist the final `SessionCheckpoint` linked to the ended run's `taskId` and `runId`.
  2. When `input.keepSessionActive` is omitted or `false`: preserve exact existing behavior.

#### 2.3 MCP Tool Surface ([src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts))

- **`session_start`:** When `started.run === null`, include a non-blocking `warning` string in the response envelope advising the agent that no `ExecutionRun` was created and how to bind one via `session_start({ resumeSessionId, taskId })`.
- **`session_checkpoint`:** Expose `taskId` and `touchedFiles` in `inputSchema` and forward them to `runtime.sessionService.checkpoint(...)`.
- **`session_end`:** Expose `keepSessionActive` and `touchedFiles` in `inputSchema` and forward them to `runtime.sessionService.endSession(...)`.
- Preserve the exact **37-tool MCP contract** (`25` model + `12` UI-only tools).

#### 2.4 Technical Docs & Plugin Guidance Sync

- [docs/specs/domain-model.md](../../specs/domain-model.md) (§3.10–§3.12): document multi-task `AgentSession` reuse via `keepSessionActive` and `SessionCheckpoint` auto-run binding.
- [docs/specs/architecture.md](../../specs/architecture.md) (§4 MCP Tool Catalog): update `session_start`, `session_checkpoint`, and `session_end` parameter/output contracts.
- [plugin/rules/AGENTS.md](../../../plugin/rules/AGENTS.md), [plugin/skills/kanban-gravity-v2/SKILL.md](../../../plugin/skills/kanban-gravity-v2/SKILL.md), and [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md): document the mandatory `taskId` binding rule and the multi-task wave pattern (`session_start({ taskId: A })` → `session_checkpoint` → `session_end({ outcome: "awaiting_review", keepSessionActive: true })` → `session_start({ resumeSessionId, taskId: B })`).

---

### 3. Verification & Acceptance Criteria

1. **MCP `InMemoryTransport` regression suite (`tests/mcp/kbg34SessionTaskBinding.test.ts`):**
   - Multi-task wave on one `AgentSession`: Task A + Task B both end with `awaiting_review`, and `task_get` for each task returns non-empty `runs` and `latestCheckpoint` bound to the right `taskId` & `runId`.
   - `session_checkpoint` omitting `runId` on a task-bound session auto-resolves the active run, increments `heartbeatSeq`, records `touchedFiles`, and handles `idempotencyKey` replay cleanly.
   - `session_checkpoint` with explicit `taskId` attaches to the task on an unbound session, throws `NotFoundError` for missing tasks, and throws `ValidationError` when `taskId` contradicts the active run.
   - `session_end({ keepSessionActive: true })` without an active run throws `InvalidStateError`.
   - `session_start` without `taskId` returns the non-blocking `warning`.
   - Exact **37-tool** MCP surface invariant holds.
2. **UI regression test (`tests/ui/WorkView.test.tsx`):**
   - Opening `TaskDetailDrawer` → *History & Agent* tab renders non-empty `Latest Checkpoint` (objective, nextAction, freshness) and `Execution Runs` (`awaiting_review` badge + `Approve Run` button) for a task completed by a tracked session.
3. **Hygiene & plugin checks:** `npm run typecheck`, `npm run lint`, `npm run test:fast`, `npm run build`, `npm run validate:plugin`.

---

## Walkthrough

- **Task:** `KBG-34`
- **Branch:** `fix/kbg-34-session-task-binding`
- **Plan:** [KBG-33-35_AGENT_BRIDGE.md](../TIMELINE.md)
- **Status:** Completed — Ready for Human Review

---

### 1. Root Causes Resolved

1. **Unbound `session_start` observability:** Omitting `taskId` on `session_start` leaves `activeTaskId = null` and `run = null` (per `execution_runs.task_id NOT NULL`). `session_start` now emits a non-blocking `warning` when `run === null`, guiding the agent to bind a task via `session_start({ resumeSessionId, taskId })`.
2. **Multi-task `AgentSession` wave chaining:** `SessionService.endSession()` previously forced `AgentSession.status = "completed"` on `outcome: "awaiting_review"` or `"failed"`, preventing a single session from chaining multiple completed tasks. Adding `keepSessionActive?: boolean` to `EndSessionInputSchema`, `SessionService.endSession()`, and `session_end` finalizes the active `ExecutionRun` and task-bound final `SessionCheckpoint` while keeping `AgentSession.status = "active"` and clearing `activeTaskId = null` (failing loudly with `InvalidStateError` if no active run exists).
3. **`SessionService.checkpoint()` run auto-resolution & optional `taskId`:** `checkpoint()` now mirrors `endSession()` by auto-resolving the session's active `running` `ExecutionRun` when `runId` is omitted, refreshing `heartbeatSeq` / `leaseExpiresAt`, recording `touchedFiles`, and evaluating `idempotencyKey` against the resolved `effectiveRunId`. It also accepts optional `taskId` (validated via `NotFoundError` when missing and `ValidationError` when contradicting the active run's task).
4. **MCP contract & agent guidance:** Wired `taskId` + `touchedFiles` on `session_checkpoint` and `keepSessionActive` + `touchedFiles` on `session_end` while preserving the exact **37-tool MCP surface** (`25` model + `12` UI-only). Updated technical specs and plugin rules/skills with explicit task-binding and multi-task chaining instructions.

---

### 2. Touched Files

- **Shared Schemas:**
  - [src/shared/schemas/session.ts](../../../src/shared/schemas/session.ts) (`taskId?` on `CreateCheckpointInputSchema`, `keepSessionActive?` on `EndSessionInputSchema`)
- **Service & MCP Surface:**
  - [src/server/services/SessionService.ts](../../../src/server/services/SessionService.ts) (`checkpoint()` auto-run resolution + `taskId` validation; `endSession()` `keepSessionActive` support)
  - [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts) (`session_start` unbound warning; `session_checkpoint` `taskId`/`touchedFiles`; `session_end` `keepSessionActive`/`touchedFiles`)
- **Technical Specs & Plugin Docs:**
  - [docs/specs/domain-model.md](../../specs/domain-model.md)
  - [docs/specs/architecture.md](../../specs/architecture.md)
  - [plugin/rules/AGENTS.md](../../../plugin/rules/AGENTS.md)
  - [plugin/skills/kanban-gravity-v2/SKILL.md](../../../plugin/skills/kanban-gravity-v2/SKILL.md)
  - [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md)
  - [docs/history/KBG-33-35_AGENT_BRIDGE.md](../TIMELINE.md)
  - [docs/history/KBG-33-35_AGENT_BRIDGE.md](../TIMELINE.md)
- **Tests:**
  - [tests/mcp/kbg34SessionTaskBinding.test.ts](../../../tests/mcp/kbg34SessionTaskBinding.test.ts)
  - [tests/ui/WorkView.test.tsx](../../../tests/ui/WorkView.test.tsx)

---

### 3. Verification Evidence

| Check | Command | Result |
| :--- | :--- | :--- |
| TypeScript strict check | `npm run typecheck` | Pass (0 errors) |
| ESLint | `npm run lint` | Pass (0 errors, 0 warnings) |
| Fast Vitest suite (unit, service, MCP, UI) | `npm run test:fast` | Pass (`33/33` files, `188/188` tests) |
| Production build (UI + server + launcher) | `npm run build` | Pass (`plugin/dist/ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`) |
| Strict plugin validation | `npm run validate:plugin` | Pass (`agy plugin validate --strict ./plugin`) |
