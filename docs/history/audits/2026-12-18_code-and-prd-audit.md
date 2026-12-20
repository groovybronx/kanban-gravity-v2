# Full Code & PRD Audit — Kanban Gravity V2

> **Historical Snapshot Notice:** Point-in-time audit executed on `2026-12-18` against branch `docs/roadmap-mcp-ssot` (based on `develop` `4c0469e`). Findings `P0`, `P1`, and `P2-1`/`P2-2` were subsequently remediated in PRs `#51`, `#52`, and `#53` (see [P0](./2026-12-20_audit-p0-remediation.md), [P1](./2026-12-20_audit-p1-remediation.md), [P2](./2026-12-20_audit-p2-remediation.md)). Lot `P2-3` (God-file decomposition & `domainTypes.ts` dedup) remains deferred.
>
> **Date:** `2026-12-18` (archived into repository: `2026-12-20`, translated from French to English during `chore/docs-reorg`)  
> **Audited Branch:** `docs/roadmap-mcp-ssot` (based on `develop` `4c0469e`, with 9 local modified/uncommitted doc files; `main` at `714466c`, 13 commits behind `develop` at audit time)  
> **Methodology:** Two-phase audit — (1) blind source analysis (`src/`, `plugin/`, `scripts/`, `tests/`) assisted by **Graph-It-Live v1.21.3**, then (2) cross-check against `PRD.md`, `DESIGN.md`, `ROADMAP.md`, `docs/specs/**`, and `docs/decisions/**`.

---

## 1. Executive Summary & Overall Health

| Dimension | Score | Verdict |
| :--- | :---: | :--- |
| **Architecture & SQLite Foundations** | **8.5 / 10** | Very solid (WAL, `BEGIN IMMEDIATE`, bounded retries, FTS5, checksummed migrations, zero SQLi). Two silent SQL/trigger bugs required P0 fixes. |
| **TypeScript Hygiene & Tests** | **9 / 10** | Strong baseline: **0 `any`**, **0 `@ts-ignore`**, **0 `TODO`**, **0 `eslint-disable`** across 32,726 lines; `typecheck` green, **34/34 files (198/198 tests)** passing in 4.7 s, only 6 runtime dependencies. |
| **Security & Human/Agent Boundary** | **7 / 10** | MCP boundary (`25` model / `12` `["app"]`-only at audit time) and `ActionRunnerService` locked down, but **`AuthorizationService` wired on only 2/10 privileged service ops**, `callerOrigin` spoofable for audit attribution, and `memory_mutate(restore)` bypassed human rejection on operational themes. |
| **React 19 Frontend & Accessibility** | **6 / 10** | Rich coverage (4 tabs, zero XSS), but notable UX/a11y debt: broken focus-trap in `ModalDialog`, nested modal collisions, undefined CSS classes, race conditions without `seqRef`, duplicated types (`domainTypes.ts`), and silently swallowed network errors. |
| **PRD Compliance & Doc Sync** | **8 / 10** | Faithful to the PRD vision and 5 core capabilities (Single Stage Authority, 4 tabs, 7 memory themes, 37 MCP tools at audit time, TOON/JSON). Concrete drifts existed (`session_start` 8 KB bypass, ignored `idempotencyKey`, stale `ROADMAP.md` and `architecture.md`). |

**Overall Verdict (at `2026-12-18`):** Healthy, mature project (~7.8/10) where rapid successive lots (`V2.0.1` + `KBG-33/34/35`) introduced targeted silent regressions and modularity debt. No fatal architectural flaw; a focused P0/P1 stabilization pass secured the codebase cleanly.

---

## 2. Project Evolution & Git Hygiene (at Audit Time)

