# KBG-33 to KBG-35 — Entity Links, Session Binding & Agent Bridge

> Consolidated plans and walkthroughs for `EntityLink` MCP wiring (`KBG-33`), session/task binding (`KBG-34`) and the autonomous agent bridge (`KBG-35`). Each section below is the unmodified content of the original document (headings demoted one level); original file names are given for traceability.

## Contents

- KBG-33 Implementation Plan — Wire `EntityLink` Parameters on `task_create` & `task_update` (`KBG-33-35_AGENT_BRIDGE.md`)
- KBG-33 Walkthrough — Wire `EntityLink` Parameters on `task_create` & `task_update` (`KBG-33-35_AGENT_BRIDGE.md`)
- KBG-34 Implementation Plan — Multi-Task Session, Run & Checkpoint Task Binding (`KBG-33-35_AGENT_BRIDGE.md`)
- KBG-34 Walkthrough — Multi-Task Session, Run & Checkpoint Task Binding (`KBG-33-35_AGENT_BRIDGE.md`)
- KBG-35 — Autonomous Agent <-> Plugin Bridge Implementation Plan (`KBG-33-35_AGENT_BRIDGE.md`)
- KBG-35 — Autonomous Agent <-> Plugin Bridge Walkthrough (`KBG-33-35_AGENT_BRIDGE.md`)

---

<!-- Merged from docs/history/KBG-33-35_AGENT_BRIDGE.md -->

## KBG-33 Implementation Plan — Wire `EntityLink` Parameters on `task_create` & `task_update`

