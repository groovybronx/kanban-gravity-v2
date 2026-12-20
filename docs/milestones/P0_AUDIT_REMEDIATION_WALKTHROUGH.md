# P0 Audit Remediation & Doc Sync — Walkthrough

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