- **Clear trajectory:** 52 structured commits across `M1`–`M6` (`V2.0` on `main` at `714466c`), followed by 13 commits on `develop` covering `V2.0.1` Lots 1–3, `KBG-33`, `KBG-34`, `KBG-35`, and the CI workflow split.
- **Git & Release Observations (at `2026-12-18`):**
  - `main` lagged behind `develop` by 13 commits and no local Git tags existed (`v2.0.0` was subsequently tagged at `714466c` during `chore/docs-reorg`).
  - > 30 local branches and > 40 remote branches accumulated after merge.
  - Active Chronicle handoff (`78c7b5e5_1797582713`) noted uncommitted doc changes on `docs/roadmap-mcp-ssot`.
  - Vitest 3 deprecation warning on `environmentMatchGlobs` in [vitest.config.ts](../../../vitest.config.ts) (migrate to `test.projects`).

---

## 3. Architectural Map (Graph-It-Live v1.21.3)

`graph-it scan` indexed **134/134 files** (87 in `src/`, 38 in `tests/`, 6 in `experiments/`, 2 in `scripts/`), **433 import edges**, **0 out-of-workspace imports**.

### 3.1 Layers & Import Cycles

- **Clean macro-architecture:** `graph-it architecture --level units` reported **0 cross-unit cycles** and **0 upward edges** (`tests -> src`, `src/server -> src/shared`, `src/ui -> src/shared`). All 6 `ui -> server` edges came strictly from integration tests (`tests/ui/`), never from the `src/ui/` bundle.
- **Cycle-free UI:** `graph-it path src/ui/main.tsx` confirmed `circularDependencies: []`.
- **[Medium] 4 internal circular imports in `src/server/mcp/` via barrel `src/server/index.ts`** *(resolved in PR `#53`)*:
  - `registerModelTools.ts -> runtime.ts -> src/server/index.ts -> registerModelTools.ts`
  - `runtime.ts -> src/server/index.ts -> registerUiTools.ts -> runtime.ts`
  - `runtime.ts -> src/server/index.ts -> registerUiTools.ts -> toolHelpers.ts -> runtime.ts`
  - `createMcpServer.ts -> registerModelTools.ts -> runtime.ts -> src/server/index.ts -> createMcpServer.ts`

### 3.2 Complexity Hotspots ("God Files" — Deferred to Lot `P2-3`)

Six files exceeded 1,000 lines out of 32,726 lines in `src/`:

| File | Lines | Diagnosis |
| :--- | :---: | :--- |
| [registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts) | 1,806 | 25 inline tools + projections + `timeline_query` filtering logic that belongs in `TimelineService`. |
| [MemoryService.ts](../../../src/server/services/MemoryService.ts) | 1,736 | `mutate()` (665 L) and `review()` (580 L) duplicate revision/timeline boilerplate and run raw SQL outside repository. |
| [SessionService.ts](../../../src/server/services/SessionService.ts) | 1,519 | Full session/run/checkpoint/recovery/approval lifecycle in one class. |
| [TaskDetailDrawer.tsx](../../../src/ui/components/TaskDetailDrawer.tsx) | 1,111 | Form, checklist, Git links, shell execution, checkpoint, timeline, and run approval in one component. |
| [WorkView.tsx](../../../src/ui/components/WorkView.tsx) | 1,101 | Board DnD, lists/archives, ideas, modals, and drawers without card extraction/memoization. |
| [base.css](../../../src/ui/styles/base.css) | 1,092 | Single stylesheet with missing classes compared to TSX components. |

### 3.3 Confirmed Dead Code (`graph-it tool scan_dead_code` + Manual Verification)

*(Cleaned up in PR `#53`)* — 4 dead items confirmed across `src/` and `tests/`:

- `captureCurrentProcessIdentity` (`processIdentity.ts:416-420`)
- `getLatestPayloadFromRevisions` (`MemoryRepository.ts:728-733`)
- `UnsupportedEntityTypeError` + code `"UNSUPPORTED_ENTITY_TYPE"` (`errors.ts:12,129-137`) — M1 remnant
- Unreachable `win32` branch in `spawnBoundedShell` (`ActionRunnerService.ts:517-522`), blocked upstream at lines 396–401
- Duplicate error code: `InvalidMemoryStateError` and `InvalidStateError` (`errors.ts:230-240`) both emitted `"INVALID_STATE"`.

---

## 4. Prioritized Code Findings

