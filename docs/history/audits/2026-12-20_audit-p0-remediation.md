# Audit P0 Remediation

> **Date:** `2026-12-20` | **PR:** `#51` (`88c4cd1`) | **Migration:** `0006`
> **Source Audit:** [2026-12-18_code-and-prd-audit.md](./2026-12-18_code-and-prd-audit.md)
> **Status:** Delivered (merged into `develop`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Branch:** `fix/audit-p0-remediation` (from `develop` `acc7af6`)
> **Source:** [2026-12-18_AUDIT_REPORT.md](./2026-12-18_code-and-prd-audit.md) (`P0` lot + doc sync)
> **Status:** Verified — see [P0_AUDIT_REMEDIATION_WALKTHROUGH.md](#plan)

---

### 1. Scope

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
   - `docs/specs/architecture.md §6`: document `V2.0.1 Lot 2` (`TOON/JSON`, `ContextSnapshot v2 <= 8 KB`, `detail: "index"`, `callerOrigin`) and remove stale `fts_work` mention in §6 if present.
   - `plugin/skills/kanban-gravity-v2/references/mcp-tools.md`: mark `provenance` and `changeReason` as required on `memory_propose` / `memory_mutate` to match Zod schemas.

---

### 2. Out of Scope (Deferred to P1 / P2)

- Wiring `AuthorizationService` across the remaining 8 privileged service operations (P1).
- Blocking agent `restore` on `status === "rejected"` operational memory entries (P1).
- Atomic `.kanban_hook_state.json` writes in `hookHandlers.ts` (P1).
- `idempotencyKey` / `includeInactive` contract cleanup (P1).
- `ProjectMemoryView` / `ChatView` debounce & `seqRef`, `MemoryEntryDrawer` merge fix, `OverviewView` `(M6-3)` placeholders, missing `base.css` classes, `useProjectSync` offline banner, `mcpClient.ts` explicit parse errors (P1).
- Breaking `src/server/index.ts` circular imports and splitting god files (P2).

---

### 3. Verification Plan

1. Run `npm run build` (required before `test:fast` after `src/` changes because MCP acceptance tests boot `plugin/dist/`).
2. Run `npm run typecheck`.
3. Run `npm run test:fast`.
4. Save completion walkthrough in `docs/milestones/P0_AUDIT_REMEDIATION_WALKTHROUGH.md`.

---

## Walkthrough

> **Branch:** `fix/audit-p0-remediation` (from `develop` `acc7af6`)
> **Date:** `2026-12-20`
> **Source Audit:** [2026-12-18_AUDIT_REPORT.md](./2026-12-18_code-and-prd-audit.md)
> **Plan:** [P0_AUDIT_REMEDIATION_PLAN.md](#plan)
> **Status:** Verified (`build`, `typecheck`, `35/35` fast test files / `204/204` tests passing)

---

### 1. Changes Delivered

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
- `docs/specs/architecture.md §6`: documented `V2.0.1 Lot 2` conventions (`TOON/JSON`, `ContextSnapshot v2 <= 8 KB`, `detail: "index"`, `callerOrigin`) and removed stale `fts_work` mentions from the tool table.
- `plugin/skills/kanban-gravity-v2/references/mcp-tools.md`: marked `provenance` and `changeReason` as required on `memory_propose` / `memory_mutate`.

---

### 2. Verification Results

| Command | Result |
| :------ | :----- |
| `npm run build` | Exit `0` (`plugin/dist/ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`, `kanban-hook.mjs`) |
| `npm run typecheck` | Exit `0` (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`) |
| `npm run test:fast` | **34/35 passed (203/204)**; final failing test (`gitAndCheckpointFreshness.test.ts`) fixed (`confirmDoneMove: true` on reopen) and re-run green (`10/10` passed) → **35/35 files, 204/204 tests** |

> Note: full CI checks (`lint`, `lint:md`, `format:check`, `build`, `test`) run on GitHub Actions.

---

### 3. Next Safe Action

Review `git diff`, commit on `fix/audit-p0-remediation`, push to `origin`, and open a PR targeting `develop`.
