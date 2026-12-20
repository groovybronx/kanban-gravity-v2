# Audit P2 Remediation (Lots P2-1 + P2-2)

> **Date:** `2026-12-20` | **PR:** `#53` (`5d5ce74`) | **Deferred:** Lot `P2-3` (God-file split & `domainTypes.ts` dedup)
> **Source Audit:** [2026-12-18_code-and-prd-audit.md](./2026-12-18_code-and-prd-audit.md)
> **Status:** Delivered (merged into `develop`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Branch:** `fix/audit-p2-maintenance` (from `develop` `692acaa`)  
> **Date:** `2026-12-20`  
> **Source Audit:** [2026-12-18_AUDIT_REPORT.md](./2026-12-18_code-and-prd-audit.md)  
> **Scope:** Lot P2-1 (cycles, dead code, remaining §4.3 items) + Lot P2-2 (packaging scripts, P0/P1 doc archival)  
> **Out of Scope (deferred to Lot P2-3):** God-file decomposition (`registerModelTools.ts`, `MemoryService.ts`, `SessionService.ts`, `TaskDetailDrawer.tsx`, `WorkView.tsx`) and `src/ui/services/domainTypes.ts` deduplication.

---

### 1. Lot P2-1 — Cycles, Dead Code & Remaining §4.3 Fixes

1. **Break all circular dependencies via `src/server/index.ts`:**
   - Update `src/server/mcp/runtime.ts` to import `ActionRunnerService`, `AuthorizationService`, `computeHumanChannelSignature`, `AuthorizedOperation`, and `VerifiedHumanPrincipal` directly from `../services/ActionRunnerService.js` and `../services/AuthorizationService.js` instead of `../index.js`.
   - Verify `graph-it path src/server/mcp/cli.ts --format json` reports `circularDependencies: []`.
2. **Remove 4 confirmed dead symbols (§3.3):**
   - `captureCurrentProcessIdentity` in `src/server/runtime/processIdentity.ts`.
   - `getLatestPayloadFromRevisions` in `src/server/storage/repositories/MemoryRepository.ts`.
   - `UnsupportedEntityTypeError` and `"UNSUPPORTED_ENTITY_TYPE"` in `src/shared/errors.ts`.
   - Unreachable `win32` branch in `spawnBoundedShell` inside `src/server/services/ActionRunnerService.ts` (already blocked earlier in `executeStageAction`).
3. **Remaining §4.3 hardening:**
   - `src/server/services/MemoryService.ts`: check `isSupersededReachable(db, projectId, winner.id, loser.id)` in `resolve_conflict` (`supersede_a` / `supersede_b`) and throw `CycleDetectedError` before assigning `supersededById`.
   - `src/shared/schemas/memory.ts`: add `.strict()` to `ProposeMemoryInputSchema`, `MutateMemoryInputSchema`, `ReviewMemoryInputSchema`, and `QueryMemoryInputSchema`.
   - `src/server/mcp/cli.ts`: honor `PLUGIN_DATA` env var fallback after `--data_dir` and `KANBAN_GRAVITY_DATA_DIR`, before `cwd/.local-data`.
   - **Intentional non-change:** `callerOrigin: "human_ui"` stays as-is because it is a tested audit-only attribution contract (`KBVT-18` in `tests/mcp/lot1Regressions.test.ts` and `tests/mcp/lot2TokenOptimization.test.ts`) while `AuthorizationService` remains fail-closed on privileged operations.

### 2. Lot P2-2 — Packaging Scripts & Doc Archival

1. **Harden `scripts/pack-plugin.mjs`:**
   - Escape single quotes in PowerShell `Compress-Archive` paths (`replace(/'/g, "''")`).
   - Detect stale `plugin/dist/` artifacts against source mtimes when `!skipBuild` so `npm run build` runs automatically when needed.
2. **Harden `scripts/install-plugin.mjs`:**
   - Add `assertSafeTargetDir(targetDir)` guard before `rmSync(..., { recursive: true, force: true })` to refuse deleting filesystem roots, `homedir()`, `REPO_ROOT`, `PLUGIN_DIR`, or any parent directory of `REPO_ROOT` / `homedir()`.
   - Share the same staleness check in `ensureBuilt(skipBuild)`.
3. **Archive P0 & P1 milestone docs:**
   - Merge `P0_AUDIT_REMEDIATION_PLAN.md` + `P0_AUDIT_REMEDIATION_WALKTHROUGH.md` + `P1_AUDIT_REMEDIATION_PLAN.md` + `P1_AUDIT_REMEDIATION_WALKTHROUGH.md` into `docs/history/AUDIT_P0_P1_REMEDIATION.md` and remove the superseded files from `docs/milestones/`.
   - Update `docs/README.md`, `ROADMAP.md`, and `docs/history/2026-12-18_AUDIT_REPORT.md` references.

### 3. Verification

- `graph-it scan && graph-it path src/server/mcp/cli.ts --format json` → `circularDependencies: []`
- `npm run build` → exit `0`
- `npm run typecheck` → exit `0`
- `npm run test:fast` → all tests passing (including new regression test for `resolve_conflict` cycle rejection)

---

## Walkthrough

> **Branch:** `fix/audit-p2-maintenance` (from `develop` `692acaa`)  
> **Date:** `2026-12-20`  
> **Source Audit:** [2026-12-18_AUDIT_REPORT.md](./2026-12-18_code-and-prd-audit.md)  
> **Plan:** [P2_AUDIT_REMEDIATION_PLAN.md](#plan)  
> **Status:** Verified (`circularDependencies: []`, `build`, `typecheck`, `35/35` fast test files / `209/209` tests passing)

---

### 1. Changes Delivered

### Lot P2-1 — Cycles, Dead Code & Remaining §4.3 Fixes

- **Circular dependencies eliminated (`5 → 0`):**
  - `src/server/mcp/runtime.ts`: replaced `../index.js` barrel import with direct imports from `../services/ActionRunnerService.js` and `../services/AuthorizationService.js`.
  - Verified with `graph-it scan && graph-it path src/server/mcp/cli.ts --format json` → `circularDependencies: []`.
- **Dead code removed (§3.3):**
  - `src/server/runtime/processIdentity.ts`: removed unused `captureCurrentProcessIdentity`.
  - `src/server/storage/repositories/MemoryRepository.ts`: removed unused `getLatestPayloadFromRevisions` (and now-unused `type JsonValue` import).
  - `src/shared/errors.ts`: removed unused `UnsupportedEntityTypeError` and `"UNSUPPORTED_ENTITY_TYPE"` error code.
  - `src/server/services/ActionRunnerService.ts`: removed unreachable `win32` branch inside `spawnBoundedShell` (already fail-closed earlier in `executeStageAction`).
- **Remaining §4.3 hardening:**
  - `src/server/services/MemoryService.ts`: added `isSupersededReachable(db, projectId, winner.id, loser.id)` cycle check in `resolve_conflict` (`supersede_a` / `supersede_b`), throwing `CycleDetectedError(loser.id, winner.id, "supersedes")`.
  - `src/shared/schemas/memory.ts`: added `.strict()` to `ProposeMemoryInputSchema`, `MutateMemoryInputSchema`, `ReviewMemoryInputSchema`, and `QueryMemoryInputSchema`.
  - `src/server/mcp/cli.ts`: added `PLUGIN_DATA` env fallback after `--data_dir` and `KANBAN_GRAVITY_DATA_DIR`, before `cwd/.local-data`.
  - **Intentional non-change:** `callerOrigin: "human_ui"` retained because it is a tested audit-only attribution contract (`KBVT-18` in `tests/mcp/lot1Regressions.test.ts` and `tests/mcp/lot2TokenOptimization.test.ts`) while `AuthorizationService` stays fail-closed.

### Lot P2-2 — Packaging Scripts & Doc Archival

- `scripts/pack-plugin.mjs`:
  - Added `escapePowerShellSingleQuoted` for `Compress-Archive` paths on Windows.
  - Added `isDistStale()` check in `ensureBuilt(skipBuild)` so stale `plugin/dist/` artifacts trigger an automatic rebuild when `!skipBuild`.
- `scripts/install-plugin.mjs`:
  - Added `assertSafeTargetDir(targetDir)` before `rmSync(..., { recursive: true, force: true })` to reject filesystem roots, `PLUGIN_DIR`, `REPO_ROOT`, `homedir()`, and any parent of `REPO_ROOT` / `homedir()`.
  - Added matching `isDistStale()` check in `ensureBuilt(skipBuild)`.
- **P0 & P1 doc archival:**
  - Merged `P0_AUDIT_REMEDIATION_{PLAN,WALKTHROUGH}.md` and `P1_AUDIT_REMEDIATION_{PLAN,WALKTHROUGH}.md` into [2026-12-20_audit-p0-remediation.md](./2026-12-20_audit-p0-remediation.md) and [2026-12-20_audit-p1-remediation.md](./2026-12-20_audit-p1-remediation.md) (later split during `chore/docs-reorg`) and removed the 4 superseded files from `docs/milestones/`.
  - Updated [docs/README.md](../../README.md), [ROADMAP.md](../../../ROADMAP.md), and [2026-12-18_code-and-prd-audit.md](./2026-12-18_code-and-prd-audit.md).

---

### 2. Verification Results

| Command | Result |
| :------ | :----- |
| `graph-it scan && graph-it path src/server/mcp/cli.ts --format json` | `circularDependencies: []` |
| `npm run build` | Exit `0` (`plugin/dist/ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`, `kanban-hook.mjs`) |
| `npm run typecheck` | Exit `0` (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`) |
| `npm run test:fast` | **35/35 files, 209/209 tests passing** |

> Note: full CI checks (`lint`, `lint:md`, `format:check`, `build`, `test`) run on GitHub Actions.

---

### 3. Next Safe Action

Review `git diff`, commit on `fix/audit-p2-maintenance`, push to `origin`, and open a PR targeting `develop`. Follow-up: **Lot P2-3** (God-file decomposition & `domainTypes.ts` deduplication) if desired, or prepare the `develop -> main` release PR.