### 4.1 Critical (P0 — Active Bugs or Accessibility/Integrity Flaws, Fixed in PR `#51`)

1. **`task_column_changed` drift detection broken in `CheckpointFreshnessService`:** queried `event_type = 'task_moved'`, while `TaskService` emits `'TaskMoved'` and `'TaskReopened'`.
2. **`ModalDialog` focus-trap reset:** `disableEscape` in `useEffect` deps released `inert` and lost `openerRef.current` on every submit toggle.
3. **Nested modal focus-trap & `Escape` collision:** `IncompleteChecklistModal` inside `TaskDetailDrawer` both listened in capture phase, letting the parent drawer steal focus and close on `Escape`.

### 4.2 High (P1 — Reliability, Security, Contracts, UX, Fixed in PR `#51`/`#52`)

1. **Migration `0005` triggers referencing nonexistent columns:** `failure_reason` (instead of `error`/`blocker_reason`/`interruption_reason`) and `staleness_reasons` (instead of `staleness_reasons_json`) silently failed to bump `projects.project_revision`.
2. **`AuthorizationService` under-used in service layer (2/10 privileged ops):** 8 privileged operations relied solely on MCP `["app"]` isolation and default `actorType: "human"`.
3. **`session_start` bypassed `<= 8,192`-byte inline cap for `pendingInstructions`:** placed outside Stage 4 trimming.
4. **`idempotencyKey` accepted but silently ignored** on `task_create` and `memory_propose`; `includeInactive` ignored on `memory_list_themes`.
5. **Non-atomic RMW race on hook state (`KBG-35`):** `.kanban_hook_state.json` written directly without temp file + atomic `renameSync`.
6. **UI functional bugs & race conditions:** inconsistent `keyPrefix` regex (`[A-Z0-9]{2,10}` vs `/^[A-Z][A-Z0-9]{0,7}$/`), unedited merge JSON rejected in `MemoryEntryDrawer`, Approval Queue coupled to Explorer filters without debounce/`seqRef` in `ProjectMemoryView`, missing `seqRef` and lost draft on error in `ChatView`, silently swallowed errors in `useProjectSync`, `mcpClient.ts:parseEnvelope`, and `AuthorizationService.recordAuditEvent`, plus undefined CSS classes (`.subview-tabs`, `.btn-primary`, `.btn-secondary`, `.danger`, `.attention-item.blue`, `.attention-item.amber`).

### 4.3 Medium (P2 — Governance, Hygiene, Packaging, Fixed in PR `#52`/`#53`)

- `restore` governance breach allowing agents to reactivate human-rejected operational memory (`status: "rejected"`).
- Audit attribution spoofing via `callerOrigin: "human_ui"` on 6 task/idea model tools.
- Missing `BEFORE DELETE` append-only triggers on `timeline_events`, `context_snapshots`, and `context_retrieval_events`.
- Missing `isSupersededReachable` acyclicity check in `resolve_conflict` and missing `.strict()` on memory input schemas.
- Static `(M6-3)` placeholders in `OverviewView.tsx`.
- Unescaped PowerShell interpolation in `pack-plugin.mjs`, missing `rmSync` safety guard in `install-plugin.mjs`, and stale `dist/` detection gap.
- `mcp/cli.ts` ignoring `PLUGIN_DATA` env var.
- Duplicated UI types in `domainTypes.ts` (480 L, **deferred to Lot `P2-3`**).

---

## 5. Real Code vs. PRD, DESIGN.md & Documentation

### 5.1 Fully Compliant Areas

- **Single Stage Authority (`PRD §3.2`, `ADR-01`):** `Task.columnId -> WorkflowColumn.role`, zero stored `Task.status`, `ExecutionRun.status` separated.
- **5 core capabilities & 4-tab shell (`PRD §1.3`, `§4.1`, `POD-01`):** Board, Ideas (`1..N` repeatable promotion + `derived_from`), Dynamic Memory (7 themes, 4-layer dedup, FTS5), uncapped Timeline, Session Continuity, 4-tab UI + `⌘K` + `+ New` + `TU-3` picker.
- **Clean-break MCP surface (`POD-11`):** 37 tools at audit time (`25` model + `12` UI; later 38 after PR `#54`), zero V1 aliases, TOON default for model tools, JSON for UI, `detail: "index"` default.
- **Self-contained plugin (`ADR-12`):** isolated `plugin/dist/`, zero `node_modules`/CDN, Node `>= 22.13.0` pre-flight check, synchronized version `2.0.0`.
- **`enrich` on `approved` memory (`memory-engine.md §3`):** additive enrichment preserves `approved` authority as specified.

