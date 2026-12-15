# Kanban Gravity V2 — Implementation Roadmap

> **Source of Truth for Execution Order:** Synthesized from [V2_PRE_IMPLEMENTATION_READINESS.md](./docs/governance/V2_PRE_IMPLEMENTATION_READINESS.md#11-milestone-dependency-matrix), [V2_REUSE_STRATEGY.md](./docs/legacy/V2_REUSE_STRATEGY.md#2-dependency-order-for-v2-construction), and [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md#7-acceptance-criteria--verification-plan).  
> **Current Status (`2026-12-15`):** Specification complete · **`TU-2` M1 SQLite gate met** · **M3 `D5` genuine PID-reuse verification pending** (only synthetic `D5-2S` evidence; `G0-C` open) · **M4 (`V1 → V2 Migration`) DESCOPED** (Greenfield V2 DB decision `2026-12-14`) · **M1 merged on `main` (PR #4, `63ac5d9`)** · **M2 merged on `main` (PRs #5–#7, `77201ce`, `ADR-05` baseline recorded, threshold ratification pending)** · **M3-0 gates & governance in progress** (`POD-08` ✅, `POD-12` ✅, `TU-2 D5` ⏳ (genuine PID reuse unverified), `TU-1` assessment recorded; `POD-09` privileged human channel remains blocked by design in M3).

---

## 1. Milestone Overview (`M1` → `M6`)

Development follows a strict bottom-up dependency order so every upper layer builds on verified storage, domain invariants, and security boundaries:

| Milestone | Scope                                                                                                                                                                                       | Required PO Decisions                                                                                                  | Required Technical Gates                                                                                                                           | Acceptance Criteria                     | Current Status                                                                                                                     |
| :-------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **M1**    | **Core Storage, Migrations & Work Domain** (`Project`, `WorkflowColumn`, `Task`, `TaskChecklistItem`, `Idea`, `EntityLink`, `TimelineEvent`)                                                | `POD-03` ✅ (`POD-05`, `POD-13` non-blocking; `POD-10` superseded by Greenfield V2 DB)                                 | **`TU-2` M1 SQLite gate** ✅ (`81b2499`)                                                                                                           | `#1`, `#13` (work-domain parts; see §2) | **Merged on `main` (PR #4, `63ac5d9`)**                                                                                            |
| **M2**    | **Dynamic Project Memory & FTS5 Engine** (`MemoryThemeSchema`, `MemoryEntry`, `MemoryRevision`, `MemoryConflict`, 4-Layer Dedup, FTS5 retrieval)                                            | **`POD-04`** ✅, **`POD-06`** ✅, **`POD-07`** ✅ (registry storage; editor UI deferred to V2.1)                       | `ADR-05` 7-theme FTS5 benchmark baseline ✅ (numerical threshold ratification pending)                                                                                          | `#2`–`#7`, memory part of `#13`         | **Merged on `main` (PRs #5–#7, `77201ce`)**                                                                                        |
| **M3**    | **Session Continuity, Context Transparency & Authorization** (`AgentSession`, `ExecutionRun`, `SessionCheckpoint`, `ContextSnapshot`, `AuthorizationService`, `GitService`, `actionRunner`) | **`POD-08`** ✅, **`POD-12`** ✅, **`POD-09`** _(privileged auth workstream — blocked by design until runtime `TU-1`)_ | **`TU-2` `D5`** ⏳ (genuine PID reuse unverified; `G0-C` open), **`TU-1`** _(doc assessment recorded; runtime probe pending for privileged channel)_ | `#8`, `#9`, `#11`, `#12`                | **In Progress (PR M3-0 gates & governance)** — non-privileged M3 workstreams unblocked; privileged human channel blocked by design |
| **M4**    | ~~V1 → V2 Non-Destructive Data Migration Importer~~ _(Greenfield V2 DB — no V1 → V2 data migration)_                                                                                        | ~~`POD-04`~~, ~~`POD-10`~~ _(Superseded `2026-12-14`)_                                                                 | N/A                                                                                                                                                | ~~`#14`~~ _(Descoped)_                  | **DESCOPED** _(Greenfield V2 DB, PO `2026-12-14`)_                                                                                 |
| **M5**    | **Target 37-Tool MCP Server, Privileged Human Channel, Agent Rules & Packaging** (`25` model + `12` UI tools, self-contained `dist/` bundle)                                                | **`POD-09`**, **`POD-11`**                                                                                             | **`TU-1`** (host isolation or authenticated local UI IPC)                                                                                          | `InMemoryTransport` suite               | Blocked on M3 + `TU-1`, `POD-09`, `POD-11`                                                                                         |
| **M6**    | **React 19 UI (`Overview \| Work \| Project Memory \| Chat`) & Tests**                                                                                                                      | **`POD-01`**, **`POD-02`**, **`POD-07`** (V2.0 UI boundary: built-in themes only)                                      | **`TU-1`** (live sync & auth IPC), **`TU-3`** (cross-platform folder picker)                                                                       | `#10` + `jsdom`/Testing Library         | Blocked on M5 + `POD-01`, `POD-02`, `TU-1`, `TU-3`                                                                                 |

---

## 2. Detailed Milestone Breakdown

### Milestone 1 — Core Storage, Migrations & Work Domain

- **Primary Specs:** [V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md), [V2_PRODUCT_SPEC.md](./docs/specs/V2_PRODUCT_SPEC.md) (§1–§5), [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) (§1–§2), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-01`, `ADR-02`).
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
- **Historical Reference:** [V2_DATA_MIGRATION_STRATEGY.md](./docs/legacy/V2_DATA_MIGRATION_STRATEGY.md) (archived), `POD-10` / `ADR-10` (superseded), and Acceptance `#14` (descoped). Milestone numbering (`M1`–`M3`, `M5`–`M6`) is preserved for cross-document traceability.

### Milestone 5 — Target 37-Tool MCP Server, Privileged Channel & Packaging

- **Primary Specs:** [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) (§6), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-09`, `ADR-12`).
- **Pre-entry Gates:** **`TU-1`**, **`POD-09`**, **`POD-11`** (`--legacy-aliases` vs. clean 37-tool default).
- **Deliverables:** 25 model tools + 12 UI-only tools behind verified human channel, updated plugin `AGENTS.md` / `SKILL.md`, self-contained `dist/` bundle (`ADR-12`), and `InMemoryTransport` acceptance test suite.

### Milestone 6 — React 19 UI & End-to-End Verification

- **Primary Specs:** [V2_PRODUCT_SPEC.md](./docs/specs/V2_PRODUCT_SPEC.md) (§6), [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-11`).
- **Pre-entry Gates:** **`POD-01`** (4-tab shell), **`POD-02`** (column deletion reassignment UX), **`TU-1`** (live sync/IPC), **`TU-3`** (cross-platform folder picker).
- **Deliverables:** React 19 UI (`Overview | Work | Project Memory | Chat`), contextual Timeline, `ui_pick_workspace` cross-platform fallback, and `jsdom` + Testing Library suite.

---

## 3. Technical Probes & Post-M3 Maintenance

| Probe / Gate                  | Scope                                                                                                           | Current Status                                                                                                                                                                                                                                                                             |
| :---------------------------- | :-------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`TU-2`**                    | Multi-Window SQLite Contention, `SIGKILL` recovery & Lease/Fencing                                              | **M1 Gate Met (`81b2499`)** — Phases A (IDE R1–R3), B/B5, C (`C1`–`C3` + `C4` probe → kill → retry), Phase D (`D1`–`D4`, `D6`–`D8B` + IPC `T1`–`T7`) verified. **`D5` genuine OS PID reuse is UNVERIFIED (only synthetic `D5-2S` evidence; `G0-C` open; deferred to M3 by PO `2026-12-14`).**                 |
| **`TU-1`**                    | Antigravity Host Reality (`["app"]` isolation, caller identity, session ID, iframe CSP loopback, notifications) | **Open (Not Run)** — Gates M3 privileged auth, M5, M6.                                                                                                                                                                                                                                     |
| **`TU-3`**                    | Cross-Platform Workspace Picker (`osascript` / PowerShell / `zenity` / headless fallback)                       | **Open (Not Run)** — Gates M6.                                                                                                                                                                                                                                                             |
| **`TU-4`**                    | `ContextSnapshot` Retention & Cold-Archival Policy (`ADR-07`, `POD-12`)                                         | **Open (Not Run)** — Post-M3 operational pruning (does not block M1–M3).                                                                                                                                                                                                                   |
| **`ADR-05`**                  | Lexical `FTS5` vs. Semantic Search 6-Metric Benchmark                                                           | **Baseline recorded; gate sign-off pending ADR-05 threshold ratification** — 210-entry 7-theme corpus (`recall@5 = 1.0`, `recall@10 = 1.0`, `dup = 1.0`, `contradiction = 1.0`, `FP = 0.0`, `P50 = 0.63 ms`, `P95 = 1.28 ms`, `paraphraseRecall = 0.50` logged as V2.1 semantic baseline). |
| off / V2.1 vector evaluation. |
ms`, `paraphraseRecall = 0.50` logged as V2.1 semantic baseline). |
| off / V2.1 vector evaluation. |
 / V2.1 vector evaluation. |
