# V2.0.1 Lot 1 — Backend & MCP Core Hardening

> **Series:** `v2.0.1` | **Date:** `2026-12-16` | **PR:** `#34` (`aeac8d3`)
> **Status:** Delivered (merged into `develop`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Scope:** Live E2E Remediation Wave 1 (`KBVT-25`, `KBVT-8`, `KBVT-9`, `KBVT-19`, `KBVT-18`, `KBVT-24`) + `develop` Branch Workflow Policy  
> **Date:** `2026-12-16`  
> **Branch:** `fix/lot1-backend-mcp-core` (branched from `develop`, targeting `develop`)  
> **Kanban Tasks (`Kaban_GRAVITY_V2`):** `KBG-10`, `KBG-11`, `KBG-12`, `KBG-13`, `KBG-14`, `KBG-15`  
> **Primary Specs:** [PRD.md](../../../PRD.md), [V2_MEMORY_SPEC.md](../../specs/memory-engine.md), [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md), [AGENTS.md](../../../AGENTS.md)  
> **Walkthrough:** [V2.0.1_HARDENING.md](../TIMELINE.md)

---

### 1. Objective & Context

Live end-to-end testing of the shipped `v2.0.0` plugin on the `KabanVibetest` project surfaced 18 actionable findings (bugs and UX improvements). To avoid uncoordinated fixes or architectural regressions, remediation is split into 4 focused waves, starting with **Lot 1 — Backend & MCP Core Hardening** on the new `develop` integration branch (keeping `main` frozen on the validated `v2.0.0` release baseline).

Before editing any file, incoming dependency impact was mapped with `graph-it path-in` on:

- `src/shared/schemas/memory.ts` (10 referencing server files)
- `src/server/services/SessionService.ts` (5 referencing files)
- `src/server/services/MemoryService.ts` (3 referencing files)
- `src/server/services/IdeaService.ts` (3 referencing files)

---

### 2. Approved Architectural Decisions

1. **Git / GitHub Branching Guardrail (`develop` Default Branch):**
   - `main` remains the protected stable release baseline (`v2.0.0`).
   - `develop` is created from `main`, pushed to `origin/develop`, and configured as the GitHub default branch (`gh repo edit --default-branch develop`).
   - All feature/fix branches branch from `develop` and open PRs into `develop`. [AGENTS.md](../../../AGENTS.md) is updated in this PR.

2. **Arbitrage A — Option 1 (`KBVT-18` / `KBG-14` — UI Audit Attribution on Shared `["model", "app"]` Tools):**
   - Add an optional **audit-only** `callerOrigin?: "agent" | "human_ui"` parameter on the 6 shared `["model", "app"]` mutation tools invoked by the React UI (`task_create`, `task_update`, `task_move`, `idea_capture`, `idea_update`, `idea_promote`).
   - Auto-inject `callerOrigin: "human_ui"` centrally in `ExtAppsMcpClient.callTool` ([src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts)) so no UI call site can drift.
   - **Security Invariant:** `AuthorizationService` remains **100% fail-closed** and never inspects `callerOrigin` (`task_move` to a `done` column continues to pass `createAgentPrincipal(...)` and reject with `FORBIDDEN_APPROVAL_REQUIRED`). The `37`-tool contract (`25` model + `12` `["app"]`-only UI tools) remains unchanged.

3. **Arbitrage B — Option 1 (`KBVT-24` / `KBG-15` — Governance-Only `approve` Revisions):**
   - Preserve the immutable `MemoryRevision(changeType: "approve")` row mandated by [V2_MEMORY_SPEC.md](../../specs/memory-engine.md) (§3 row 4, Deterministic 9-Operation Transition Matrix).
   - Detect zero-diff governance revisions (`previousPayload !== null && diffs.every(d => d.kind === "unchanged")`) in [src/ui/components/MemoryEntryDrawer.tsx](../../../src/ui/components/MemoryEntryDrawer.tsx) and render a compact governance status notice instead of a redundant 100% unchanged diff table.

---

### 3. Scoped Work Items (1 Kanban Task per Fix)

| Kanban Key | Source Ticket | Priority | Root Cause | Scoped Fix | Target Files |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`KBG-10`** | `KBVT-25` | Critical | `EndSessionInputSchema` defaults array fields to `[]`, so `SessionService.endSession` inserts an empty checkpoint that masks the latest `session_checkpoint` and breaks `freshness: "stale"` detection on resume. | Make `completedWork`, `recentActions`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `staleIfPaths` `.optional()` in `EndSessionInputSchema`; carry over omitted fields (plus `gitBranch`, `gitHeadSha`, and `nextAction` for `paused`) from `latestPrior` on the same task/session while preserving `operationKind: "end_session"` idempotency. | [src/shared/schemas/session.ts](../../../src/shared/schemas/session.ts), [src/server/services/SessionService.ts](../../../src/server/services/SessionService.ts) |
| **`KBG-11`** | `KBVT-8` | Medium | `AssembleContextInputSchema` hardcodes `tokenBudget.default(4_000)`, overriding `project.settings.defaultTokenBudget` (`6000`). | Make `tokenBudget` `.optional()` in `AssembleContextInputSchema`; resolve `input.tokenBudget ?? project.settings.defaultTokenBudget` in `ContextAssembler.assembleContext`. | [src/shared/schemas/session.ts](../../../src/shared/schemas/session.ts), [src/server/services/ContextAssembler.ts](../../../src/server/services/ContextAssembler.ts) |
| **`KBG-12`** | `KBVT-9` | Low | `slugSegment()` replaces accented Unicode characters with `-` (`tâches` -> `t-ches`), breaking `canonicalKey` deduplication across accented/unaccented input. | Normalize Unicode via `.normalize("NFD").replace(/[\u0300-\u036f]/g, "")` before `.toLowerCase()`. No destructive DB migration of existing rows. | [src/shared/schemas/memory.ts](../../../src/shared/schemas/memory.ts) |
| **`KBG-13`** | `KBVT-19` | Low | `MemoryService` error messages cite internal `allowConflictCreation` instead of MCP schema field `forceCreate`; additionally, `registerModelTools.ts` accepted `forceCreate` in `memory_propose` without passing it to `MemoryService.propose`. | Forward `allowConflictCreation: args.forceCreate` in `registerModelTools.ts` and align `DUPLICATE_OR_CONFLICT_DETECTED` error messages to `forceCreate`. | [src/server/services/MemoryService.ts](../../../src/server/services/MemoryService.ts), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts) |
| **`KBG-14`** | `KBVT-18` | Medium | Shared `["model", "app"]` mutation tools hardcode `actorType: "agent"`, attributing UI actions to `agent:<convId>`. | Implement Arbitrage A Option 1 (`resolveAuditActor` + `callerOrigin` on the 6 shared mutation tools + automatic injection in `ExtAppsMcpClient.callTool`). | [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts) |
| **`KBG-15`** | `KBVT-24` | Medium | Approving a memory without payload changes rendered a full 100% `unchanged` Before/After diff table. | Implement Arbitrage B Option 1 (keep immutable `approve` revision per spec; render zero-diff governance transitions cleanly in `MemoryEntryDrawer`). | [src/ui/components/MemoryEntryDrawer.tsx](../../../src/ui/components/MemoryEntryDrawer.tsx) |

