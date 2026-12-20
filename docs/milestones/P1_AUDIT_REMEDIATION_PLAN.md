# P1 Audit Remediation — Implementation Plan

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
