# Kanban Gravity V2 — Final Specification Review & Readiness Report

> **Review Scope:** Cross-document consistency, security, domain integrity, migration safety, and implementation readiness across all V2 specification documents (`V2_LEGACY_AUDIT.md`, `V2_PRODUCT_SPEC.md`, `V2_MEMORY_SPEC.md`, `V2_DOMAIN_MODEL.md`, `V2_TARGET_ARCHITECTURE.md`, `V2_REUSE_STRATEGY.md`, `V2_DATA_MIGRATION_STRATEGY.md`, `V2_ARCHITECTURE_DECISIONS.md`, `V2_OPEN_QUESTIONS.md`, `V2_PRODUCT_OWNER_DECISIONS.md`).  
> **Strict Rule:** Documentation-only review. Zero code, schema, MCP, or commit changes were made.

---

## A. Executive Summary

- **Overall Documentation Readiness:** **Ready for Formal Product Owner Review** (`POD-01`–`POD-12`). All 11 specification documents now share a single domain model, consistent lifecycle state machines, an exact audited 37-tool MCP contract (`25` model + `12` UI-only), explicit security boundaries without fabricated guarantees, and a zero-loss V1 → V2 migration plan.
- **Major Improvements Achieved During Consolidation & Final Review:**
  1. Eliminated the dual-state conflict (`Task.status` vs. `Task.columnId` + `WorkflowColumn.role`) and added explicit safe rules for deleting columns with active or archived tasks and changing column roles.
  2. Simplified the `Idea` lifecycle strictly to 4 states (`captured | exploring | promoted | archived`), clarifying multi-batch promotion and restoration.
  3. Removed an unsafe HTML-embedded `uiSessionToken` assumption in favor of unconditional service-level invariants plus empirical Antigravity host capability verification (`TU-1`) / isolated local IPC fallback (`POD-09`).
  4. Audited and reconciled the MCP surface from contradictory early numbers ("18" vs 25 vs 26) to an exact **37-tool contract** (`25` model + `12` UI-only), with full V1 → V2 mapping and explicit non-MCP internal operations.
  5. Hardened migration safety: migrated V1 Git references default to `verified_by_git = 0` until re-checked against the workspace, and validation relies on **source-record reconciliation** (`id_crosswalk` + `migration_anomalies`), not mere row counts.
- **Remaining Key Risks:**
  1. **Host Security & Isolation (`TU-1`):** Until tested against the live Antigravity host runtime, we cannot claim that `_meta.ui.visibility: ["app"]` blocks LLM callers on `stdio` MCP.
  2. **Multi-Window SQLite Contention (`TU-2`):** Antigravity's process spawning model (1 global server vs 1 per window) is unverified and affects cross-process lease/lock retry tuning.
  3. **Pending PO Approvals (`POD-01`–`POD-12`):** Implementation of Memory governance, UI navigation, and V1 Note/Run migration depends on Product Owner sign-off.

---

## B. Changes Made During Final Review

| Document                                                         | Clarifications & Contradictions Resolved                                                                                                                                                                                                                                                                                                                            |
| :--------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [V2_PRODUCT_SPEC.md](./V2_PRODUCT_SPEC.md)                       | Added column deletion & reassignment rules (active vs. archived tasks) and `role`-change confirmation (`§3.2`); simplified `Idea` lifecycle to 4 states `captured \| exploring \| promoted \| archived` allowing repeated promotions and restore (`§4.2–4.3`); added Timeline cursor pagination and operational cleanup vs. historical retention strategy (`§5.4`). |
| [V2_DOMAIN_MODEL.md](./V2_DOMAIN_MODEL.md)                       | Aligned `Idea.status` (`§1`, `§3.4`), updated `WorkflowColumn` deletion invariant (`§3.2`), and explicitly codified `MemoryEntry (1) ↔ (N) Task` M:N relationships via `EntityLink` (`§3.5`).                                                                                                                                                                       |
| [V2_MEMORY_SPEC.md](./V2_MEMORY_SPEC.md)                         | Explicitly specified M:N `MemoryEntry ↔ Task` linkage surviving task archival (`§1.3`) and added a complete **8-Scenario Agent Behavior Matrix** (new, duplicate, contradictory, outdated, incorrect, proposed correction, rejected correction, forward revision restoration) (`§3`).                                                                               |
| [V2_TARGET_ARCHITECTURE.md](./V2_TARGET_ARCHITECTURE.md)         | Replaced unsafe HTML-injected token proposal with honest `StdioServerTransport` vs `TU-1` host capability matrix and local IPC fallback (`§5.2`); audited and reconciled exact **37-tool MCP contract** (`25` model + `12` UI-only, folding `task_archive` into `task_update({ archived })`), adding V1→V2 mapping and internal non-MCP operations (`§6`).          |
| [V2_REUSE_STRATEGY.md](./V2_REUSE_STRATEGY.md)                   | Aligned tool counts (`37` total) and removed HTML token references in favor of `TU-1` verification.                                                                                                                                                                                                                                                                 |
| [V2_DATA_MIGRATION_STRATEGY.md](./V2_DATA_MIGRATION_STRATEGY.md) | Updated `Idea` status mapping (`inbox→captured`, `planned→exploring`, `converted→promoted`), keeping `verified_by_git = 0` on migrated Git links and source-record reconciliation.                                                                                                                                                                                  |
| [V2_ARCHITECTURE_DECISIONS.md](./V2_ARCHITECTURE_DECISIONS.md)   | Updated `ADR-08` (removed HTML token claim), `ADR-09` (`37` tools), fixed `ADR-11` table formatting, and linked Section 3 to `POD-01`–`POD-12`.                                                                                                                                                                                                                     |
| [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md) | **New deliverable:** Formal 12-item Product Owner decision register (`POD-01`–`POD-12`) grouped across all 7 required domains with `Status: Proposed`.                                                                                                                                                                                                              |

