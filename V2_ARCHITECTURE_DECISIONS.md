# Kanban Gravity V2 — Architecture Decisions & Open Questions

> **Purpose:** Consolidated Architecture Decision Records (ADRs) and unresolved Product-Owner / Technical decisions. Every major architectural choice classifies whether it is a **Product Vision Invariant**, a **Product Owner Approved Decision**, a **Recommended Unapproved Decision**, a **Technical Assumption Awaiting Investigation**, or a **Target Implementation Requirement**. Currently **`POD-03` (`Option A`, `2026-12-12`)** and **`POD-10` (`Option A`, `2026-12-12`)** hold Product Owner approval; zero ADRs are `Implemented`.

---

## 1. Architecture Decision Records (Summary Matrix)

| ID         | Decision Topic                      | Classification                                                      | Recommended / Decided Option                                                                                 | Reversible? | PO / Technical Gate                                                            |
| :--------- | :---------------------------------- | :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------- | :---------- | :----------------------------------------------------------------------------- |
| **ADR-01** | Authoritative Task Business Stage   | **Product Vision Invariant + PO Approved (`POD-03`, `2026-12-12`)** | `Task.columnId` → `WorkflowColumn.role` (customizable columns, 4 strict roles, min `1 backlog/active/done`)  | Medium      | `POD-03` Approved (`2026-12-12`); deletion pending **`POD-02`**; unimplemented |
| **ADR-02** | Persistence Architecture            | **Recommended + Tech Assumption (`TU-2`)**                          | Modular monolith + normalized SQLite DAOs (`BEGIN IMMEDIATE`, pending `TU-2`)                                | Hard        | **Tech gate `TU-2`** (`POD-03` & `POD-10` approved)                            |
| **ADR-03** | Dynamic Memory Storage              | **Recommended (Unapproved)**                                        | Schema-validated `payloadJson` + `MemoryThemeSchema` registry + `MemoryRevision`                             | Medium      | **Pending PO (`POD-06` / `POD-07`)**                                           |
| **ADR-04** | Memory Governance & V1 Notes        | **Recommended (Unapproved)**                                        | Unify Notes into Memory (`reference` theme) + tiered `(status, reliability)` approval (`POD-04`/`POD-06`)    | Medium      | **Pending PO (`POD-04` / `POD-06`)**                                           |
| **ADR-05** | Search Architecture                 | **Technical Assumption (`TU-4`)**                                   | SQLite FTS5 (`bm25`) + canonical keys + structural facets (no vector DB, gated by `TU-4`)                    | Easy        | **Tech gate `TU-4` benchmark** (Post-Milestone-1/M2)                           |
| **ADR-06** | Session Continuity & Crash Recovery | **Product Vision Invariant + Tech (`TU-2`)**                        | Explicit `AgentSession` + `ExecutionRun` + `SessionCheckpoint` + `bootId`/lease recovery                     | Medium      | Vision baseline (§6); multi-process lease check `TU-2`                         |
| **ADR-07** | Context Transparency                | **Product Vision Invariant**                                        | Explicit `ContextSnapshot` + `ContextRetrievalEvent` (`available/provided/retrieved/reported`)               | Easy        | Vision baseline (§7); retention pending `POD-12`                               |
| **ADR-08** | Server-Side Authorization           | **Target Requirement + Tech Assumption (`TU-1`)**                   | Target invariant guards + verified host isolation or authenticated local UI IPC (`TU-1`, no HTML tokens)     | Medium      | **Blocking: Tech `TU-1` + PO `POD-09`**                                        |
| **ADR-09** | MCP Contract Evolution              | **Recommended (Unapproved Target Contract)**                        | Target 37-tool V2 contract (`25` model + `12` UI-only planned; not yet implemented), optional alias flag     | Medium      | **Pending PO (`POD-11`)** + `TU-1` for `ui_*` boundary                         |
| **ADR-10** | Orphaned V1 Runs Migration          | **PO Approved (`POD-10`, `2026-12-12`) — Unimplemented**            | Nullable `execution_runs.task_id` + `legacy_task_id` mutual exclusion + non-executable historical provenance | Easy        | **`POD-10` Approved (`2026-12-12`)**; implementation & `TU-2` pending          |
| **ADR-11** | UI State Sync & Navigation          | **Recommended (Unapproved)**                                        | 4 top-level tabs (`Overview \| Work \| Project Memory \| Chat`) + scoped cursor/revision queries             | Medium      | **Pending PO (`POD-01`)** + `TU-1` / `TU-3`                                    |
| **ADR-12** | Plugin Distribution                 | **Target Implementation Requirement**                               | Self-contained bundle in `dist/` (remove `node_modules` symlink from `install-plugin.mjs`)                   | Easy        | Engineering delivery requirement (no PO blocker)                               |

