# Kanban Gravity V2 — Implementation Roadmap

> **Source of Truth for Execution Order:** Synthesized from [PRD.md](./PRD.md), [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md#7-acceptance-criteria--verification-plan), and archived pre-V2 readiness records ([docs/archive/](./docs/archive/)).  
> **Current Status (`2026-12-18`):** **V2.0 Shipped (`v2.0.0`) & V2.0.1 Hardening Active** — See [V2.0 Baseline](./docs/history/V2.0_BASELINE.md) (`M1`–`M3`, `M5`, `M6`, isolated `plugin/` packaging; `M4` descoped) and [V2.0.1 Hardening](./docs/history/V2.0.1_HARDENING.md) (`Lot 1`–`Lot 3`). Authoritative MCP tool contract & counts live in [V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools).

---

## 1. Milestone Overview (`M1` → `M6`)

Development follows a strict bottom-up dependency order so every upper layer builds on verified storage, domain invariants, and security boundaries:

| Milestone | Scope | Required PO Decisions | Required Technical Gates | Acceptance Criteria | Current Status |
| :-------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1** | **Core Storage, Migrations & Work Domain** (`Project`, `WorkflowColumn`, `Task`, `TaskChecklistItem`, `Idea`, `EntityLink`, `TimelineEvent`) | `POD-03` ✅ (`POD-05`, `POD-13` non-blocking; `POD-10` superseded by Greenfield V2 DB) | **`TU-2` M1 SQLite gate** ✅ (`81b2499`) | `#1`, `#13` (work-domain parts; see §2) | **Merged on `main` (PR #4, `63ac5d9`)** |
| **M2** | **Dynamic Project Memory & FTS5 Engine** (`MemoryThemeSchema`, `MemoryEntry`, `MemoryRevision`, `MemoryConflict`, 4-Layer Dedup, FTS5 retrieval) | **`POD-04`** ✅, **`POD-06`** ✅, **`POD-07`** ✅ (registry storage; editor UI deferred to V2.1) | `ADR-05` 7-theme FTS5 benchmark baseline ✅ (numerical threshold ratification pending) | `#2`–`#7`, memory part of `#13` | **Merged on `main` (PRs #5–#7, `77201ce`)** |
| **M3** | **Session Continuity, Context Transparency & Authorization** (`AgentSession`, `ExecutionRun`, `SessionCheckpoint`, `ContextSnapshot`, `AuthorizationService`, `GitService`, `actionRunner`) | **`POD-08`** ✅, **`POD-12`** ✅, **`POD-09`** _(privileged auth workstream — blocked by design until runtime `TU-1`)_ | **`TU-2` `D5`** ⏳ (genuine PID reuse unverified; `G0-C` open), **`TU-1`** _(doc assessment recorded; runtime probe pending for privileged channel)_ | `#8`, `#9`, `#11`, `#12` ✅ | **Implemented (`M3-0`–`M3-5`, [V2.0 Baseline — M3](./docs/history/V2.0_BASELINE.md))** — non-privileged workstreams & acceptance `#8`/`#9`/`#11`/`#12` verified; `G0-A`/`G0-B`/`G0-C` remain open |
| **M4** | ~~V1 → V2 Non-Destructive Data Migration Importer~~ _(Greenfield V2 DB — no V1 → V2 data migration)_ | ~~`POD-04`~~, ~~`POD-10`~~ _(Superseded `2026-12-14`)_ | N/A | ~~`#14`~~ _(Descoped)_ | **DESCOPED** _(Greenfield V2 DB, PO `2026-12-14`)_ |
| **M5** | **Target MCP Server, Privileged Human Channel, Agent Rules & Packaging** (model & `["app"]`-only UI tools per [V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools), self-contained `dist/` bundle) | **`POD-09`** ✅ _(Option A)_, **`POD-11`** ✅ _(clean tool surface only, no `--legacy-aliases`)_ | **`TU-1`** ✅ _(`["app"]` host-router isolation confirmed `2026-12-15`)_ | `InMemoryTransport` suite (`#1`, `#11`) ✅ | **Complete (`M5-1` PR #20 + `M5-2`, [V2.0 Baseline — M5](./docs/history/V2.0_BASELINE.md))** |
| **M6** | **React 19 UI (`Overview \| Work \| Project Memory \| Chat`) & Tests** | **`POD-01`** ✅ _(Option A)_, **`POD-02`** ✅ _(Option A)_, **`POD-07`** ✅ (V2.0 UI boundary: built-in themes only) | **`TU-1`** ✅ _(live sync & `["app"]` isolation confirmed)_, **`TU-3`** ✅ _(darwin verified; linux/win32 contract-verified)_ | `#10` + `jsdom` + security/bundle audit ✅ | **Complete (`M6-0`–`M6-4`, [V2.0 Baseline — M6](./docs/history/V2.0_BASELINE.md))** — `29/29` files, `162/162` tests passing |

---

## 2. Detailed Milestone Breakdown

### Milestone 1 — Core Storage, Migrations & Work Domain

- **Primary Specs:** [PRD.md](./PRD.md) (§3.1–§3.5), [V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md), [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) (§1–§2), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-01`, `ADR-02`).
- **Deliverables:**
  1. TypeScript strict project scaffold (`package.json`, `tsconfig.json`, test runner, Zod domain schemas).
  2. `SqliteTransactionManager` (`node:sqlite` `DatabaseSync`, `WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `BEGIN IMMEDIATE`, `5000 ms` `busy_timeout` ceiling clamped per retry to remaining `retryDeadlineMs`, bounded `SQLITE_BUSY` retry).
  3. Schema migration runner & M1 DDL: `projects`, `workflow_columns` (`POD-03` Option A: `>= 1 backlog/active/done`, 4 strict roles), `tasks`, `task_checklist_items`, `ideas`, `entity_links` (with polymorphic integrity triggers), and `timeline_events` _(note: `POD-10` orphaned V1 `execution_runs.legacy_task_id` XOR schema is superseded by the `2026-12-14` Greenfield V2 DB decision)_.
  4. Core DAOs & domain services (`ProjectService`, `WorkflowService`, `TaskService`, `IdeaService`, `TimelineService`, `EntityLinkService`) with unit/integration tests verifying `PRAGMA foreign_key_check`. M1 verifies only the work-domain portions of Acceptance `#1` (service-level `task_create` / `task_update`, including checklist toggles and tag appends) and `#13` (`idea_promote` rollback). Full `#1` runs through the `InMemoryTransport` suite in M5, and the memory-mutation portion of `#13` is verified in M2.

### Milestone 2 — Dynamic Project Memory & FTS5 Engine

- **Primary Specs:** [V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-03`, `ADR-04`, `ADR-05`).
- **Pre-entry Gates:** PO sign-off on **`POD-04`** ✅ (Option A) and **`POD-06`** ✅ (Option A) (plus **`POD-07`** ✅ Option B).
- **Deliverables:** `memory_theme_schemas` registry (7 built-in schemas), `memory_entries`, immutable `memory_revisions`, `memory_conflicts`, 9-operation governance matrix, 4-layer dedup/conflict detector, FTS5 (`bm25`) 3-tier retrieval, and `ADR-05` benchmark sign-off.

### Milestone 3 — Session Continuity, Context Transparency & Authorization

- **Primary Specs:** [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) (§3–§5), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-06`, `ADR-07`, `ADR-08`).
- **Pre-entry Gates:** **`TU-2` `D5`** ⏳ (OS process-start identity/liveness is unit-tested and synthetic `D5-2S` passes, but genuine OS PID reuse is unverified, [D5_PROCESS_IDENTITY_REPORT.md](./experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md)) plus the monotonic `heartbeat_seq` design requirement (not satisfied by D5), **`POD-08`** ✅ (Option A), **`POD-12`** ✅ (Option A); **`TU-1`** assessment recorded ([TU-1_HOST_TRUST_BOUNDARY_REPORT.md](./experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md)) — runtime host probe & **`POD-09`** remain pending, so privileged human operations stay blocked by design in M3.
- **Deliverables:** `AgentSession`, `ExecutionRun` lease/fencing recovery, `SessionCheckpoint`, `ContextSnapshot` & `ContextRetrievalEvent`, `AuthorizationService`, read-only `GitService`, and reused/hardened `actionRunner`.

### Milestone 4 — ~~V1 → V2 Non-Destructive Data Migration Importer~~ _(DESCOPED — Greenfield V2 DB)_

- **Status:** **DESCOPED (`2026-12-14` Product Owner Decision).** Kanban Gravity V2 starts on a clean greenfield SQLite database without a V1 → V2 data migration importer.
- **Historical Reference:** [V2_DATA_MIGRATION_STRATEGY.md](./docs/archive/legacy/V2_DATA_MIGRATION_STRATEGY.md) (archived), `POD-10` / `ADR-10` (superseded), and Acceptance `#14` (descoped). Milestone numbering (`M1`–`M3`, `M5`–`M6`) is preserved for cross-document traceability.

### Milestone 5 — Target MCP Server, Privileged Channel & Packaging

- **Primary Specs:** [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) (§6), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-09`, `ADR-12`).
- **Pre-entry Gates:** **`TU-1`** ✅ (`["app"]` host-router isolation & loopback `fetch` verified `2026-12-15`), **`POD-09`** ✅ (`Option A` approved `2026-12-15`), **`POD-11`** ✅ (strict clean tool surface only — **no `--legacy-aliases`** or V1 fallback code).
- **Deliverables:** Model tools + `["app"]`-only UI tools behind verified human channel (see [V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools)), updated plugin `AGENTS.md` / `SKILL.md`, self-contained `dist/` bundle (`ADR-12`), and `InMemoryTransport` acceptance test suite.

### Milestone 6 — React 19 UI & End-to-End Verification

- **Primary Specs:** [PRD.md](./PRD.md) (§4), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-11`), [DESIGN.md](./DESIGN.md).
- **Pre-entry Gates:** **`POD-01`** ✅ (4-tab shell), **`POD-02`** ✅ (column deletion reassignment UX), **`TU-1`** ✅ (live sync/IPC), **`TU-3`** ✅ (cross-platform folder picker).
- **Deliverables:** React 19 UI (`Overview | Work | Project Memory | Chat`), contextual Timeline, `ui_pick_workspace` cross-platform fallback, and `jsdom` + Testing Library suite.

---

## 3. V2.0 Maintenance / Hardening & Technical Probes

V2.0 is shipped as the active baseline (`M1`–`M3`, `M5`, `M6`). The following technical items remain tracked under **V2.0 Maintenance / Hardening**:

| Probe / Gate | Scope | Current Status |
| :----------------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`TU-2`** | Multi-Window SQLite Contention, `SIGKILL` recovery & Lease/Fencing | **M1 Gate Met (`81b2499`)** — Phases A (IDE R1–R3), B/B5, C (`C1`–`C3` + `C4` probe → kill → retry), Phase D (`D1`–`D4`, `D6`–`D8B` + IPC `T1`–`T7`) verified. **`D5` genuine OS PID reuse remains OPEN (`NOT_TESTED`; only synthetic `D5-2S` evidence; `G0-C` open).** |
| **`TU-1`** | Antigravity Host Reality (`["app"]` isolation, caller identity, session ID, iframe CSP loopback, notifications) | **Runtime Probe Completed (`2026-12-15`)** ([TU-1_HOST_TRUST_BOUNDARY_REPORT.md](./experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md)) — `["app"]` host-router isolation, `127.0.0.1` loopback `fetch`, and host `_meta["antigravity.google/conversation_id"]` confirmed on `antigravity-client v1.0.0`; M5 unblocked. |
| **`TU-3`** | Cross-Platform Workspace Picker (`osascript` / PowerShell / `zenity` / headless fallback) | **Probe Completed (`2026-12-15`)** ([TU-3_WORKSPACE_PICKER_REPORT.md](./experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md)) — `5/5 PASS`; `darwin` `osascript` + locale-independent `(-128)` cancel + server directory validation + headless/SSH/CI/`ENOENT` fallback verified; Linux/Windows contracts mocked; M6 unblocked. |
| **`TU-4`** | `ContextSnapshot` Retention & Cold-Archival Policy (`ADR-07`, `POD-12`) | **Open (Not Run)** — Post-V2.0 operational pruning (`POD-12` remains non-destructive by default until thresholds are validated). |
| **`ADR-05`** | Lexical `FTS5` vs. Semantic Search 6-Metric Benchmark | **Baseline recorded; numerical threshold ratification pending** — 210-entry 7-theme corpus (`recall@5 = 1.0`, `recall@10 = 1.0`, `dup = 1.0`, `contradiction = 1.0`, `FP = 0.0`, `P50 = 0.63 ms`, `P95 = 1.28 ms`, `paraphraseRecall = 0.50` logged as V2.1 semantic baseline). |
| **`Agent Guide`** | Packaged Agent Cognitive Layer (`plugin/rules/AGENTS.md`, `plugin/skills/kanban-gravity-v2/SKILL.md`, `plugin/hooks.json`) | **Updated (`2026-12-16`) & Hooks Shipped (`KBG-35`, PR #45)** ([V2.0 Baseline — Agent Guide](./docs/history/V2.0_BASELINE.md)) — Aligned runtime rules and skill with `PRD.md` and `ContextAssembler` priority model, entity decision matrix, and end-to-end execution cycle; Autonomous Agent <-> Plugin Bridge lifecycle hooks shipped via `KBG-35`. |
| **`V2.0.1 Lot 1`** | Live E2E Backend/MCP Core Hardening (`KBVT-25`, `KBVT-8`, `KBVT-9`, `KBVT-19`, `KBVT-18`, `KBVT-24`) | **Merged to `develop` (PR #34, `2026-12-16`)** ([V2.0.1 Hardening — Lot 1](./docs/history/V2.0.1_HARDENING.md)) — `session_end` checkpoint carry-over & freshness, `defaultTokenBudget` resolution, NFD `canonicalKey` normalization, `forceCreate` wiring, audit-only `callerOrigin`, and zero-diff governance revision rendering (`31/31` test files, `172/172` tests passing). |
| **`V2.0.1 Lot 2`** | Token & MCP v2 Optimization (`KBVT-29`: dual-format TOON/JSON, flat `ContextSnapshot v2` `<= 8 KB`, `detail: "index"`, frugal orientation) | **Merged to `develop` (PR #35, `2026-12-16`)** ([V2.0.1 Hardening — Lot 2](./docs/history/V2.0.1_HARDENING.md)) — `@toon-format/toon` default for model tools + pure JSON for UI (`enrichUiToolArgs`), flat `ContextSnapshot v2` (`8,002 B`), `detail: "index"` default (`task_search` `>70%` reduction), `task_get`/`memory_query` dedup, frugal orientation rules (`SKILL.md`/`AGENTS.md`), and cold-resume benchmark (`3,670` tokens vs `78,200` baseline). |
| **`V2.0.1 Lot 3`** | UI Work, Board, Ideas, Key IDs & Modals (`KBVT-28`, `KBVT-10`, `KBVT-11`, `KBVT-12`, `KBVT-16`, `KBVT-17`) | **Merged to `develop` (`2026-12-17`)** ([V2.0.1 Hardening — Lot 3](./docs/history/V2.0.1_HARDENING.md)) — `ProjectModal` & modal/drawer opacity fix, Board DnD visual feedback + drawer column selector, human-only Done reopen via `ui_task_complete(action="reopen")` (preserving the MCP tool contract) + agent block, `IncompleteChecklistModal` guard, click-to-copy `EntityKeyBadge` + clickable `derived_from` links, and server-side Ideas `tag`/`pinnedOnly` filters. |
| **`KBG-33`–`35` & CI** | EntityLinks (`KBG-33`), Multi-task Run Chaining (`KBG-34`), Agent Bridge Hooks (`KBG-35`), Split CI (`quick`/`full`/`docs`/`release`) | **Merged to `develop` (PRs #45–#47, `2026-12-18`)** — Lifecycle hooks (`plugin/hooks.json`), session/task binding, and split CI workflows. |
| **`Audit P0`** | P0 Audit Remediation (`CheckpointFreshnessService`, migration `0006`, `ModalDialog` stack, `session_start` 8 KB cap, canonical `keyPrefix`) + Doc Sync | **Merged to `develop` (PR #51, `88c4cd1`, `2026-12-20`)** ([History](./docs/history/AUDIT_P0_P1_REMEDIATION.md)) — `35/35` fast test files, `204/204` tests passing. |
| **`Audit P1`** | P1 Audit Consolidation (defense in depth / `AuthorizationService`, atomic hooks, `idempotencyKey` migration `0007`, `includeInactive`, UI robustness & error visibility) | **Merged to `develop` (PR #52, `692acaa`, `2026-12-20`)** ([History](./docs/history/AUDIT_P0_P1_REMEDIATION.md)) — `35/35` fast test files, `209/209` tests passing. |
| **`Audit P2`** | P2 Maintenance (`P2-1` + `P2-2`: zero `src/server/index.ts` cycles, dead code removal, `resolve_conflict` cycle guard, `.strict()` memory schemas, `PLUGIN_DATA` CLI fallback, script hardening, P0/P1 doc archival) | **Verified on `fix/audit-p2-maintenance` (`2026-12-20`)** ([Plan](./docs/milestones/P2_AUDIT_REMEDIATION_PLAN.md) · [Walkthrough](./docs/milestones/P2_AUDIT_REMEDIATION_WALKTHROUGH.md)) — `circularDependencies: []`, `35/35` fast test files, `209/209` tests passing. `P2-3` (God-file decomposition & `domainTypes.ts` dedup) deferred. |

---

## 4. Cap V2.1+ Backlog

All future features must pass the **PRD-First Alignment** rule in [AGENTS.md](./AGENTS.md) and be reflected in [PRD.md](./PRD.md) before implementation:

| Item / Decision | Scope | Status / Dependencies |
| :---------------- | :--------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| **`POD-07` UI** | Custom Memory Theme Schema UI Editor (runtime creation/editing of custom themes while keeping governed themes locked) | **Deferred to V2.1** — Extensible `memory_theme_schemas` SQLite registry already shipped in M2 |
| **Semantic Eval** | Optional semantic / paraphrase retrieval augmentation if justified against `ADR-05` `paraphraseRecall = 0.50` baseline | **Exploratory (V2.1+)** — Pending `ADR-05` threshold ratification |
| **Context Audit** | Dedicated audit & optimization of context construction and compaction (`ContextAssembler`, `buildFlatContextSnapshotV2`, keep vs. omit policy, and checkpoint fields at max input limits under the 8 KB cap) | **Deferred (`2026-12-20`, PR #51 follow-up)** — Keeps `KBG-21` invariant untouched for now; tracked in [V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md#4-deferred-post-v20-audits--optimizations) |