---

## C. Remaining Product Owner Decisions (Requiring Explicit Approval)

All 12 items reside in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md):

- **Implementation-Blocking Decisions (Must decide before Milestone 1–3):**
  - `POD-03`: Keep customizable `WorkflowColumn`s mapped to normalized roles (`backlog | active | review | done`) vs. fixed 4-stage pipeline _(blocks Milestone 1 schema & Task transitions)_.
  - `POD-04`: Unify V1 `Note` cards into `MemoryEntry` (`reference` theme) vs. separate non-context scratchpad _(blocks Milestone 2 & Milestone 4 migration mapping)_.
  - `POD-06`: Tiered Memory approval policy (`Observed`/`Verified` autonomous on operational/additive w/ evidence vs. strict human approval on every write) _(blocks Milestone 2 `MemoryService` & `AuthorizationService`)_.
  - `POD-09`: Security fallback path if `TU-1` reveals `stdio` cannot isolate `app` vs `model` tools (separate authenticated local UI IPC channel vs. host router reliance) _(blocks Milestone 5 MCP/UI security boundary)_.
  - `POD-10`: Orphaned V1 `AgentRun` migration (`execution_runs.task_id` nullable + `legacy_task_id` vs. Tombstone tasks) _(blocks Milestone 1 `execution_runs` FK DDL & Milestone 4 importer)_.
  - `POD-11`: Clean 37-tool V2 MCP contract vs. `--legacy-aliases` compatibility flag _(blocks Milestone 5 MCP registration & agent rules)_.
- **Non-Blocking / Milestone 5–6 Decisions (Can be finalized prior to UI/Polish):**
  - `POD-01`: 4-tab navigation (`Overview | Work | Project Memory | Chat`).
  - `POD-02`: Safe column deletion & reassignment UX.
  - `POD-05`: Multi-promotion of `Idea`s & `Memory ↔ Task` link semantics.
  - `POD-07`: Deferring runtime custom-theme UI editor to V2.1 while keeping DB registry extensible.
  - `POD-08`: Default tiered supervision mode.
  - `POD-12`: 90-day cold-archival threshold for operational snapshots/stdout blobs.

---

## D. Technical Investigations Required (`TU-1`–`TU-4`)

| ID         | Investigation                            | Technically Confirmed Today                                                                                                                                   | Requires Host Prototype / Investigation                                                                                                                                                   | Unverifiable Assumption (Do Not Rely On)                                                                         |
| :--------- | :--------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| **`TU-1`** | **Antigravity Host Security & Identity** | `StdioServerTransport` has no built-in caller identity; `_meta.ui.visibility` is declarative only in V1; `ui://` resources are readable via `resources/read`. | Verify whether Antigravity strips `["app"]` tools from LLM context and rejects LLM calls to them at the host router; verify if host exposes session/conversation ID or MCP `elicitation`. | Never assume HTML-injected tokens or client-supplied `_meta` fields secure privileged actions on shared `stdio`. |
| **`TU-2`** | **Multi-Process SQLite Access**          | `node:sqlite` supports `WAL` + `busy_timeout = 5000`; V1 uses in-process `enqueue()` only.                                                                    | Check whether Antigravity launches one `kanban-server` globally or one per window/workspace sharing `PLUGIN_DATA`.                                                                        | Never assume a single OS process holds `kanban_v2.db`.                                                           |
| **`TU-3`** | **Cross-Platform Folder Picker**         | V1 `kanban_pick_workspace` uses macOS `osascript` and throws on Linux/Windows.                                                                                | Check if Antigravity exposes a host directory-picker RPC, or standardize OS fallbacks (`zenity`/`kdialog`, PowerShell) + validated path input.                                            | Never assume `darwin`-only `osascript` works cross-platform.                                                     |
| **`TU-4`** | **Live UI Push Synchronization**         | V1 UI refreshes only on window `focus`, `visibilitychange`, and `ontoolresult`.                                                                               | Test whether Antigravity forwards `notifications/resources/updated` or custom tool notifications to the UI iframe vs. lightweight `projectRevision` polling.                              | Never assume background server push works in the host WebView without verifying.                                 |