---

## 2. Detailed Decision Records

### ADR-01: Single Authoritative Task Business Stage

- **Recommended Option:** Store only `Task.columnId` (FK → `workflow_columns`) and derive `stageRole` from `WorkflowColumn.role` (`backlog | active | review | done`). Eliminate V1's dual stored `card.taskStatus` field.
- **Rationale:** V1 stored both `column_id` and `task_status`, requiring inference helpers (`inferTaskStatusFromColumn`) and risking drift whenever columns were renamed or customized.
- **Alternatives:** Keep a separate stored `taskStatus` enum synchronized via triggers/services.
- **Trade-offs:** Custom columns must declare one of the 4 normalized `WorkflowColumn.role` values (`backlog | active | review | done`), which slightly constrains arbitrary column semantics in exchange for zero state drift.
- **Reversibility:** Medium (requires adding a column if ever decoupled). **PO Approval:** **`POD-03` Option A approved `2026-12-12`** (all 8 rules locked; column deletion UX still pending **`POD-02`**; implementation and tests pending).

### ADR-02: Modular Monolith with Normalized Incremental SQLite DAOs

- **Recommended Option:** Rebuild persistence as a modular monolith in TypeScript (`Node >= 22.13.0`, `node:sqlite`) using transactional repositories/DAOs and forward SQL migrations (`schema_migrations`), completely replacing V1's `StoreRepository` whole-board read/rewrite pattern.
- **Rationale:** V1's `deleteBoardFromDb()` + full re-insertion on every edit cannot scale to uncapped `MemoryRevision`, `TimelineEvent`, `SessionCheckpoint`, and `Message` tables.
- **Alternatives:** (a) Keep document-store `StoreRepository` with bigger caps; (b) Adopt Prisma/Drizzle ORM or microservices.
- **Trade-offs:** Writing explicit typed SQL DAOs takes more initial code than `StoreRepository`, but keeps zero native/ORM runtime overhead and guarantees full control over `BEGIN IMMEDIATE` and FTS5 transactions.
- **Reversibility:** Hard (core persistence foundation). **PO Approval:** Recommended architecture baseline.

### ADR-03: Dynamic Memory Schema Storage (`ThemeRegistry` + `payloadJson`)

- **Recommended Option:** Store `memory_entries` in a single normalized table with `(theme_id, schema_version, canonical_key, payload_json)` validated at runtime by Zod schemas in `MemoryThemeSchema`, paired with extracted FTS5 columns and `memory_revisions`.
- **Alternatives:** One SQL table per memory theme (`memory_architecture`, `memory_rules`, etc.).
- **Trade-offs:** JSON payload with Zod validation allows adding/evolving themes without DDL migrations, at the cost of indexing specific cross-theme JSON fields via extracted columns (`canonical_key`, `affected_paths` in FTS5) rather than SQL columns per attribute.
- **Reversibility:** Medium. **PO Approval:** Required if PO expects fixed SQL schemas per theme.

### ADR-04: Memory Governance Policy & Absorption of V1 `Note` Cards

