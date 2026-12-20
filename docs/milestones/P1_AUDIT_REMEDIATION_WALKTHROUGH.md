# P1 Audit Remediation — Walkthrough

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