---

### 4. Verification Plan

1. **Automated Regression Suite:** Add [tests/mcp/lot1Regressions.test.ts](../../../tests/mcp/lot1Regressions.test.ts) exercising all 6 fixes end-to-end through `InMemoryTransport` (including the fail-closed security check proving `task_move` with `callerOrigin: "human_ui"` to `col_done` still throws `FORBIDDEN_APPROVAL_REQUIRED`).
2. **Fast Loop:** `npm run typecheck`, `npm run lint`, `npm run test:fast`.
3. **Pre-PR Gate (after user validation):** `npm test` (full suite including benchmarks & acceptance) and `npm run build` (`plugin/dist/ui/index.html`, `plugin/dist/kanban-mcp.mjs`, `plugin/dist/kanban-server.mjs`).

---

## Walkthrough

> **Scope:** Live E2E Remediation Wave 1 (`KBVT-25`, `KBVT-8`, `KBVT-9`, `KBVT-19`, `KBVT-18`, `KBVT-24`) + `develop` Branch Workflow Policy  
> **Date:** `2026-12-16`  
> **Status:** **Implemented & Fully Verified on `fix/lot1-backend-mcp-core` (ready for PR merge to `develop`)**  
> **Plan:** [V2.0.1_HARDENING.md](../TIMELINE.md)

---

### 1. Summary of Delivered Changes

#### 1.1 Session Continuity & Context Budget (`KBG-10` / `KBVT-25`, `KBG-11` / `KBVT-8`)

- [src/shared/schemas/session.ts](../../../src/shared/schemas/session.ts):
  - Changed `EndSessionInputSchema` array fields (`completedWork`, `recentActions`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `staleIfPaths`) from `.default([])` to `.optional()` so `SessionService.endSession` can distinguish omitted inputs from explicit empty arrays.
  - Removed hardcoded `.default(4_000)` from `AssembleContextInputSchema.tokenBudget`.
- [src/server/services/SessionService.ts](../../../src/server/services/SessionService.ts):
  - Updated `endSession` to carry over omitted checkpoint fields (`completedWork`, `recentActions`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `staleIfPaths`, `gitBranch`, `gitHeadSha`, and `nextAction` for `paused`) from `latestPrior` within the same task/session, while keeping `operationKind: "end_session"` idempotency intact and avoiding duplicate `context_retrieval_events` entries for carried-over `memoryRefs`.
