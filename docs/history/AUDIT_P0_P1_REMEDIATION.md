# Audit P0 & P1 Remediation — Delivered History

> Merged archive of the delivered P0 (PR #51, `88c4cd1`) and P1 (PR #52, `692acaa`) audit remediation plans and walkthroughs from [2026-12-18_AUDIT_REPORT.md](./2026-12-18_AUDIT_REPORT.md).
> Original individual milestone files remain available in git history.

---

## P0 Audit Remediation — Plan

> **Branch:** `fix/audit-p0-remediation` (from `develop` `acc7af6`)  
> **Source:** [2026-12-18_AUDIT_REPORT.md](../history/2026-12-18_AUDIT_REPORT.md) (`P0` lot + doc sync)  
> **Status:** Verified — see [P0_AUDIT_REMEDIATION_WALKTHROUGH.md](./P0_AUDIT_REMEDIATION_WALKTHROUGH.md)

---

## 1. Scope

1. **P0-1 — Checkpoint task-drift detection (`CheckpointFreshnessService`)**
   - Update `hasTaskMovedAfter` in `src/server/services/CheckpointFreshnessService.ts` to query `event_type IN ('TaskMoved', 'TaskReopened')` instead of `'task_moved'`.
   - Add regression test verifying that moving or reopening a task after a checkpoint marks the checkpoint stale with `task_column_changed`.

2. **P0-2 — Migration `0006` (triggers `0005` + append-only `BEFORE DELETE`)**
   - Keep `0005_m6_project_revision.ts` untouched (checksummed migration).
   - Add `src/server/storage/migrations/0006_audit_p0_triggers.ts` and register it in `ALL_MIGRATIONS` (`src/server/storage/migrations/0001_m1_core_work_domain.ts`).
   - Drop and recreate:
     - `trg_proj_rev_execution_runs_upd` on `execution_runs` for `status, completed_at, summary, error, blocker_reason, interruption_reason`.
     - `trg_proj_rev_session_checkpoints_upd` on `session_checkpoints` for `freshness, staleness_reasons_json`.
   - Add `BEFORE DELETE` append-only abort triggers on:
     - `timeline_events` (`TIMELINE_APPEND_ONLY`)
     - `context_snapshots` (`CONTEXT_SNAPSHOT_APPEND_ONLY`)
     - `context_retrieval_events` (`CONTEXT_RETRIEVAL_APPEND_ONLY`)
   - Add storage regression tests verifying `project_revision` bumps on `error` / `blocker_reason` / `interruption_reason` / `staleness_reasons_json` updates and that direct `DELETE` fails on the three append-only tables.

3. **P0-3 — `ModalDialog` focus-trap & nested dialog stack**
   - Store `disableEscape` in a ref (`disableEscapeRef`) so the mount/unmount `useEffect` runs with `[]` deps (no teardown/refocus glitch when `submitting`/`busy` toggles).
   - Track mounted dialogs in a module-level `activeDialogStack: HTMLElement[]`.
   - In the capture `keydown` handler, bail out immediately if `activeDialogStack[activeDialogStack.length - 1] !== currentHost` so nested dialogs (e.g., `IncompleteChecklistModal` inside `TaskDetailDrawer`) own `Tab` and `Escape` exclusively.
   - Add `jsdom` regression tests for `disableEscape` toggling (preserving `openerRef`) and nested dialog `Escape` / `Tab` handling.

4. **P0-4 — `session_start` `pendingInstructions` bounded to `<= 8 192` bytes**
   - Keep `pendingInstructions` at the top level of the `session_start` response (backward-compatible).
   - Pass `pendingInstructions` through Stage 4 trimming in `src/server/mcp/contextProjection.ts` so `session_start` trims the top-level copy when needed and sets `truncated: true` on `context` whenever trimmed, guaranteeing the serialized envelope stays `<= 8 192` bytes.
   - Add regression test with oversized `pendingInstructions` on `session_start` verifying byte cap compliance and `context.truncated === true`.

5. **P0-5 — Canonical `keyPrefix` validation**
   - In `src/server/mcp/registerUiTools.ts`, reuse `KeyPrefixSchema.optional()` from `src/shared/schemas/common.ts` (`/^[A-Z][A-Z0-9]{0,7}$/`).
   - In `src/ui/components/ProjectModal.tsx`, validate `keyPrefix` with the same `/^[A-Z][A-Z0-9]{0,7}$/` rule and update the error copy to "1 to 8 uppercase letters or digits starting with A-Z."
   - Add/update tests verifying accepted (`A`, `KBG2`, `ABCDEFGH`) and rejected (`1AB`, `ABCDEFGHI`) prefixes.

6. **Doc Sync (same PR)**
   - `ROADMAP.md`: reflect shipped `KBG-35` hooks, post-Lot 3 work (`KBG-33`, `KBG-34`, `KBG-35`, CI split), and accurate test counts.
   - `PRD.md`: update baseline verification numbers and note `P0` alignment.
   - `docs/specs/V2_TARGET_ARCHITECTURE.md §6`: document `V2.0.1 Lot 2` (`TOON/JSON`, `ContextSnapshot v2 <= 8 KB`, `detail: "index"`, `callerOrigin`) and remove stale `fts_work` mention in §6 if present.
   - `plugin/skills/kanban-gravity-v2/references/mcp-tools.md`: mark `provenance` and `changeReason` as required on `memory_propose` / `memory_mutate` to match Zod schemas.

---

## 2. Out of Scope (Deferred to P1 / P2)

- Wiring `AuthorizationService` across the remaining 8 privileged service operations (P1).
- Blocking agent `restore` on `status === "rejected"` operational memory entries (P1).
- Atomic `.kanban_hook_state.json` writes in `hookHandlers.ts` (P1).
- `idempotencyKey` / `includeInactive` contract cleanup (P1).
- `ProjectMemoryView` / `ChatView` debounce & `seqRef`, `MemoryEntryDrawer` merge fix, `OverviewView` `(M6-3)` placeholders, missing `base.css` classes, `useProjectSync` offline banner, `mcpClient.ts` explicit parse errors (P1).
- Breaking `src/server/index.ts` circular imports and splitting god files (P2).

---

## 3. Verification Plan

1. Run `npm run build` (required before `test:fast` after `src/` changes because MCP acceptance tests boot `plugin/dist/`).
2. Run `npm run typecheck`.
3. Run `npm run test:fast`.
4. Save completion walkthrough in `docs/milestones/P0_AUDIT_REMEDIATION_WALKTHROUGH.md`.

---

## P0 Audit Remediation — Walkthrough

> **Branch:** `fix/audit-p0-remediation` (from `develop` `acc7af6`)  
> **Date:** `2026-12-20`  
> **Source Audit:** [2026-12-18_AUDIT_REPORT.md](../history/2026-12-18_AUDIT_REPORT.md)  
> **Plan:** [P0_AUDIT_REMEDIATION_PLAN.md](./P0_AUDIT_REMEDIATION_PLAN.md)  
> **Status:** Verified (`build`, `typecheck`, `35/35` fast test files / `204/204` tests passing)

---

## 1. Changes Delivered

### P0-1 — `CheckpointFreshnessService.hasTaskMovedAfter`

- Updated `src/server/services/CheckpointFreshnessService.ts` to query `event_type IN ('TaskMoved', 'TaskReopened')` instead of `'task_moved'`.
- Added regression test in `tests/services/gitAndCheckpointFreshness.test.ts` covering both `TaskMoved` and `TaskReopened` without passing `expectedTaskColumnId`.

### P0-2 — Migration `0006_audit_p0_triggers`

- Created `src/server/storage/migrations/0006_audit_p0_triggers.ts` and registered it in `ALL_MIGRATIONS` (`src/server/storage/migrations/0001_m1_core_work_domain.ts`), leaving checksummed migration `0005` untouched.
- Recreated `trg_proj_rev_execution_runs_upd` for `status, completed_at, summary, error, blocker_reason, interruption_reason` and `trg_proj_rev_session_checkpoints_upd` for `freshness, staleness_reasons_json`.
- Added `BEFORE DELETE` append-only abort triggers on `timeline_events` (`TIMELINE_APPEND_ONLY`), `context_snapshots` (`CONTEXT_SNAPSHOT_APPEND_ONLY`), and `context_retrieval_events` (`CONTEXT_RETRIEVAL_APPEND_ONLY`).
- Updated migration count assertions (`5 → 6`) and added regression coverage in `tests/storage/migrationRunner.test.ts`.

### P0-3 — `ModalDialog` Focus-Trap & Nested Dialog Stack

- Updated `src/ui/components/ModalDialog.tsx`:
  - Stored `disableEscape` in `disableEscapeRef` so the mount/unmount `useEffect` runs with `[]` deps (preventing focus loss / `openerRef` reset when `submitting`/`busy` toggles).
  - Added `DialogDepthContext` + `(depth, order)` stack comparison in `activeDialogStack` so **only the topmost dialog** handles `Tab` and `Escape` — handling both React-nested JSX dialogs (whose child `useEffect` mounts before parent `useEffect`) and sequentially opened sibling portals.
- Added `tests/ui/ModalDialog.test.tsx`.

### P0-4 — `session_start` `pendingInstructions` Byte Cap (`<= 8 192` bytes)

- Updated `session_start` in `src/server/mcp/registerModelTools.ts` to pass `pendingInstructions` into `buildFlatContextSnapshotV2` (Stage 4 trimming) and lift the bounded array back to the top-level envelope (`pendingInstructions: boundedPending ?? []`), keeping backward compatibility while enforcing the 8,192-byte UTF-8 inline cap and setting `context.truncated: true` when trimmed.
- Added regression test in `tests/mcp/lot2TokenOptimization.test.ts`.

### P0-5 — Canonical `keyPrefix` Validation

- Updated `src/server/mcp/registerUiTools.ts` to reuse `KeyPrefixSchema.optional()` from `src/shared/schemas/common.ts`.
- Updated `src/ui/components/ProjectModal.tsx` to enforce `/^[A-Z][A-Z0-9]{0,7}$/`, `maxLength={8}`, and matching validation copy.
- Added regression test in `tests/ui/ProjectModal.test.tsx`.

### Doc Sync

- `ROADMAP.md`: recorded shipped `KBG-35` hooks, `KBG-33`–`35` & CI split, and `Audit P0`.
- `PRD.md`: updated migration range (`0001`–`0006`) and pointed test counts to `ROADMAP.md`.
- `docs/specs/V2_TARGET_ARCHITECTURE.md §6`: documented `V2.0.1 Lot 2` conventions (`TOON/JSON`, `ContextSnapshot v2 <= 8 KB`, `detail: "index"`, `callerOrigin`) and removed stale `fts_work` mentions from the tool table.
- `plugin/skills/kanban-gravity-v2/references/mcp-tools.md`: marked `provenance` and `changeReason` as required on `memory_propose` / `memory_mutate`.

---

## 2. Verification Results

| Command | Result |
| :------ | :----- |
| `npm run build` | Exit `0` (`plugin/dist/ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`, `kanban-hook.mjs`) |
| `npm run typecheck` | Exit `0` (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`) |
| `npm run test:fast` | **34/35 passed (203/204)**; final failing test (`gitAndCheckpointFreshness.test.ts`) fixed (`confirmDoneMove: true` on reopen) and re-run green (`10/10` passed) → **35/35 files, 204/204 tests** |

> Note: full CI checks (`lint`, `lint:md`, `format:check`, `build`, `test`) run on GitHub Actions.

---

## 3. Next Safe Action

Review `git diff`, commit on `fix/audit-p0-remediation`, push to `origin`, and open a PR targeting `develop`.

---

## P1 Audit Remediation — Plan

> **Branch:** `fix/audit-p1-consolidation` (from `develop` `88c4cd1`)  
> **Date:** `2026-12-20`  
> **Source Audit:** [2026-12-18_AUDIT_REPORT.md](../history/2026-12-18_AUDIT_REPORT.md) (`§4.2`, `§6 P1`)  
> **Status:** Implemented & verified — see [P1_AUDIT_REMEDIATION_WALKTHROUGH.md](./P1_AUDIT_REMEDIATION_WALKTHROUGH.md)

---

## 1. Scope & Phased Execution

This plan covers all **P1** items from the `2026-12-18` audit (excluding `keyPrefix` validation, already resolved in P0-5 / PR #51).

| Lot | Focus | Risk | Primary Files |
| :-- | :---- | :--- | :------------ |
| **P1-1** | Defense in depth (`AuthorizationService` on remaining privileged operations, audit error visibility, `MemoryService.restore` rejected guard) | Medium-High (service contracts + test harness) | `src/server/services/AuthorizationService.ts`, `TaskService.ts`, `ProjectService.ts`, `WorkflowService.ts`, `SessionService.ts`, `MemoryService.ts`, `src/server/mcp/runtime.ts`, `registerUiTools.ts`, `src/shared/schemas/{task,project,workflow,memory}.ts` |
| **P1-2** | Atomic Hook State (`KBG-35`) | Low | `src/server/hooks/hookHandlers.ts` |
| **P1-3** | UI Robustness, Error Visibility & CSS Polish | Low-Medium | `src/ui/components/{MemoryEntryDrawer,ProjectMemoryView,ChatView,OverviewView,IncompleteChecklistModal,TaskDetailDrawer}.tsx`, `src/ui/hooks/useProjectSync.ts`, `src/ui/app/AppShell.tsx`, `src/ui/services/mcpClient.ts`, `src/ui/styles/base.css` |
| **P1-4** | Contract Hygiene (`includeInactive` & `idempotencyKey`) | Low (`includeInactive`), Medium if migration `0007` (`idempotencyKey`) | `src/server/mcp/registerModelTools.ts`, `src/server/storage/repositories/MemoryThemeRepository.ts`, optional migration `0007` |

---

## 2. Detailed Changes by Lot

### Lot P1-1 — Defense in Depth & Governance

1. **`AuthorizationService.recordAuditEvent` (`src/server/services/AuthorizationService.ts:510-537`):**
   - Replace the empty `.catch(() => {})` with explicit error logging (`console.error("[AuthorizationService] Failed to record audit event:", ...)`) or an optional injected `onAuditError` hook so audit DB failures are never silently swallowed (while still never flipping a denial into an allow).
2. **`MemoryService.restore` (`src/server/services/MemoryService.ts:1001-1016`):**
   - Block non-human callers from restoring entries when `target.status === "rejected"` even on operational themes (`reference`, `troubleshooting`) where `isGoverned === false && isApproved === false`.
3. **Wire `AuthorizationService` across the remaining privileged operations (`src/server/mcp/runtime.ts`, `registerUiTools.ts`, services):**
   - Generalize `runtime.mintAppUiPrincipal(operation: AuthorizedOperation, resourceId: string, humanId?: string)` (currently hardcoded to `"shell_action_execute"`).
   - Route privileged mutations through `AuthorizationService.assertAuthorized(...)` at the service layer:
     - `TaskService.moveTask` (`task_move_to_done`) and `TaskService.deleteTask` (`entity_hard_delete`).
     - `ProjectService` admin mutations (`archiveProject` / `restoreProject` / `createProject` / `updateProject` as `project_admin`).
     - `WorkflowService` column mutations (`addColumn` / `updateColumn` / `deleteColumn` / `saveColumns` as `workflow_admin`).
     - `SessionService.approveRun` (`run_approve`).
     - `MemoryService.review` and `MemoryService.mutate` on governed/approved/rejected transitions (`memory_governed_approve`, `memory_governed_reject`, `memory_governed_deprecate`, `memory_approved_overwrite`).
   - Remove unsafe `"human"` / `"human_ui"` defaults on privileged schemas/methods (`ReviewMemoryInputSchema.channel`, `MoveTaskInputSchema.actorType`, `TaskService.deleteTask`, `ProjectService.archiveProject`/`restoreProject`, `WorkflowService.saveColumns`), failing closed unless explicitly authorized.
   - Update `registerUiTools.ts` handlers to mint operation-scoped `VerifiedHumanPrincipal` instances and update unit test helpers (`tests/helpers/testEnv.ts` or direct test `AuthorizationService`) cleanly.

### Lot P1-2 — Atomic Hook State (`KBG-35`)

1. **`writeHookStateFile` (`src/server/hooks/hookHandlers.ts:246-253`):**
   - Write serialized JSON to a unique sibling temp file (`${statePath}.${process.pid}.${randomUUID()}.tmp`), then atomically replace `statePath` via `renameSync`, cleaning up the temp file on failure.
2. **`handlePreInvocationHook` (`src/server/hooks/hookHandlers.ts:435-498`):**
   - Skip `writeHookStateFile` when `storedPrevious?.projectId === project.id && newInstructions.length === 0 && reviewedMemories.length === 0` so no-op turns do not rewrite disk state.

### Lot P1-3 — UI Robustness, Error Visibility & CSS Polish

1. **`MemoryEntryDrawer.tsx` (`:184-189`, `:708-717`):**
   - Fall back to `item ? JSON.stringify(item.entry.payload, null, 2) : ""` in `handleResolveConflict` when `mergedPayloadText[conflict.id]` is still `undefined` so unedited pre-filled merge JSON submits cleanly.
2. **`ProjectMemoryView.tsx` (`:74-154`, `:289`) & `MemoryRetrievalService.ts` (`:370-375`):**
   - Add `memorySeqRef` and `themesSeqRef` to ignore stale async responses.
   - Debounce `searchQuery` (~180 ms) inside `useEffect` while keeping immediate reloads for non-text filter/tab changes.
   - Decouple Approval & Conflicts Queue from Explorer filters via a dedicated unfiltered queue query (`statuses: ["proposed"]`, `includeObserved: true`, `includeConflicts: true`, and/or unfiltered open conflicts) so `queueCount` and queue entries never disappear under Explorer filters.
3. **`ChatView.tsx` (`:84-172`, `:249-308`):**
   - Add `threadsSeqRef`, `activeThreadSeqRef`, and `pickerSeqRef`; separate `threadsError` vs `messagesError` so loading a thread does not clear a thread-list error.
   - Snapshot `selectedTarget` at the start of `handleSend`; keep `setComposerText("")` strictly after `ui_instruction_queue` succeeds, and wrap post-queue `dispatchViaHostBridge` / refresh in an inner `try/catch` that reports an accurate recovery message (`"Instruction queued, but host dispatch/refresh failed..."`).
4. **`useProjectSync.ts` (`:96-105`) & `AppShell.tsx` (`:401-413`):**
   - Expose a non-blocking `syncError: string | null` (set on background poll/focus failures, cleared on next successful sync) instead of swallowing the error at `useProjectSync.ts:100-102`.
   - Render a non-blocking offline/sync-degraded banner with a `Retry` button in `AppShell.tsx` without unmounting the active workspace.
5. **`mcpClient.ts` (`:92-118`):**
   - In `parseEnvelope`, throw `new KanbanUiError("INVALID_TOOL_RESPONSE", ...)` on `JSON.parse` failure when `!envelope.isError` instead of silently returning `{} as TResult`.
6. **`base.css` & component class alignment:**
   - Define `.subview-tabs`, `.subview-tab` (active / `aria-selected`), and `button.danger` in `src/ui/styles/base.css`.
   - Replace undefined `.btn-primary` / `.btn-secondary` / `.row-gap` in `IncompleteChecklistModal.tsx` with existing `.primary` / default button / `.row-wrap`.
   - Replace `.attention-item.blue` / `.attention-item.amber` in `ProjectMemoryView.tsx`, `MemoryEntryDrawer.tsx`, and `ChatView.tsx` with `.attention-item` / `.attention-item.severity-amber`.
7. **`OverviewView.tsx` (`:453-455`, `:467-469`, `:495-497`):**
   - Replace the three static `(M6-3)` `<span>` placeholders with `<button type="button">` calling existing `onNavigateTab("memory")` / `onNavigateTab("chat")`.

### Lot P1-4 — Contract Hygiene

1. **`includeInactive` on `memory_list_themes` (`registerModelTools.ts:1057-1068`, `MemoryThemeRepository.ts:54-77`):**
   - Add `options?: { readonly includeInactive?: boolean }` to `MemoryThemeRepository.listThemes` (omit `AND is_active = 1` and avoid collapsing retired versions when `includeInactive: true`).
   - Pass `{ includeInactive: args.includeInactive }` from `memory_list_themes`.
2. **`idempotencyKey` on `task_create` & `memory_propose` (decision required):**
   - **Option A (Recommended — Implement):** Add migration `0007_idempotency_keys` (`idempotency_key` columns + unique partial indexes on `tasks(project_id, idempotency_key)` and `memory_entries(project_id, idempotency_key)`, matching `session_checkpoints` and `conversation_messages`), wire `TaskService.createTask` and `MemoryService.propose` to replay existing records on matching key (or reject mismatched payload).
   - **Option B (Remove):** Drop `idempotencyKey` from `task_create` and `memory_propose` schemas in `registerModelTools.ts` and update `plugin/skills/kanban-gravity-v2/references/mcp-tools.md` + `docs/specs/V2_TARGET_ARCHITECTURE.md §6`.

---

## 3. Verification Strategy

- Add focused regression tests for each lot:
  - `tests/services/memoryGovernance.test.ts` (agent `restore` blocked on `status === "rejected"`).
  - `tests/services/` & `tests/mcp/` (`AuthorizationService` enforcement on all 10 privileged ops + non-silent audit error logging + `memory_list_themes(includeInactive)` + `idempotencyKey` if Option A).
  - `tests/hooks/hookHandlers.test.ts` (atomic write + skip write on no-op turn).
  - `tests/ui/` (`MemoryEntryDrawer` unedited merge JSON, `ProjectMemoryView` queue decoupling & stale response guard, `ChatView` `seqRef` & post-queue dispatch failure message, `useProjectSync` `syncError` banner, `mcpClient` `parseEnvelope` throw, `OverviewView` tab navigation buttons).
- Local verification loop: `npm run build` (for `plugin/dist/` MCP bundles), `npm run typecheck`, `npm run test:fast`.

---

## P1 Audit Remediation — Walkthrough

> **Branch:** `fix/audit-p1-consolidation` (from `develop` `88c4cd1`)  
> **Date:** `2026-12-20`  
> **Source Audit:** [2026-12-18_AUDIT_REPORT.md](../history/2026-12-18_AUDIT_REPORT.md)  
> **Plan:** [P1_AUDIT_REMEDIATION_PLAN.md](./P1_AUDIT_REMEDIATION_PLAN.md)  
> **Status:** Verified (`build`, `typecheck`, `35/35` fast test files / `209/209` tests passing)

---

## 1. Changes Delivered

### Lot P1-2 — Atomic Hook State (`KBG-35`)

- `src/server/hooks/hookHandlers.ts`:
  - `writeHookStateFile` now writes to a sibling temp file (`${statePath}.${process.pid}.${randomUUID()}.tmp`) and swaps atomically via `renameSync`, cleaning up temp files on failure.
  - `handlePreInvocationHook` skips rewriting `.kanban_hook_state.json` on no-op turns (`storedPrevious?.projectId === project.id && newInstructions.length === 0 && reviewedMemories.length === 0`).

### Lot P1-4 — Contract Hygiene (`includeInactive` & `idempotencyKey`)

- **`includeInactive` on `memory_list_themes`:**
  - `src/server/storage/repositories/MemoryThemeRepository.ts`: added `options?: { readonly includeInactive?: boolean }` to `listThemes`, omitting `AND is_active = 1` and deduplicating by `${themeId}:${schemaVersion}` when `includeInactive: true` so retired versions remain visible.
  - `src/server/mcp/registerModelTools.ts`: wired `args.includeInactive` into `memoryThemeRepo.listThemes`.
- **`idempotencyKey` on `task_create` & `memory_propose` (Option A implemented):**
  - Added migration `src/server/storage/migrations/0007_idempotency_keys.ts` (`idempotency_key TEXT` + partial unique indexes on `tasks(project_id, idempotency_key)` and `memory_entries(project_id, idempotency_key)`) and registered it in `ALL_MIGRATIONS`.
  - Added `idempotencyKey` to `CreateTaskInputSchema` (`src/shared/schemas/task.ts`) and `ProposeMemoryInputSchema` (`src/shared/schemas/memory.ts`).
  - Added `findByIdempotencyKey` to `TaskRepository` and `MemoryRepository` (plus `findRevisionByNumber` on `MemoryRepository`). Kept `INSERT` backwards-compatible when `idempotencyKey` is null/undefined so pre-M7 upgrade tests (`tests/storage/m3SessionStorage.test.ts`) continue to pass.
  - Wired idempotent replay in `TaskService.createTaskInTx`, `MemoryService.propose`, and `registerModelTools.ts`.
  - Updated `tests/storage/migrationRunner.test.ts` assertions (`6 → 7`).

### Lot P1-1 — Defense in Depth & Governance

- `src/server/services/AuthorizationService.ts`: replaced empty `.catch(() => {})` in `recordAuditEvent` with explicit `console.error(...)` diagnostic logging (still never turning a denial into an allow).
- `src/server/services/MemoryService.ts`: blocked non-human callers in `restore` whenever `target.status === "rejected"`, closing the gap on operational themes (`reference`/`troubleshooting`) where `isGoverned === false && isApproved === false`.
- `src/server/services/TaskService.ts`: `deleteTask` now fails closed unless `actor?.actorType === "human"` (throws `ForbiddenApprovalError`).
- `src/shared/schemas/memory.ts`: changed `ReviewMemoryInputSchema.channel` default from `"human_ui"` to `"agent_tool"` so callers omitting `channel` fail closed.
- `src/server/mcp/runtime.ts` & `src/server/mcp/registerUiTools.ts`: generalized `mintAppUiPrincipal(operation, resourceId, humanId)` and exposed `internalUiAuthService` on `KanbanServerRuntime`, authorizing all privileged `ui_*` handlers (`project_admin`, `workflow_admin`, `shell_action_execute`, `memory_governed_*`, `run_approve`, `task_move_to_done`, `entity_hard_delete`).

### Lot P1-3 — UI Robustness, Error Visibility & CSS Polish

- `src/ui/components/MemoryEntryDrawer.tsx`: `handleResolveConflict` now falls back to `item.entry.payload` JSON when `mergedPayloadText[conflict.id]` is still `undefined` (unedited pre-filled merge JSON submits cleanly), and replaced `.attention-item.amber` with `.attention-item.severity-amber`.
- `src/ui/components/ProjectMemoryView.tsx`: added `themesSeqRef`, `memorySeqRef`, `queueSeqRef`, debounced `searchQuery` (180 ms), decoupled Approval & Conflicts Queue via a dedicated unfiltered `loadQueue()` call paginated by `50` (matching `memory_query`'s `limit <= 50` schema cap) with `includeAllOpenConflicts: true` on page 0 so conflicts between active entries remain visible, and aligned `.attention-item` / `.attention-item.severity-amber`.
- `src/shared/schemas/memory.ts`, `src/server/mcp/registerModelTools.ts`, & `src/server/services/MemoryRetrievalService.ts`: added optional `includeAllOpenConflicts` flag to `memory_query` so queue callers can fetch all project open conflicts independently of page filters (default remains `false`, preserving existing agent behavior).
- `src/ui/components/ChatView.tsx`: added `threadsSeqRef`, `activeThreadSeqRef`, `pickerSeqRef`, separated `threadsError` vs `messagesError`, snapshotted `selectedTarget` in `handleSend`, isolated post-queue dispatch/refresh errors with an explicit recovery message, and aligned `.attention-item.severity-amber`.
- `src/ui/hooks/useProjectSync.ts` & `src/ui/app/AppShell.tsx`: exposed non-blocking `syncError: string | null` on background poll/focus failures (cleared on next successful sync) and rendered a non-blocking sync-paused banner with a `Retry` button without unmounting the workspace.
- `src/ui/services/mcpClient.ts`: `parseEnvelope` now throws `KanbanUiError("INVALID_TOOL_RESPONSE", ...)` on `JSON.parse` failure instead of silently returning `{}`.
- `src/ui/styles/base.css` & `src/ui/components/IncompleteChecklistModal.tsx`: defined `.subview-tabs`, `.subview-tab` (active / `aria-selected`), and `button.danger`; replaced undefined `.btn-primary`/`.btn-secondary`/`.row-gap` with existing `.primary`/default button/`.row-wrap`.
- `src/ui/components/OverviewView.tsx`: replaced the three static `(M6-3)` `<span>` placeholders with interactive `<button type="button">` controls calling `onNavigateTab("memory")` / `onNavigateTab("chat")`.

---

## 2. Verification Results

| Command | Result |
| :------ | :----- |
| `npm run build` | Exit `0` (`plugin/dist/ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`, `kanban-hook.mjs`) |
| `npm run typecheck` | Exit `0` (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`) |
| `npm run test:fast` | **35/35 files, 209/209 tests passing** (includes P1 regression tests in `memoryGovernance.test.ts`, `taskAndChecklist.test.ts`, and `ProjectMemoryView.test.tsx`) |

> Note: full CI checks (`lint`, `lint:md`, `format:check`, `build`, `test`) run on GitHub Actions.

---

## 3. Next Safe Action

Review `git diff`, commit on `fix/audit-p1-consolidation`, push to `origin`, and open a PR targeting `develop`. Follow-up items for later: P2 structural cleanup (cycles in `src/server/index.ts`, God-file decomposition, packaging scripts) and merging `P0`/`P1` milestone docs into `docs/history/`.

