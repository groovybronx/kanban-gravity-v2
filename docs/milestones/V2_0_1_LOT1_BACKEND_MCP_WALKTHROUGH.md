# V2.0.1 Lot 1 (Backend & MCP Core Hardening) — Walkthrough

> **Scope:** Live E2E Remediation Wave 1 (`KBVT-25`, `KBVT-8`, `KBVT-9`, `KBVT-19`, `KBVT-18`, `KBVT-24`) + `develop` Branch Workflow Policy  
> **Date:** `2026-12-16`  
> **Status:** **Implemented & Fully Verified on `fix/lot1-backend-mcp-core` (ready for PR merge to `develop`)**  
> **Plan:** [V2_0_1_LOT1_BACKEND_MCP_PLAN.md](./V2_0_1_LOT1_BACKEND_MCP_PLAN.md)

---

## 1. Summary of Delivered Changes

### 1.1 Session Continuity & Context Budget (`KBG-10` / `KBVT-25`, `KBG-11` / `KBVT-8`)

- [src/shared/schemas/session.ts](../../src/shared/schemas/session.ts):
  - Changed `EndSessionInputSchema` array fields (`completedWork`, `recentActions`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `staleIfPaths`) from `.default([])` to `.optional()` so `SessionService.endSession` can distinguish omitted inputs from explicit empty arrays.
  - Removed hardcoded `.default(4_000)` from `AssembleContextInputSchema.tokenBudget`.
- [src/server/services/SessionService.ts](../../src/server/services/SessionService.ts):
  - Updated `endSession` to carry over omitted checkpoint fields (`completedWork`, `recentActions`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `staleIfPaths`, `gitBranch`, `gitHeadSha`, and `nextAction` for `paused`) from `latestPrior` within the same task/session, while keeping `operationKind: "end_session"` idempotency intact and avoiding duplicate `context_retrieval_events` entries for carried-over `memoryRefs`.
- [src/server/services/ContextAssembler.ts](../../src/server/services/ContextAssembler.ts):
  - Resolved `effectiveTokenBudget = input.tokenBudget ?? project.settings.defaultTokenBudget` inside `assembleContext`, fixing both `session_start` and `project_get_context`.

### 1.2 Memory Normalization, Conflict Wiring & Governance Revisions (`KBG-12` / `KBVT-9`, `KBG-13` / `KBVT-19`, `KBG-15` / `KBVT-24`)

- [src/shared/schemas/memory.ts](../../src/shared/schemas/memory.ts):
  - Added `.normalize("NFD").replace(/[\u0300-\u036f]/g, "")` in `slugSegment()` so accented French terms normalize cleanly (`tâches` -> `taches`, `préfixes` -> `prefixes`).
- [src/server/services/MemoryService.ts](../../src/server/services/MemoryService.ts) & [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts):
  - Wired the previously dropped `allowConflictCreation: args.forceCreate` argument in `memory_propose`.
  - Updated `DUPLICATE_OR_CONFLICT_DETECTED` error messages to cite `forceCreate` instead of internal `allowConflictCreation`.
- [src/ui/components/MemoryEntryDrawer.tsx](../../src/ui/components/MemoryEntryDrawer.tsx):
  - Preserved immutable `MemoryRevision(changeType: "approve")` rows per [V2_MEMORY_SPEC.md](../specs/V2_MEMORY_SPEC.md) and rendered zero-diff governance transitions as a compact notice (*"Status/governance transition only — no payload fields changed."*) instead of a 100% unchanged diff table.

### 1.3 Audit-Only UI Caller Attribution (`KBG-14` / `KBVT-18`)

- [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts):
  - Added `AuditCallerOriginSchema` (`z.enum(["agent", "human_ui"]).optional()`) and `resolveAuditActor()` on the 6 shared `["model", "app"]` mutation tools (`task_create`, `task_update`, `task_move`, `idea_capture`, `idea_update`, `idea_promote`).
  - Kept `AuthorizationService` strictly fail-closed (`task_move` targeting `done` continues to pass `createAgentPrincipal(...)` regardless of `callerOrigin`).
- [src/ui/services/mcpClient.ts](../../src/ui/services/mcpClient.ts):
  - Automatically injects `callerOrigin: "human_ui"` in `ExtAppsMcpClient.callTool` for those 6 shared mutation tools.

### 1.4 Workflow Governance & Regression Tests

- Configured `develop` branch from `main`, pushed `origin/develop`, and set `develop` as the GitHub default branch (`groovybronx/kanban-gravity-v2`).
- Updated [AGENTS.md](../../AGENTS.md) (§4 Branch & PR Discipline) and [ROADMAP.md](../../ROADMAP.md) (§3 Maintenance / Hardening).
- Added [tests/mcp/lot1Regressions.test.ts](../../tests/mcp/lot1Regressions.test.ts) covering all 6 fixes and the fail-closed `task_move` security invariant through `InMemoryTransport`.

---

## 2. Verification Evidence (`2026-12-16`)

| Check | Command | Result | Key Details |
| :--- | :--- | :--- | :--- |
| **Typecheck (server + UI)** | `npm run typecheck` | **PASS** | `tsc --noEmit && tsc -p tsconfig.ui.json --noEmit` — 0 errors |
| **Lint** | `npm run lint` | **PASS** | `eslint .` — 0 errors, 0 warnings |
| **Fast Vitest Suite** | `npm run test:fast` | **PASS** | `29/29` test files, `169/169` tests passing (including 5 new Lot 1 MCP regression tests) |
| **Full Suite (`npm test`)** | `npm test` | **PASS** | `31/31` test files, `172/172` tests passing (including ADR-05 FTS5 benchmark: `recall@5=1.0`, `recall@10=1.0`, `FP=0`, `P50=0.83ms`, `P95=2.03ms`) |
| **Production Build** | `npm run build` | **PASS** | `plugin/dist/ui/index.html` (`614.68 kB`), `plugin/dist/kanban-server.mjs` (`1.5 MB`), `plugin/dist/kanban-mcp.mjs` (`2.3 kB`) |

---

## 3. Kanban Gravity Dogfooding State (`Kaban_GRAVITY_V2`)

- **Tasks moved to `Review`:** `KBG-10` (`KBVT-25`), `KBG-11` (`KBVT-8`), `KBG-12` (`KBVT-9`), `KBG-13` (`KBVT-19`), `KBG-14` (`KBVT-18`), `KBG-15` (`KBVT-24`).
- **Architecture memory proposed for human approval:**
  - `architecture:mcp-shared-tool-audit-attribution` (Arbitrage A Option 1)
  - `architecture:memory-governance-revision-rendering` (Arbitrage B Option 1)