---

## E. Implementation Readiness Classification

| Domain / Subsystem                                                             | Readiness Classification               | Notes & Dependencies                                                                                                                                                                                           |
| :----------------------------------------------------------------------------- | :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core Storage Engine (`SqliteTransactionManager`, FTS5, Migrations)**         | **Ready after Product Owner approval** | Needs `POD-03` (column rules) and `POD-10` (nullable `execution_runs.task_id` for V1 orphans) + `TU-2` check for cross-process lock retry.                                                                     |
| **Board, Tasks & Ideas Domain**                                                | **Ready after Product Owner approval** | Fully specified; needs `POD-02`, `POD-03`, `POD-05` sign-off.                                                                                                                                                  |
| **Dynamic Project Memory (`MemoryService`, 7 Themes, 4-Layer Dedup/Conflict)** | **Ready after Product Owner approval** | Architecture & schemas ready; needs `POD-04`, `POD-06`, `POD-07` sign-off.                                                                                                                                     |
| **Timeline & Retention**                                                       | **Ready after Product Owner approval** | Needs `POD-12` retention threshold confirmation.                                                                                                                                                               |
| **Session Continuity & Context Transparency (`ContextSnapshot`)**              | **Ready for implementation**           | Core mechanics (`bootId`/lease recovery, 12-field checkpoints, staleness checks, `ContextSnapshot`) are purely internal/engineering-validated (`TU-1` only affects optional `externalConversationId` capture). |
| **Git Integration (`GitService`) & Shell Runner (`actionRunner.ts`)**          | **Ready for implementation**           | Proven V1 security/logic ready to reuse/adapt (shell execution gating ties into `TU-1`/`POD-09`).                                                                                                              |
| **Authorization & Privileged UI Channel (`ui_*`)**                             | **Requires technical investigation**   | Blocked on **`TU-1`** prototype + **`POD-09`** decision before finalizing `stdio` vs. local IPC channel.                                                                                                       |
| **MCP Contract (37 Tools) & V1 Aliases**                                       | **Ready after Product Owner approval** | Contract fully specified; needs `POD-11` (`--legacy-aliases` vs clean break) + `TU-1`.                                                                                                                         |
| **V1 → V2 Data Migration Importer**                                            | **Ready after Product Owner approval** | Needs `POD-04` (Notes→Memory) and `POD-10` (Orphan Runs) sign-off.                                                                                                                                             |
| **React 19 V2 UI (`Overview \| Work \| Project Memory \| Chat`)**              | **Requires technical investigation**   | Needs `POD-01` sign-off plus `TU-1`/`TU-3`/`TU-4` host verification for live sync & privileged channel.                                                                                                        |

---

## F. Consistency Audit & Traceability Matrix

All 13 audit checks from §7 passed across the 11 specification files:

| Requirement / Concept                                                                                                   | Authoritative Specification Location                                      | Verified Consistent Across                                                                                                      |
| :---------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------ |
| **1. Project & Board (Authoritative `WorkflowColumn`, No `Task.status`)**                                               | `V2_PRODUCT_SPEC.md` §2–§3, `V2_DOMAIN_MODEL.md` §1, §3.1–3.3             | `V2_TARGET_ARCHITECTURE.md`, `V2_REUSE_STRATEGY.md`, `V2_ARCHITECTURE_DECISIONS.md` (`ADR-01`), `V2_DATA_MIGRATION_STRATEGY.md` |
| **2. Ideas (4-State Lifecycle, Multi-Promotion, Preserved Identity)**                                                   | `V2_PRODUCT_SPEC.md` §4, `V2_DOMAIN_MODEL.md` §3.4                        | `V2_TARGET_ARCHITECTURE.md` (`idea_*`), `V2_DATA_MIGRATION_STRATEGY.md`, `V2_PRODUCT_OWNER_DECISIONS.md` (`POD-05`)             |
| **3. Dynamic Memory (7 Themes, Reliability `Observed/Verified/Approved`, 4-Layer Dedup/Conflict, `Memory ↔ Task` M:N)** | `V2_MEMORY_SPEC.md` §1–§7, `V2_DOMAIN_MODEL.md` §3.5–3.8                  | `V2_TARGET_ARCHITECTURE.md` (`memory_*`), `V2_PRODUCT_OWNER_DECISIONS.md` (`POD-04`, `POD-06`, `POD-07`)                        |
| **4. Timeline (Significant Events, Uncapped + Cold-Archival)**                                                          | `V2_PRODUCT_SPEC.md` §5, `V2_DOMAIN_MODEL.md` §3.9                        | `V2_TARGET_ARCHITECTURE.md` (`§2.1`, `timeline_*`), `V2_PRODUCT_OWNER_DECISIONS.md` (`POD-12`)                                  |
| **5. Session Continuity (`AgentSession`, `ExecutionRun`, `SessionCheckpoint`)**                                         | `V2_TARGET_ARCHITECTURE.md` §3, `V2_DOMAIN_MODEL.md` §3.10–3.12           | `V2_PRODUCT_SPEC.md` §3.5, `V2_ARCHITECTURE_DECISIONS.md` (`ADR-06`)                                                            |
| **6. Context Transparency (`Available / Provided / Retrieved / Agent-Reported`)**                                       | `V2_TARGET_ARCHITECTURE.md` §4, `V2_DOMAIN_MODEL.md` §3.13                | `V2_ARCHITECTURE_DECISIONS.md` (`ADR-07`), Acceptance Criterion #12                                                             |
| **7. Human Supervision & Server-Side Auth (`TU-1` Honest Security)**                                                    | `V2_TARGET_ARCHITECTURE.md` §5, `V2_ARCHITECTURE_DECISIONS.md` (`ADR-08`) | `V2_PRODUCT_OWNER_DECISIONS.md` (`POD-08`, `POD-09`), `V2_REUSE_STRATEGY.md`                                                    |
| **8. MCP Contract (Exact 37 Tools = 25 Model + 12 UI-Only + V1 Mapping)**                                               | `V2_TARGET_ARCHITECTURE.md` §6                                            | `V2_REUSE_STRATEGY.md`, `V2_ARCHITECTURE_DECISIONS.md` (`ADR-09`), `V2_PRODUCT_OWNER_DECISIONS.md` (`POD-11`)                   |
| **9. V1 → V2 Migration (14 Categories, Unverified Git Guard, Reconciliation)**                                          | `V2_DATA_MIGRATION_STRATEGY.md` §1–§4                                     | `V2_LEGACY_AUDIT.md`, `V2_PRODUCT_OWNER_DECISIONS.md` (`POD-10`)                                                                |

---

## G. Recommended Implementation Sequence & Final Verdict

1. **Pre-Milestone Gate (0.5–1 day):** Product Owner reviews `V2_PRODUCT_OWNER_DECISIONS.md` (`POD-01`–`POD-12`), and engineering runs a small read-only host probe for `TU-1`–`TU-4`.
2. **Milestone 1 — Core Domain, SQLite Storage & Migrations:** Zod schemas, `0001_initial.sql`, `SqliteTransactionManager`, FTS5 tables, `ProjectService`, `TaskService`, `IdeaService`, `TimelineService`, and `EntityLink` DAO.
3. **Milestone 2 — Dynamic Memory Engine:** `MemoryThemeRegistry` (7 built-in schemas + upcasters), `MemoryService`, 4-layer duplicate/contradiction detector, immutable `MemoryRevision`s, and 3-tier FTS5 retrieval.
4. **Milestone 3 — Session Continuity, Context Transparency & Security:** `SessionService` (12-field checkpoints, `bootId`/lease crash recovery), `ContextAssembler` (`ContextSnapshot` + `ContextRetrievalEvent`), `AuthorizationService`, adapted `GitService`, and reused `actionRunner.ts`.
5. **Milestone 4 — V1 → V2 Migration Importer & Reconciliation:** Dry-run analyzer, checksummed backup, `id_crosswalk` + `migration_anomalies` importer, Git re-verification pass, and fixture test suite.
6. **Milestone 5 — 37-Tool MCP Server, Agent Rules/Skills & CI:** MCP tool registration, `plugin/rules/AGENTS.md` & `SKILL.md`, 14 acceptance tests via `InMemoryTransport`, and GitHub Actions CI.
7. **Milestone 6 — React 19 UI & DOM Test Suite:** 4-tab workspace (`Overview | Work | Project Memory | Chat`), contextual Timeline, Memory diff/conflict UI, portable plugin bundler, and `jsdom` + Testing Library tests.

### Final Recommendation

**Yes — the Kanban Gravity V2 documentation is now coherent, internally consistent, honest about host/security uncertainties, and ready for formal Product Owner review.** Implementation should remain paused until `POD-01`–`POD-12` (at minimum blocking items `POD-03`, `POD-04`, `POD-06`, `POD-09`, `POD-10`, `POD-11`) and `TU-1` are resolved.