- [src/server/services/ContextAssembler.ts](../../../src/server/services/ContextAssembler.ts):
  - Resolved `effectiveTokenBudget = input.tokenBudget ?? project.settings.defaultTokenBudget` inside `assembleContext`, fixing both `session_start` and `project_get_context`.

#### 1.2 Memory Normalization, Conflict Wiring & Governance Revisions (`KBG-12` / `KBVT-9`, `KBG-13` / `KBVT-19`, `KBG-15` / `KBVT-24`)

- [src/shared/schemas/memory.ts](../../../src/shared/schemas/memory.ts):
  - Added `.normalize("NFD").replace(/[\u0300-\u036f]/g, "")` in `slugSegment()` so accented French terms normalize cleanly (`tâches` -> `taches`, `préfixes` -> `prefixes`).
- [src/server/services/MemoryService.ts](../../../src/server/services/MemoryService.ts) & [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts):
  - Wired the previously dropped `allowConflictCreation: args.forceCreate` argument in `memory_propose`.
  - Updated `DUPLICATE_OR_CONFLICT_DETECTED` error messages to cite `forceCreate` instead of internal `allowConflictCreation`.
- [src/ui/components/MemoryEntryDrawer.tsx](../../../src/ui/components/MemoryEntryDrawer.tsx):
  - Preserved immutable `MemoryRevision(changeType: "approve")` rows per [V2_MEMORY_SPEC.md](../../specs/memory-engine.md) and rendered zero-diff governance transitions as a compact notice (*"Status/governance transition only — no payload fields changed."*) instead of a 100% unchanged diff table.

#### 1.3 Audit-Only UI Caller Attribution (`KBG-14` / `KBVT-18`)

- [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts):
  - Added `AuditCallerOriginSchema` (`z.enum(["agent", "human_ui"]).optional()`) and `resolveAuditActor()` on the 6 shared `["model", "app"]` mutation tools (`task_create`, `task_update`, `task_move`, `idea_capture`, `idea_update`, `idea_promote`).
  - Kept `AuthorizationService` strictly fail-closed (`task_move` targeting `done` continues to pass `createAgentPrincipal(...)` regardless of `callerOrigin`).
- [src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts):
  - Automatically injects `callerOrigin: "human_ui"` in `ExtAppsMcpClient.callTool` for those 6 shared mutation tools.

#### 1.4 Workflow Governance & Regression Tests

- Configured `develop` branch from `main`, pushed `origin/develop`, and set `develop` as the GitHub default branch (`groovybronx/kanban-gravity-v2`).
- Updated [AGENTS.md](../../../AGENTS.md) (§4 Branch & PR Discipline) and [ROADMAP.md](../../../ROADMAP.md) (§3 Maintenance / Hardening).
- Added [tests/mcp/lot1Regressions.test.ts](../../../tests/mcp/lot1Regressions.test.ts) covering all 6 fixes and the fail-closed `task_move` security invariant through `InMemoryTransport`.

---

### 2. Verification Evidence (`2026-12-16`)

| Check | Command | Result | Key Details |
| :--- | :--- | :--- | :--- |
| **Typecheck (server + UI)** | `npm run typecheck` | **PASS** | `tsc --noEmit && tsc -p tsconfig.ui.json --noEmit` — 0 errors |
| **Lint** | `npm run lint` | **PASS** | `eslint .` — 0 errors, 0 warnings |
| **Fast Vitest Suite** | `npm run test:fast` | **PASS** | `29/29` test files, `169/169` tests passing (including 5 new Lot 1 MCP regression tests) |
| **Full Suite (`npm test`)** | `npm test` | **PASS** | `31/31` test files, `172/172` tests passing (including ADR-05 FTS5 benchmark: `recall@5=1.0`, `recall@10=1.0`, `FP=0`, `P50=0.83ms`, `P95=2.03ms`) |
| **Production Build** | `npm run build` | **PASS** | `plugin/dist/ui/index.html` (`614.68 kB`), `plugin/dist/kanban-server.mjs` (`1.5 MB`), `plugin/dist/kanban-mcp.mjs` (`2.3 kB`) |

---

### 3. Kanban Gravity Dogfooding State (`Kaban_GRAVITY_V2`)

- **Tasks moved to `Review`:** `KBG-10` (`KBVT-25`), `KBG-11` (`KBVT-8`), `KBG-12` (`KBVT-9`), `KBG-13` (`KBVT-19`), `KBG-14` (`KBVT-18`), `KBG-15` (`KBVT-24`).
- **Architecture memory proposed for human approval:**
  - `architecture:mcp-shared-tool-audit-attribution` (Arbitrage A Option 1)
  - `architecture:memory-governance-revision-rendering` (Arbitrage B Option 1)