- **Recommended Option:**
  1. Absorb V1 `Note` cards into `MemoryEntry` under the `reference` (or `troubleshooting`) theme—eliminating V1's governance backdoor where `pinned` Notes bypassed Decision review.
  2. Use a tiered reliability/approval policy:
     - **Governed themes** (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`): require human approval (`approved`) for new rules, corrections, and deprecations; non-contradictory additive enrichments with evidence can mark `verified` or queue for review per project policy.
     - **Operational themes** (`reference`, `troubleshooting`): agents can mark `verified` autonomously when backed by concrete provenance (`evidencePaths`, `commitSha`, or `runId`).
- **Alternatives:**
  - _Alt A:_ Keep standalone `Note` scratchpads completely excluded from agent context unless promoted to Memory.
  - _Alt B:_ Require strict human approval for _every_ memory write across all themes (high friction/fatigue).
- **Reversibility:** Medium. **PO Approval Required:** **Yes** (high product impact).

### ADR-05: Lexical FTS5 + Structural Matching Before Any Vector Store

- **Recommended Option:** Use SQLite FTS5 (`bm25`), `canonicalKey` matching, `affectedPaths` overlap, and tag/theme facets as the sole retrieval & duplicate-detection engine in V2.0.
- **Rationale:** Zero native C++ dependencies (`node:sqlite` built-in), sub-millisecond local queries, exact identifier/path matching (`KBG-12`, `src/server/mcp.ts`), and deterministic tests.
- **Alternatives:** Embed `sqlite-vec` or local ONNX embeddings.
- **Trade-offs:** Paraphrased semantic similarity without shared keywords relies on canonical keys + agent comparison during the 10-step maintenance cycle rather than cosine similarity.
- **Reversibility:** Easy (an embedding index can be added later behind `MemorySearchService` if measurable benchmarks justify it).

### ADR-06: Session Continuity & Boot/Lease Crash Recovery

- **Recommended Option:** Introduce `AgentSession`, `ExecutionRun`, and `SessionCheckpoint` with a server `bootId` and activity heartbeat lease (`RUN_LEASE_MS`). On startup, any `running` run from a previous `bootId` or expired lease transitions automatically to `interrupted` (even when its task exists and is active).
- **Rationale:** Fixes V1's verified crash-recovery bug where `running` runs on active tasks stayed locked forever.
- **Alternatives:** Require manual user cancellation of stale runs after 30 minutes (V1 behavior).
- **Reversibility:** Medium.

### ADR-07: Context Snapshot & Provenance Auditing

- **Recommended Option:** Persist a `ContextSnapshot` whenever `project_get_context` or `session_start` assembles context, and track tool retrievals via `ContextRetrievalEvent`, strictly distinguishing `available`, `provided`, `retrieved`, and `agent_reported_referenced`.
- **Alternatives:** Only log token counts in stdout logs.
- **Trade-offs:** Adds ~1 row per session/context assembly; bounded retention/archival policy recommended after N days or via project setting.
- **Reversibility:** Easy.

### ADR-08: Server-Side Authorization & Host Capability Verification

- **Classification:** Target Implementation Requirement (`AuthorizationService` invariants — **implementation & tests pending**) + Technical Assumption (`TU-1` host isolation / IPC).
- **Recommended Option:** Target unconditional service-layer `AuthorizationService` invariants (blocking model-tool endpoints from approving memory, approving runs, moving to `done`, or running shell commands) **without** relying on UI metadata or HTML-embedded temporary tokens (since `ui://` MCP resources are readable via `resources/read`). For privileged `ui_*` operations, gate on verified Antigravity host isolation + confirmation (`TU-1`) or, if `stdio` cannot isolate callers, design an authenticated localhost IPC endpoint whose secret delivery never passes through `resources/read` (and block sensitive operations if `TU-1` proves neither is trustworthy).
- **Alternatives:** Rely exclusively on Antigravity client-side `_meta.ui.visibility` filtering (V1 approach—**not** proof of server-side authorization) or HTML-embedded tokens (unsafe against `resources/read`).
- **Trade-offs:** Slightly more IPC complexity if `TU-1` fails host isolation, but prevents fabricated security guarantees.
- **Reversibility:** Medium. **PO / Tech Gate Required:** Verify Antigravity host behavior (`TU-1`) + approve `POD-09`.

### ADR-09: Target V2 MCP Contract (37 Planned Tools) vs. V1 Compatibility Shim

- **Classification:** Recommended Target Contract (Unapproved — pending `POD-11`; neither implemented nor empirically validated).
- **Recommended Option:** Design toward the clean 37-tool target V2 MCP contract (25 model tools across 6 namespaces + 12 UI-only operations conditional on `TU-1` / `POD-09`) without V1 aliases enabled by default; optionally support a `--legacy-aliases` CLI flag only if external scripts require transition time.
- **Rationale:** Eliminates V1's 42-tool bloat and prevents models from calling deprecated `kanban_create_card` / `knowledge_propose_decision` alongside V2 tools. Note: marking a tool `["app"]` in the target catalog expresses intended visibility, **not** a technically verified host security boundary until `TU-1` passes.
- **Alternatives:** Enable both V1 and V2 tools simultaneously by default (doubles tool schema token cost and causes model confusion).
- **Reversibility:** Medium. **PO Approval Required:** **Yes.**

### ADR-10: Migrating Orphaned V1 `AgentRun`s _(PO Approved `POD-10`, Option A, `2026-12-12`)_

- **Classification:** **Product Owner Approved (`POD-10`, Option A, `2026-12-12`)** — Implementation & technical validation pending (`TU-2`).
- **Approved Option:** Make `execution_runs.task_id` `NULL` and preserve exact V1 task identity in `legacy_task_id` for V1 runs whose task card was hard-deleted via `kanban_delete_card`, under strict mutual exclusion (`(task_id IS NOT NULL AND legacy_task_id IS NULL) OR (task_id IS NULL AND legacy_task_id IS NOT NULL)`), keeping orphaned runs strictly **non-executable** (non-terminal V1 states map to non-executable `interrupted` while retaining original V1 state) and emitting mandatory `migration_anomalies` rows.
- **Alternatives:** Synthesize archived "Tombstone Task" rows in `tasks` for each orphaned `task_id` (rejected by `POD-10` Guarantee 5).
- **Trade-offs:** Strict mutual-exclusion nullable `task_id` avoids polluting `tasks` with artificial cards while preserving 100% of historical runs as read-only inspection records.
- **Reversibility:** Easy before cutover. **PO Approval:** **`POD-10` Option A approved `2026-12-12`** (5 guarantees locked; implementation and `TU-2` pending).

---

## 3. Unresolved Questions & Technical Investigations Required Before Implementation

### Product-Owner Decisions (`POD-01`–`POD-13`)

Tracked in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md) (**`POD-03` & `POD-10` Option A `Approved` `2026-12-12`**; remaining 11 items `POD-01`, `POD-02`, `POD-04`–`POD-09`, `POD-11`–`POD-13` remain `Proposed` / pending PO approval):