### 5.2 Code vs. Spec Gaps (at Audit Time)

| Documented Requirement | Original Source | Gap Found |
| :--- | :--- | :--- |
| `session_start` strictly `<= 8,192` bytes inline | `PRD.md §6` | `pendingInstructions` not trimmed by Stage 4. |
| Task drift detection on checkpoint | `architecture.md §3` | `hasTaskMovedAfter` checked `'task_moved'` instead of `'TaskMoved'`/`'TaskReopened'`. |
| Fail-closed `AuthorizationService` | `PRD.md §3.6`, `POD-09` | Wired on only 2/10 ops; `callerOrigin` spoofable. |
| Zero silent fallbacks | `PRD.md §8.2` | `useProjectSync`, `mcpClient.ts:parseEnvelope`, `AuthorizationService.recordAuditEvent` swallowed errors. |
| `idempotencyKey` persistence | `architecture.md §6.1` | Accepted in schema but unpersisted (no `idempotency_keys` table). |
| Navigable Attention Queue & CSS tokens | `DESIGN.md §4–§5` | Static `(M6-3)` placeholders & missing CSS classes in `base.css`. |
| Append-only `TimelineEvent` | `PRD.md §3.5` | Missing `BEFORE DELETE` triggers on `timeline_events`, `context_snapshots`, `context_retrieval_events`. |

### 5.3 Documentation Drifts (at Audit Time)

1. `ROADMAP.md` lagged behind `develop` (still listed `plugin/hooks.json` as deferred after `KBG-35` merged, stale test counts).
2. `architecture.md §6` lacked `V2.0.1 Lot 2` wire details (TOON/JSON, `<= 8 KB` snapshot, `detail: "index"`, `callerOrigin`) and still referenced `fts_work`.
3. `plugin/skills/kanban-gravity-v2/references/mcp-tools.md` marked required `provenance` and `changeReason` as optional.
4. Internal governance contradictions: `POD-05`/`POD-13` marked `Proposed` vs `Approved`; `ADR-09` contradiction; `kanban-v2.db` vs `kanban_v2.db`; `ui://kanban/app.html` vs `ui://kanban-gravity/app.html`.
5. Honestly open post-V2.0 probes: `TU-2 D5` (genuine OS PID reuse `NOT_TESTED`, Windows fail-closed), `TU-4` (`ContextSnapshot` retention), `ADR-05` (numerical FTS5 thresholds).

---

## 6. Prioritized Remediation Plan (Outcome)

- **P0 — High-Impact Quick Fixes** → Delivered in PR `#51` ([2026-12-20_audit-p0-remediation.md](./2026-12-20_audit-p0-remediation.md)): `CheckpointFreshnessService` fix, migration `0006`, `ModalDialog` stack & ref fix, `session_start` 8 KB cap, canonical `keyPrefix` regex.
- **P1 — Security, Reliability & UX Consolidation** → Delivered in PR `#52` ([2026-12-20_audit-p1-remediation.md](./2026-12-20_audit-p1-remediation.md)): `AuthorizationService` defense in depth, `restore` rejected guard, atomic hook state, migration `0007` (`idempotencyKey`), `includeInactive`, UI error visibility/CSS/race fixes.
- **P2 — Maintainability, Packaging & Structural Debt** → Lots `P2-1` + `P2-2` delivered in PR `#53` ([2026-12-20_audit-p2-remediation.md](./2026-12-20_audit-p2-remediation.md)); **Lot `P2-3`** (God-file decomposition & `domainTypes.ts` dedup) deferred. Doc resync completed in `chore/docs-reorg`.