- **Task:** `KBG-33`
- **Branch:** `feat/mcp-reliability-traceability` (branched from `develop` @ `0f385b9`)
- **Authoritative Spec:** [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (§4 MCP Tool Catalog, lines 311 & 313)
- **Status:** Approved by user — In Progress

---

### 1. Problem Statement

`EntityLinkService` (`createLink` / `deleteLink`) and `LinkRepository` (`insert`, `deleteById`, causal cycle detection, orphan endpoint validation, duplicate check) are already implemented and wired on `runtime.entityLinkService`. However, [registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) never exposed or wired:

1. `linkedMemoryIds` on `task_create` (`V2_TARGET_ARCHITECTURE.md` L311)
2. `addLinks` and `removeLinks` on `task_update` (`V2_TARGET_ARCHITECTURE.md` L313)

As a result, only `idea_promote` currently creates `EntityLink` rows, leaving `Entity Links` empty on all directly created tasks and preventing task-aware memory boosting via `MemoryRetrievalService`.

---

### 2. Design & Implementation Steps

#### 2.1 Shared Schemas ([src/shared/schemas/task.ts](../../src/shared/schemas/task.ts))

- Add `linkedMemoryIds: z.array(z.string().min(1)).optional()` to `CreateTaskInputSchema`.
- Add `TaskLinkInputSchema`:

  ```ts
  export const TaskLinkInputSchema = z
    .object({
      targetType: EntityTypeSchema,
      targetId: z.string().min(1),
      relation: EntityLinkRelationSchema.default("relates_to"),
    })
    .strict();
  ```

- Add `addLinks: z.array(TaskLinkInputSchema).optional()` and `removeLinks: z.array(z.string().min(1)).optional()` to `UpdateTaskInputSchema`.

#### 2.2 Atomic Service Layer ([EntityLinkService.ts](../../src/server/services/EntityLinkService.ts) & [TaskService.ts](../../src/server/services/TaskService.ts))

- Extract `createLinkInTx(db, projectId, rawInput)` and `deleteLinkInTx(db, projectId, linkId, actor)` on `EntityLinkService` (mirroring `TimelineService.recordInTx`) so both standalone calls and transactional task operations share the exact same validation and timeline event logic.
- In `TaskService.createTaskInTx`:
  - Deduplicate `input.linkedMemoryIds` (preserving order).
  - Insert each `task:<taskId> --[relates_to]--> memory:<memoryId>` link inside the same `BEGIN IMMEDIATE` transaction via `linkRepo.insert` + `timelineService.recordInTx`.
  - Any missing/invalid `memoryId` throws `OrphanEntityLinkError` and rolls back the entire task creation (no orphan task, no silent fallback).
- In `TaskService.updateTask`:
  - Process `removeLinks` then `addLinks` inside the same `BEGIN IMMEDIATE` transaction.
  - For each `linkId` in `removeLinks`: fetch and verify the link exists in the project **and** involves `task:<taskId>` (as source or target); reject foreign links explicitly with `ValidationError` (and missing links with `NotFoundError`), then delete and emit `EntityLinkDeleted`.
  - For each entry in `addLinks`: insert `task:<taskId> --[relation]--> <targetType>:<targetId>` (enforcing `OrphanEntityLinkError`, anti-self-link `ValidationError`, duplicate `ConflictError`, and causal `CycleDetectedError`) and emit `EntityLinkCreated`.

#### 2.3 MCP Tool Surface ([registerModelTools.ts](../../src/server/mcp/registerModelTools.ts))

- Expose `linkedMemoryIds` on `task_create` and forward it to `runtime.taskService.createTask`.
- Expose `addLinks` and `removeLinks` on `task_update`, include both in `hasFieldPatch`, and forward them to `runtime.taskService.updateTask`.
- Preserve the exact **37-tool MCP contract** (`25` model + `12` UI-only tools).

#### 2.4 Plugin Documentation

- Update [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md) and [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md) with `linkedMemoryIds`, `addLinks`, `removeLinks`, and the 7 supported relations (`derived_from | implements | relates_to | blocks | evidences | depends_on | refines`).

---

### 3. Verification & Acceptance Criteria

- New MCP `InMemoryTransport` regression suite verifying:
  1. `task_create` with valid `linkedMemoryIds` creates `EntityLink` rows returned by `task_get` and boosts retrieval in `MemoryRetrievalService`.
  2. `task_create` with an invalid `linkedMemoryIds` entry fails with `OrphanEntityLinkError` and rolls back task creation atomically.
  3. `task_update` with polymorphic `addLinks` (`task<->task`, `task<->memory`, `task<->idea`) creates links and rejects orphan targets, duplicates, self-links, and causal cycles.
  4. `task_update` with `removeLinks` removes links belonging to the task and rejects missing or foreign-task link IDs.
  5. Exact 37-tool MCP surface invariant remains unchanged.
- Scoped verification commands: `npm run typecheck`, `npm run lint`, `npm run test:fast`.

---

<!-- Merged from docs/history/KBG-33-35_AGENT_BRIDGE.md -->

## KBG-33 Walkthrough — Wire `EntityLink` Parameters on `task_create` & `task_update`

- **Task:** `KBG-33`
- **Branch:** `feat/mcp-reliability-traceability` (branched from `develop` @ `0f385b9`)
- **Plan:** [KBG-33-35_AGENT_BRIDGE.md](./KBG-33-35_AGENT_BRIDGE.md)
- **Authoritative Spec:** [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (§4 lines 311 & 313)
- **Status:** Implemented, Verified & Ready for User Review

---

### 1. Summary of Changes

Closed the spec-vs-code gap where `EntityLinkService` was implemented on the server runtime but `linkedMemoryIds` (`task_create`) and `addLinks` / `removeLinks` (`task_update`) were never exposed or wired in MCP tools.

| Area | Files | Key Changes |
| :--- | :--- | :--- |
| **Shared Contracts** | [src/shared/schemas/task.ts](../../src/shared/schemas/task.ts) | Added `TaskLinkInputSchema` (`{ targetType, targetId, relation = "relates_to" }`), `linkedMemoryIds` on `CreateTaskInputSchema`, and `addLinks` / `removeLinks` on `UpdateTaskInputSchema`. |
| **Repository & Services** | [src/server/storage/repositories/LinkRepository.ts](../../src/server/storage/repositories/LinkRepository.ts), [src/server/services/EntityLinkService.ts](../../src/server/services/EntityLinkService.ts), [src/server/services/TaskService.ts](../../src/server/services/TaskService.ts), [src/server/mcp/runtime.ts](../../src/server/mcp/runtime.ts) | Added `LinkRepository.requireById`; extracted `EntityLinkService.createLinkInTx` and `deleteLinkInTx` (with `expectedEntity` ownership check so `task_update(removeLinks)` cannot delete links belonging to other tasks); wired both inside `TaskService.createTaskInTx` and `TaskService.updateTask` `BEGIN IMMEDIATE` transactions for full atomic rollback on `OrphanEntityLinkError`, `CycleDetectedError`, `ConflictError`, or `ValidationError`. |
| **MCP Tool Surface** | [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) | Exposed `linkedMemoryIds` on `task_create` and `addLinks`/`removeLinks` on `task_update` (included in `hasFieldPatch`) while preserving the exact **37-tool MCP contract** (`25` model + `12` UI). |
| **Technical & Plugin Docs** | [docs/specs/V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md), [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md), [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md) | Documented `linkedMemoryIds`, `addLinks`, `removeLinks`, all 7 supported link relations, and error codes (`ORPHAN_ENTITY_LINK`, `CYCLE_DETECTED`, `CONFLICT`, `VALIDATION_ERROR`). |
| **Regression Tests** | [tests/mcp/kbg33EntityLinks.test.ts](../../tests/mcp/kbg33EntityLinks.test.ts) | Added `InMemoryTransport` MCP tests covering atomic `linkedMemoryIds` creation + `MemoryRetrievalService` task-aware boosting, rollback on orphan memory ID, polymorphic `addLinks` (`task<->task`, `task<->memory`, `task<->idea`), causal cycle rejection, foreign-link removal rejection, legitimate `removeLinks`, and exact 37-tool count. |

---

### 2. Key Design Decisions

1. **Single-Transaction Atomicity (`*InTx`):** Link mutations run inside the same `BEGIN IMMEDIATE` transaction as `TaskService.createTaskInTx` and `TaskService.updateTask` via `EntityLinkService.createLinkInTx` / `deleteLinkInTx`. An invalid `linkedMemoryIds` entry rolls back the entire task creation so no orphan task is ever persisted.
2. **Task-Ownership Guard on `removeLinks`:** `EntityLinkService.deleteLinkInTx` enforces `expectedEntity: { entityType: "task", entityId: taskId }` so `task_update` on Task C cannot delete a link owned by Task A.
3. **Zero Surface Expansion:** No 38th MCP tool was added; polymorphic entity linking works cleanly through `task_create` and `task_update` per `V2_TARGET_ARCHITECTURE.md`.

---

### 3. Verification Evidence

- `npm run typecheck` — **PASS** (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`)
- `npm run lint` — **PASS** (`eslint .`)
- `npm run test:fast` — **PASS** (`32/32` test files, `184/184` tests including `tests/mcp/kbg33EntityLinks.test.ts`)

---

<!-- Merged from docs/history/KBG-33-35_AGENT_BRIDGE.md -->

## KBG-34 Implementation Plan — Multi-Task Session, Run & Checkpoint Task Binding

- **Task:** `KBG-34`
- **Branch:** `fix/kbg-34-session-task-binding` (branched from `develop` @ `b82a5e0`)
- **Authoritative Specs:** [V2_DOMAIN_MODEL.md](../specs/V2_DOMAIN_MODEL.md) (§3.10–§3.12), [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (§3 & §4 MCP Tool Catalog)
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

#### 2.1 Shared Schemas ([src/shared/schemas/session.ts](../../src/shared/schemas/session.ts))

- `CreateCheckpointInputSchema`: add optional `taskId: z.string().min(1).optional()`.
- `EndSessionInputSchema`: add optional `keepSessionActive: z.boolean().optional()`.

#### 2.2 Service Layer ([src/server/services/SessionService.ts](../../src/server/services/SessionService.ts))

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

#### 2.3 MCP Tool Surface ([src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts))

- **`session_start`:** When `started.run === null`, include a non-blocking `warning` string in the response envelope advising the agent that no `ExecutionRun` was created and how to bind one via `session_start({ resumeSessionId, taskId })`.
- **`session_checkpoint`:** Expose `taskId` and `touchedFiles` in `inputSchema` and forward them to `runtime.sessionService.checkpoint(...)`.
- **`session_end`:** Expose `keepSessionActive` and `touchedFiles` in `inputSchema` and forward them to `runtime.sessionService.endSession(...)`.
- Preserve the exact **37-tool MCP contract** (`25` model + `12` UI-only tools).

#### 2.4 Technical Docs & Plugin Guidance Sync

- [docs/specs/V2_DOMAIN_MODEL.md](../specs/V2_DOMAIN_MODEL.md) (§3.10–§3.12): document multi-task `AgentSession` reuse via `keepSessionActive` and `SessionCheckpoint` auto-run binding.
- [docs/specs/V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (§4 MCP Tool Catalog): update `session_start`, `session_checkpoint`, and `session_end` parameter/output contracts.
- [plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md), [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md), and [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md): document the mandatory `taskId` binding rule and the multi-task wave pattern (`session_start({ taskId: A })` → `session_checkpoint` → `session_end({ outcome: "awaiting_review", keepSessionActive: true })` → `session_start({ resumeSessionId, taskId: B })`).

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

<!-- Merged from docs/history/KBG-33-35_AGENT_BRIDGE.md -->

## KBG-34 Walkthrough — Multi-Task Session, Run & Checkpoint Task Binding

- **Task:** `KBG-34`
- **Branch:** `fix/kbg-34-session-task-binding`
- **Plan:** [KBG-33-35_AGENT_BRIDGE.md](./KBG-33-35_AGENT_BRIDGE.md)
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
  - [src/shared/schemas/session.ts](../../src/shared/schemas/session.ts) (`taskId?` on `CreateCheckpointInputSchema`, `keepSessionActive?` on `EndSessionInputSchema`)
- **Service & MCP Surface:**
  - [src/server/services/SessionService.ts](../../src/server/services/SessionService.ts) (`checkpoint()` auto-run resolution + `taskId` validation; `endSession()` `keepSessionActive` support)
  - [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) (`session_start` unbound warning; `session_checkpoint` `taskId`/`touchedFiles`; `session_end` `keepSessionActive`/`touchedFiles`)
- **Technical Specs & Plugin Docs:**
  - [docs/specs/V2_DOMAIN_MODEL.md](../specs/V2_DOMAIN_MODEL.md)
  - [docs/specs/V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md)
  - [plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md)
  - [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md)
  - [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md)
  - [docs/history/KBG-33-35_AGENT_BRIDGE.md](./KBG-33-35_AGENT_BRIDGE.md)
  - [docs/history/KBG-33-35_AGENT_BRIDGE.md](./KBG-33-35_AGENT_BRIDGE.md)
- **Tests:**
  - [tests/mcp/kbg34SessionTaskBinding.test.ts](../../tests/mcp/kbg34SessionTaskBinding.test.ts)
  - [tests/ui/WorkView.test.tsx](../../tests/ui/WorkView.test.tsx)

---

### 3. Verification Evidence

| Check | Command | Result |
| :--- | :--- | :--- |
| TypeScript strict check | `npm run typecheck` | Pass (0 errors) |
| ESLint | `npm run lint` | Pass (0 errors, 0 warnings) |
| Fast Vitest suite (unit, service, MCP, UI) | `npm run test:fast` | Pass (`33/33` files, `188/188` tests) |
| Production build (UI + server + launcher) | `npm run build` | Pass (`plugin/dist/ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`) |
| Strict plugin validation | `npm run validate:plugin` | Pass (`agy plugin validate --strict ./plugin`) |

---

<!-- Merged from docs/history/KBG-33-35_AGENT_BRIDGE.md -->

## KBG-35 — Autonomous Agent <-> Plugin Bridge Implementation Plan

- **Task:** `KBG-35` (derived from `KBG-I3`)
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Status:** Proposed (awaiting user approval before code edits)

---

### 1. Objective & Rationale

Make Kanban Gravity V2 **proactively bridgeable** with autonomous Antigravity coding agents without breaking our core invariants (37-tool MCP split, fail-closed HITL boundaries, zero token bloat on untracked workspaces, strict TypeScript, no silent fallbacks).

Today, four friction points force agents to burn extra turns or risk cross-project mistakes:

1. **Cold-start blindness:** On session start, the agent does not know whether the current workspace is tracked by Kanban Gravity, what its `projectId` is, or whether human UI Chat instructions are queued.
2. **Unsafe `resolveProjectId()` fallback:** When `projectId` is omitted on an MCP tool call, `resolveProjectId()` silently returns `projects[0]` — risking cross-project reads/writes whenever multiple projects exist.
3. **Missing MCP server `instructions`:** `createKanbanMcpServer()` omits the MCP `instructions` option, so hosts receive no server-level operational summary before loading skills.
4. **Incomplete skill payload & correlation contracts:** Agents lack the exact JSON `payload` schemas for the 7 built-in memory themes (forcing an extra `memory_list_themes` call) and a standard convention for `agentIdentity` / `externalConversationId` needed to correlate sessions with Antigravity conversations.

---

### 2. Architectural Decisions

#### Pillar 1 — Antigravity Lifecycle Hooks (`plugin/hooks.json` + `plugin/dist/kanban-hook.mjs`)

Ship a single, ultra-fast, read-only Node.js (`node:sqlite`) hook runner bundled via `esbuild` into `plugin/dist/kanban-hook.mjs` and wired in `plugin/hooks.json` for **all 3 events**:

- **`SessionStart`**:
  - Reads `workspacePaths` / `cwd` from stdin and opens `join(process.env.PLUGIN_DATA, "kanban-v2.db")` in `{ readOnly: true }` mode.
  - Matches active projects by **strict exact** normalized `workspace_path` (`realpathSync` + trailing-slash normalization, with lexical `resolve` fallback if a path is temporarily unmounted — no parent/ancestor matching, zero false positives on nested workspaces).
  - **Untracked workspace / missing DB / Node < 22.13:** emits `{}` and exits `0` (zero token overhead, fail-open).
  - **Tracked workspace:** injects one compact `systemMessage` via `injectSteps` containing: `projectId`, `name`, `keyPrefix`, active/review/blocked task counts, pending unacknowledged Chat instructions (`id`, `taskId`, snippet), and latest checkpoint summary/age, reminding the agent to pass `projectId` and `externalConversationId`.
- **`PreInvocation`**:
  - Immediately exits with `{}` whenever `invocationNum !== 0` (runs at most once per user turn, never between tool calls).
  - Uses a small per-conversation state file in `${artifactDirectoryPath}/scratch/.kanban_hook_state.json` to debounce notifications.
  - Emits a compact `systemMessage` **only** when new unacknowledged human UI instructions (`instruction_dispatches` in `queued | sending | delivered | delivery_unknown`) or newly reviewed governed memory entries (`memory_entries.updated_at` after last seen watermark with `reliability IN ('approved', 'rejected')`) appeared since the previous check.
- **`Stop` (Surgical Handoff Guardrail)**:
  - Fires **only** when `terminationReason === "NO_TOOL_CALL"`, `continuationActive !== true`, and `conversationId` is present.
  - Queries `agent_sessions` where `external_conversation_id = conversationId AND status = 'active'` and checks whether an active `execution_runs` row (`status = 'running'`) exists with no checkpoint created after the run's last activity (or no checkpoint at all).
  - If found, returns `{ "decision": "continue", "reason": "..." }` **once** (the host sets `continuationActive: true` on the retry, preventing any loop). Otherwise emits `{}` — zero interference on normal conversations or already-checkpointed sessions.

#### Pillar 2 — Workspace-Aware Project Resolution & Fail-Loud Multi-Project Guard

- Extract a shared, pure workspace-path matching helper (`src/server/services/workspaceMatcher.ts`, reused by both `ProjectService` and the hook runner) that normalizes paths via `realpathSync` (with lexical `resolve` fallback) and performs **strict exact equality matching only** (no parent/ancestor fallback, preventing accidental matches on nested or sibling repos).
- Add `findProjectByWorkspacePath(workspacePath: string)` on `ProjectService`.
- Extend `project_list`, `project_open`, `project_get_context`, and `session_start` with optional `workspacePath?: string` (keeping the exact `25` model + `12` UI = `37` tools contract).
- Upgrade `resolveProjectId(runtime, explicitProjectId?, workspacePath?)` in `src/server/mcp/toolHelpers.ts`:
  1. If `explicitProjectId` is provided → return it.
  2. Else if `workspacePath` is provided → match active project via `findProjectByWorkspacePath`; if none matches, throw `NotFoundError` with actionable details.
  3. Else if there is **exactly 1** active project → return it unambiguously.
  4. Else if `> 1` active projects exist → throw `ValidationError` listing the active projects (`id`, `name`, `keyPrefix`, `workspacePath`) instead of silently picking `projects[0]`.

#### Pillar 3 — Concise MCP Server `instructions`

- Pass a high-signal `instructions` string (~12–15 lines) to `new McpServer({ name, version }, { instructions })` in `src/server/mcp/createMcpServer.ts`.
- Covers: workspace-aware orientation (`project_get_context` / `session_start` with `projectId` or `workspacePath`), `<= 2` calls frugal orientation, TOON & `detail: "index"` defaults, mandatory `taskId` + `externalConversationId` on `session_start`, HITL boundaries (no `done` moves, no overwriting `approved` memory, no `ui_*` calls), and clean handoff (`session_checkpoint` → `task_move(review)` → `session_end`).

#### Pillar 4 — Skill, Rules & Packaging Contract Alignment

- **`plugin/skills/kanban-gravity-v2/references/mcp-tools.md`**:
  - Document optional `workspacePath?` on project/session entry tools.
  - Add exact JSON `payload` schemas (required + optional fields) for all 7 built-in memory themes derived directly from [src/shared/schemas/memory.ts](../../src/shared/schemas/memory.ts).
  - Document `agentIdentity` and `externalConversationId` conventions.
- **`plugin/skills/kanban-gravity-v2/SKILL.md`**:
  - Add concise scenario playbooks (tracked workspace startup with `SessionStart` hook, out-of-scope discovery → `idea_capture`, handling UI Chat instructions, handling approved/rejected memory).
- **`plugin/rules/AGENTS.md`**:
  - Update orient/handoff guidance to reflect hook-injected `projectId`, `workspacePath` resolution, and `externalConversationId` correlation (keeping file size well under the `24 KB` packaging audit ceiling).
- **Build & Packaging (`package.json`, `scripts/install-plugin.mjs`, `scripts/pack-plugin.mjs`)**:
  - Bundle `src/server/hooks/cli.ts` → `plugin/dist/kanban-hook.mjs` in `npm run build:server`.
  - Add `dist/kanban-hook.mjs` to `REQUIRED_DIST_FILES` in `scripts/install-plugin.mjs` and `scripts/pack-plugin.mjs`.

---

### 3. Files to Create / Modify

#### New Files

- `src/server/services/workspaceMatcher.ts` — Path normalization and strict exact workspace-path matching.
- `src/server/hooks/hookHandlers.ts` — Pure, testable handlers for `SessionStart`, `PreInvocation`, and `Stop` using read-only `node:sqlite`.
- `src/server/hooks/cli.ts` — Thin stdin/stdout JSON entrypoint for `plugin/dist/kanban-hook.mjs` (fail-open + Node version guard).
- `plugin/hooks.json` — Antigravity plugin lifecycle hook manifest (`SessionStart`, `PreInvocation`, `Stop`).
- `tests/mcp/kbg35AgentPluginBridge.test.ts` — Unit & integration tests for workspace matching, fail-loud `resolveProjectId`, MCP server `instructions`, and all 3 hook handlers (including debounce, untracked workspace zero-output, and `Stop` loop-prevention).

#### Modified Files

- `src/server/services/ProjectService.ts` — Add `findProjectByWorkspacePath`.
- `src/server/mcp/toolHelpers.ts` — Upgrade `resolveProjectId` (explicit → `workspacePath` → single active project → fail-loud `ValidationError`).
- `src/server/mcp/registerModelTools.ts` — Accept optional `workspacePath` on `project_list`, `project_open`, `project_get_context`, `session_start`.
- `src/server/mcp/createMcpServer.ts` — Pass concise `instructions` to `McpServer`.
- `plugin/rules/AGENTS.md` — Sync bridge & hook orientation rules.
- `plugin/skills/kanban-gravity-v2/SKILL.md` — Add scenario playbooks & `externalConversationId` convention.
- `plugin/skills/kanban-gravity-v2/references/mcp-tools.md` — Add 7-theme JSON `payload` schemas + `workspacePath` arg.
- `package.json`, `scripts/install-plugin.mjs`, `scripts/pack-plugin.mjs` — Build & package `plugin/dist/kanban-hook.mjs`.
- `tests/mcp/pluginPackagingAudit.test.ts` — Validate `plugin/hooks.json` structure and `dist/kanban-hook.mjs` wiring.
- `docs/specs/V2_TARGET_ARCHITECTURE.md` — Document MCP `instructions`, workspace-aware project resolution, and plugin lifecycle hooks.

---

### 4. Verification Plan

1. `npm run typecheck` — Strict TypeScript across server & UI.
2. `npm run lint` and `npm run lint:md` — Zero ESLint / markdownlint errors.
3. `npm run test:fast` — Verify all existing suites (including any multi-project test expectations) + new `kbg35AgentPluginBridge.test.ts` and `pluginPackagingAudit.test.ts`.
4. `npm run build` — Confirm `plugin/dist/kanban-hook.mjs`, `kanban-mcp.mjs`, `kanban-server.mjs`, and `ui/index.html` all build cleanly.
5. `npm run validate:plugin` (`agy plugin validate --strict ./plugin`) — Confirm Antigravity strictly accepts `plugin/hooks.json` and the full bundle.
6. Manual CLI smoke test of `plugin/dist/kanban-hook.mjs` with sample `SessionStart`, `PreInvocation`, and `Stop` stdin JSON payloads.

---

<!-- Merged from docs/history/KBG-33-35_AGENT_BRIDGE.md -->

## KBG-35 — Autonomous Agent <-> Plugin Bridge Walkthrough

- **Task:** `KBG-35` (derived from `KBG-I3`)
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Plan:** [KBG-33-35_AGENT_BRIDGE.md](./KBG-33-35_AGENT_BRIDGE.md)
- **Date:** `2026-12-18`

---

### 1. Summary of Implemented Changes

Implemented the four-pillar **Autonomous Agent <-> Plugin Bridge** while preserving the exact `25` model + `12` `["app"]`-only UI (`37`-tool) MCP contract and all HITL guardrails:

#### Pillar 1 — Strict Exact Workspace Resolution & Fail-Loud Multi-Project Guard

- Created [src/server/services/workspaceMatcher.ts](../../src/server/services/workspaceMatcher.ts) with `normalizeWorkspacePath()` (`realpathSync.native` + trailing-separator stripping, lexical `resolve` fallback) and `findExactWorkspaceMatch()`.
- **Strict exact match only:** deliberately excludes parent/ancestor matching so nested or sibling repositories can never falsely match an unrelated project.
- Added `ProjectService.findProjectByWorkspacePath()` in [src/server/services/ProjectService.ts](../../src/server/services/ProjectService.ts).
- Upgraded `resolveProjectId()` in [src/server/mcp/toolHelpers.ts](../../src/server/mcp/toolHelpers.ts) to resolve in deterministic order: explicit `projectId` → exact `workspacePath` match → sole active project → fail-loud `ValidationError` listing available projects when `> 1` active project exists (replacing the previous silent `projects[0]` fallback).
- Added optional `workspacePath` parameter to `project_open`, `project_list` (returning `matchedProjectId`), `project_get_context`, and `session_start` in [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts).
- Added host workspace auto-detection for sidebar UI launches: `project_list` (when `workspacePath` is omitted) resolves the active workspace via MCP `roots/list` (+ `notifications/roots/list_changed`) → server `process.cwd()` → `.active-workspace.json` hint written by `SessionStart`/`PreInvocation` hooks ([src/server/mcp/createMcpServer.ts](../../src/server/mcp/createMcpServer.ts), [src/server/services/workspaceMatcher.ts](../../src/server/services/workspaceMatcher.ts)), and [src/ui/hooks/useProjectSync.ts](../../src/ui/hooks/useProjectSync.ts) now honors `matchedProjectId` / `activeProjectId` instead of falling back to `projects[0]` while preserving manual dropdown selections and tool-launched `initialProjectId`.

#### Pillar 2 — Concise MCP Server `instructions`

- Exported `KANBAN_MCP_SERVER_INSTRUCTIONS` and passed `{ instructions }` to `new McpServer(...)` in [src/server/mcp/createMcpServer.ts](../../src/server/mcp/createMcpServer.ts) so MCP hosts/agents immediately receive orientation, task-binding, HITL, and handoff invariants during the `initialize` handshake.

#### Pillar 3 — Antigravity Plugin Lifecycle Hooks (`plugin/hooks.json`)

- Created read-only `node:sqlite` hook handlers in [src/server/hooks/hookHandlers.ts](../../src/server/hooks/hookHandlers.ts) and fail-open CLI entrypoint [src/server/hooks/cli.ts](../../src/server/hooks/cli.ts), bundled via `esbuild` into `plugin/dist/kanban-hook.mjs` (`16.1 KB`).
- Added [plugin/hooks.json](../../plugin/hooks.json) wiring `kanban-gravity-bridge` for:
  - `SessionStart`: injects `projectId`, board summary, latest checkpoint, and pending UI instructions on tracked workspaces (`{}` / zero tokens on untracked workspaces or missing DB).
  - `PreInvocation`: gated on `invocationNum === 0` + debounced via `${artifactDirectoryPath}/scratch/.kanban_hook_state.json`; surfaces only new unacknowledged UI instructions or newly approved/rejected memory entries.
  - `Stop`: surgical handoff guardrail gated on `terminationReason === "NO_TOOL_CALL"` and `continuationActive !== true`; prompts once (`decision: "continue"`) only when an active `AgentSession` with `external_conversation_id === conversationId` has a running `ExecutionRun` with `0` saved checkpoints.
- Wired `dist/kanban-hook.mjs` into [package.json](../../package.json) (`build:server`), [scripts/install-plugin.mjs](../../scripts/install-plugin.mjs), and [scripts/pack-plugin.mjs](../../scripts/pack-plugin.mjs).

#### Pillar 4 — Skill, Rules & Architecture Doc Sync

- Updated [plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md) for hook-assisted orientation and workspace-aware resolution.
- Updated [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md) with scenario playbooks and `externalConversationId` correlation guidance.
- Updated [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md) with `workspacePath?` arguments, identity/correlation conventions, and exact strict JSON `payload` schemas for all 7 built-in memory themes.
- Updated [docs/specs/V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (`§6.1` and new `§6.3`).

---

### 2. Verification Evidence

| Check | Command | Result |
| :------------------------ | :--------------------------------------------------------------- | :------------------------------------------------------------------ |
| **Impact Analysis** | `graph-it scan` + `graph-it tool get_impact_analysis` | 130/130 files indexed; `resolveProjectId` LOW (2 callers), `createKanbanMcpServer` HIGH (12 callers, signature preserved) |
| **TypeScript** | `npm run typecheck` | Pass (0 errors) |
| **ESLint** | `npm run lint` | Pass (0 errors, 0 warnings) |
| **Fast Vitest Suite** | `npm run test:fast` | Pass — **34 test files / 197 tests passed** (including `kbg35AgentPluginBridge.test.ts`, `mcpClientAndSync.test.tsx`, & updated `pluginPackagingAudit.test.ts`) |
| **Production Build** | `npm run build` | Pass (`ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`, `kanban-hook.mjs` `17.3 KB`) |
| **Local Plugin Install** | `npm run install:plugin` | Pass (clean copy to `~/.gemini/config/plugins/kanban-gravity-v2`) |
| **Strict Plugin Audit** | `npm run validate:plugin` (`agy plugin validate --strict ./plugin`) | Pass (`skills 1 · agents 0 · rules 1 · hooks 1 · mcpServers 1`) |
| **Hook CLI Smoke Test** | `printf '{"hookEventName":"SessionStart","workspacePaths":["/tmp/untracked"]}' \| node plugin/dist/kanban-hook.mjs` | Exit `0`, stdout `{}` |
| **Markdown Lint** | `npm run lint:md` | Pass (0 issues) |