- **Product & UX (`POD-01`–`POD-03`):** 4-tab navigation (`POD-01`, `Proposed`), safe column deletion/reassignment rules (`POD-02`, `Proposed`), and customizable columns mapped to 4 normalized roles (**`POD-03`, `Approved` Option A `2026-12-12`**, unimplemented).
- **Domain & Memory (`POD-04`–`POD-07`, `POD-13`):** Unifying V1 `Note`s into `MemoryEntry` (`reference`), repeated `Idea` promotion (no internal Idea subtasks) & `Memory ↔ Task` `EntityLink`s (`POD-05`), tiered memory approval & contradiction policy (`POD-06`), V2.0 custom-theme extension boundaries (`POD-07`), and `MemoryEntry → Idea` promotion & tri-entity lineage preservation (`POD-13`).
- **Supervision, Security, Migration & Retention (`POD-08`–`POD-12`):** Default supervision mode (`POD-08`, `Proposed`), privileged human channel isolation pending `TU-1` (`POD-09`, `Proposed`), orphaned V1 `AgentRun` migration (**`POD-10`, `Approved` Option A `2026-12-12`**, unimplemented), clean 37-tool MCP break vs. `--legacy-aliases` (`POD-11`, `Proposed`), and 5-tier operational cleanup vs. historical retention (`POD-12`, `Proposed`).

### Authoritative Technical Investigations (`TU-1`–`TU-4`)

Canonical definitions live in [V2_OPEN_QUESTIONS.md](./V2_OPEN_QUESTIONS.md#2-technical-uncertainties-investigate):

1. **TU-1 (Antigravity Host Capabilities, Security Isolation & UI Sync):** Verify empirically against the installed Antigravity host whether caller/human-vs-agent attribution exists, whether `_meta.ui.visibility: ["app"]` truly isolates app-only tools from the LLM, whether UI IPC over localhost loopback is allowed by WebView iframe CSP, whether reliable session/conversation identity is passed in `_meta`/`getHostContext()`, and whether live push (`notifications/resources/updated`) or revision polling is needed.
2. **TU-2 (SQLite Multi-Process Concurrency & Process-Interruption Recovery):** Verify whether Antigravity spawns one `kanban-server` process per window or shares one globally, and benchmark `WAL` + `BEGIN IMMEDIATE` + `SQLITE_BUSY` retry, lease-based stale run recovery after `SIGKILL`, and concurrent writes to the same project.
3. **TU-3 (Cross-Platform Workspace Folder Selection):** Replace macOS-only `osascript` in `kanban_pick_workspace` with Antigravity host picker (if available) or OS fallbacks (`zenity`/`kdialog` on Linux, PowerShell on Windows) + validated manual path input.
4. **TU-4 (Lexical `FTS5` vs. Semantic Memory Search Benchmark Gate):** Benchmark V2 `FTS5` (`bm25` + canonical keys + theme facets) on representative corpus (200+ memory entries including synonyms/contradictions) to decide whether lexical retrieval alone satisfies precision/recall or whether optional local semantic re-ranking is needed post-MVP.
