# Kanban Gravity V2 — Architecture Decisions & Open Questions

> **Purpose:** Consolidated Architecture Decision Records (ADRs) and unresolved Product-Owner / Technical decisions. Every major architectural choice classifies whether it is a **Product Vision Invariant**, a **Product Owner Approved Decision**, a **Recommended Unapproved Decision**, a **Technical Assumption Awaiting Investigation**, or a **Target Implementation Requirement**. Currently **`POD-03` (`Option A`, `2026-12-12`)** holds active Product Owner approval (**`POD-10` / `ADR-10`** was approved `2026-12-12` and superseded/descoped `2026-12-14` by the Greenfield V2 DB decision); zero ADRs are `Implemented`.

---

## 1. Architecture Decision Records (Summary Matrix)

| ID         | Decision Topic                      | Classification                                                           | Recommended / Decided Option                                                                                                                                                         | Reversible? | PO / Technical Gate                                                                                         |
| :--------- | :---------------------------------- | :----------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------- | :---------------------------------------------------------------------------------------------------------- |
| **ADR-01** | Authoritative Task Business Stage   | **Product Vision Invariant + PO Approved (`POD-03`, `2026-12-12`)**      | `Task.columnId` → `WorkflowColumn.role` (customizable columns, 4 strict roles, min `1 backlog/active/done`)                                                                          | Medium      | `POD-03` Approved (`2026-12-12`); deletion pending **`POD-02`**; unimplemented                              |
| **ADR-02** | Persistence Architecture            | **Recommended + Tech Validated for M1 (`TU-2`)**                         | Modular monolith + normalized SQLite DAOs (`WAL`, `5000 ms` `busy_timeout` ceiling clamped per retry to remaining `retryDeadlineMs`, `BEGIN IMMEDIATE`, bounded `SQLITE_BUSY` retry) | Hard        | **`TU-2` M1 gate met (`81b2499`)**; `POD-03` approved (`POD-10` superseded by Greenfield V2 DB)             |
| **ADR-03** | Dynamic Memory Storage              | **Recommended (Unapproved)**                                             | Schema-validated `payloadJson` + `MemoryThemeSchema` registry + `MemoryRevision`                                                                                                     | Medium      | **Pending PO (`POD-06` / `POD-07`)**                                                                        |
| **ADR-04** | Memory Governance & V1 Notes        | **Recommended (Unapproved)**                                             | Unify Notes into Memory (`reference` theme) + tiered `(status, reliability)` approval (`POD-04`/`POD-06`)                                                                            | Medium      | **Pending PO (`POD-04` / `POD-06`)**                                                                        |
| **ADR-05** | Search Architecture                 | **Technical Assumption (Benchmark Gate)**                                | SQLite FTS5 (`bm25`) + canonical keys + structural facets (no vector DB unless empirical benchmark justifies)                                                                        | Easy        | **ADR-05 methodology defined; numerical thresholds & run pending**                                          |
| **ADR-06** | Session Continuity & Crash Recovery | **Product Vision Invariant + Tech (`TU-2` Phase D)**                     | Explicit `AgentSession` + `ExecutionRun` + `SessionCheckpoint` + independent liveness + lease/fencing recovery                                                                       | Medium      | Vision baseline (§6); `D1`–`D4`, `D6`–`D8B` passed (`81b2499`); **`D5` `NOT_TESTED`, deferred to M3 by PO** |
| **ADR-07** | Context Transparency                | **Product Vision Invariant + Tech (`TU-4`)**                             | Explicit `ContextSnapshot` + `ContextRetrievalEvent` (`available/provided/retrieved/reported`)                                                                                       | Easy        | Vision baseline (§7); retention & archival pending **`TU-4` + `POD-12`**                                    |
| **ADR-08** | Server-Side Authorization           | **Target Requirement + Tech Assumption (`TU-1`)**                        | Target invariant guards + verified host isolation or authenticated local UI IPC (`TU-1`, no HTML tokens)                                                                             | Medium      | **Blocking: Tech `TU-1` + PO `POD-09`**                                                                     |
| **ADR-09** | MCP Contract Evolution              | **Approved Target Contract (`POD-11` Strict Clean Break, `2026-12-15`)** | Clean 37-tool V2 contract (`25` model + `12` UI-only planned; not yet implemented), **no `--legacy-aliases` / V1 fallback code**                                                     | Medium      | **`POD-11` ✅** (`TU-1` & `POD-09` pending for `ui_*` boundary)                                             |
| **ADR-10** | Orphaned V1 Runs Migration          | **Superseded / Descoped (`2026-12-14` — Greenfield V2 DB)**              | ~~Nullable `execution_runs.task_id` + `legacy_task_id` mutual exclusion~~ _(Not required: V2 starts on a clean greenfield SQLite DB; M4 descoped)_                                   | N/A         | **`POD-10` Superseded (`2026-12-14`)** — previously approved `2026-12-12`; M4 descoped                      |
| **ADR-11** | UI State Sync & Navigation          | **Recommended (Unapproved)**                                             | 4 top-level tabs (`Overview \| Work \| Project Memory \| Chat`) + scoped cursor/revision queries                                                                                     | Medium      | **Pending PO (`POD-01`)** + `TU-1` / `TU-3`                                                                 |
| **ADR-12** | Plugin Distribution                 | **Target Implementation Requirement**                                    | Self-contained bundle in `dist/` (remove `node_modules` symlink from `install-plugin.mjs`)                                                                                           | Easy        | Engineering delivery requirement (no PO blocker)                                                            |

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

- **Classification:** Technical Assumption — `ADR-05` Benchmark Gate Pending (not a conflicting `TU-*` ID).
- **Recommended Option:** Use SQLite FTS5 (`bm25`), `canonicalKey` matching, `affectedPaths` overlap, and tag/theme facets as the sole retrieval & duplicate-detection engine in V2.0, preserving the policy of **not introducing vector dependencies without empirical justification**.
- **Rationale:** Zero native C++ dependencies (`node:sqlite` built-in), sub-millisecond local queries, exact identifier/path matching (`KBG-12`, `src/server/mcp.ts`), and deterministic tests.
- **Alternatives:** Embed `sqlite-vec` or local ONNX embeddings.
- **Trade-offs:** Paraphrased semantic similarity without shared keywords relies on canonical keys + agent comparison during the 10-step maintenance cycle rather than cosine similarity.
- **Benchmark Readiness (`ADR-05` Methodology vs. Pending Thresholds):**
  - _Defined Benchmark Methodology & 6 Metrics:_ Offline reproducible corpus (`200+` realistic `MemoryEntry` items balanced across all 7 initial themes with known duplicates, synonymous paraphrases, and semantic contradictions) measuring: (1) top-k recall (`k = 5, 10`), (2) duplicate detection rate, (3) semantic contradiction candidate surfacing rate, (4) false positives & false negatives, (5) P50/P95 search latency, and (6) behavior with synonyms and paraphrases.
  - _Numerical Success Thresholds (Remaining To Be Established):_ No numerical pass/fail cutoffs (e.g., exact minimum recall percentage or maximum false-negative ceiling) have been defined or approved yet.
  - _Pending Architectural Decision:_ Until numerical acceptance thresholds are explicitly established, justified, and measured against the corpus, **this benchmark cannot produce a definitive pass/fail architectural conclusion** on retaining `FTS5` alone versus introducing optional semantic re-ranking behind `MemorySearchService` (`V2.1`).
- **Reversibility:** Easy (an embedding index can be added later behind `MemorySearchService` only if justified against established numerical thresholds).

### ADR-06: Session Continuity & Boot/Lease Crash Recovery

- **Recommended Option:** Introduce `AgentSession`, `ExecutionRun`, and `SessionCheckpoint` with a server `bootId`, activity heartbeat lease (`RUN_LEASE_MS`), and mandatory independent process liveness/identity verification. Dead-owner recovery transitions a `running` run from another `bootId` to `interrupted` (even when its task exists and is active) **only** after both lease expiry and verified confirmation that the owning process is no longer alive—never interrupting a confirmed live sibling based on lease expiry alone (gated by **`TU-2`**).
- **Rationale:** Fixes V1's verified crash-recovery bug where `running` runs on active tasks stayed locked forever, while preventing false interruption of a live sibling process under multi-window concurrency (`TU-2`).
- **Alternatives:** Require manual user cancellation of stale runs after 30 minutes (V1 behavior), or interrupt purely on lease expiry (unsafe when a live sibling's heartbeat is delayed).
- **Reversibility:** Medium. **Tech Gate Status:** Phase D real (`D1`–`D4`, `D6`–`D8B`) verified on `81b2499` ([PHASE_D_REAL_REPORT.md](../../experiments/tu-2/PHASE_D_REAL_REPORT.md)); **`D5` (OS PID reuse with differing OS process-start identity) remains explicitly `NOT_TESTED` (not validated) and was deferred to M3 by Product Owner decision (`2026-12-14`)**.

### ADR-07: Context Snapshot & Provenance Auditing

- **Recommended Option:** Persist a `ContextSnapshot` whenever `project_get_context` or `session_start` assembles context, and track tool retrievals via `ContextRetrievalEvent`, strictly distinguishing `available`, `provided`, `retrieved`, and `agent_reported_referenced`.
- **Alternatives:** Only log token counts in stdout logs.
- **Trade-offs:** Adds ~1 row per session/context assembly; bounded retention/archival policy evaluated via **`TU-4`** (`ContextSnapshot Retention Policy`) + **`POD-12`**.
- **Reversibility:** Easy.

### ADR-08: Server-Side Authorization & Host Capability Verification

- **Classification:** Target Implementation Requirement (`AuthorizationService` invariants — **implementation & tests pending**) + Technical Assumption (`TU-1` host isolation / IPC).
- **Recommended Option:** Target unconditional service-layer `AuthorizationService` invariants (blocking model-tool endpoints from approving memory, approving runs, moving to `done`, or running shell commands) **without** relying on UI metadata or HTML-embedded temporary tokens (since `ui://` MCP resources are readable via `resources/read`). For privileged `ui_*` operations, gate on verified Antigravity host isolation + confirmation (`TU-1`) or, if `stdio` cannot isolate callers, design an authenticated localhost IPC endpoint whose secret delivery never passes through `resources/read` (and block sensitive operations if `TU-1` proves neither is trustworthy).
- **Alternatives:** Rely exclusively on Antigravity client-side `_meta.ui.visibility` filtering (V1 approach—**not** proof of server-side authorization) or HTML-embedded tokens (unsafe against `resources/read`).
- **Trade-offs:** Slightly more IPC complexity if `TU-1` fails host isolation, but prevents fabricated security guarantees.
- **Reversibility:** Medium. **PO / Tech Gate Status:** **`TU-1` ✅ (`2026-12-15`) & `POD-09` Option A ✅ (`2026-12-15`)** — Antigravity host-router isolation of `["app"]` tools confirmed experimentally; separate localhost HTTP IPC server not required while `AuthorizationService` guards remain unconditional on all model tools.

### ADR-09: Target V2 MCP Contract (37 Planned Tools) vs. V1 Compatibility Shim

- **Classification:** **Approved Target Contract (`POD-11` Strict Clean Break, `2026-12-15`)** — neither implemented nor empirically validated yet (`ui_*` boundary still gated on `TU-1` / `POD-09`).
- **Approved Option:** Implement the clean 37-tool target V2 MCP contract (25 model tools across 6 namespaces + 12 UI-only operations conditional on `TU-1` / `POD-09`) with **no `--legacy-aliases` CLI flag** and **no V1 legacy fallback/compatibility code**.
- **Rationale:** Eliminates V1's 42-tool bloat and prevents models from calling deprecated `kanban_create_card` / `knowledge_propose_decision` alongside V2 tools. Note: marking a tool `["app"]` in the target catalog expresses intended visibility, **not** a technically verified host security boundary until `TU-1` passes.
- **Alternatives:** Enable both V1 and V2 tools simultaneously by default (doubles tool schema token cost and causes model confusion).
- **Reversibility:** Medium. **PO Approval Required:** **Yes.**

### ADR-10: Migrating Orphaned V1 `AgentRun`s _(Superseded / Descoped `2026-12-14` — Greenfield V2 DB)_

- **Classification:** **Superseded / Descoped (`2026-12-14`)** — Previously Product Owner Approved (`POD-10`, Option A, `2026-12-12`); rendered obsolete by the PO Greenfield V2 DB decision descoping Milestone 4 (`M4`). No `legacy_task_id` XOR schema is required in V2.
- **Approved Option:** Make `execution_runs.task_id` `NULL` and preserve exact V1 task identity in `legacy_task_id` for V1 runs whose task card was hard-deleted via `kanban_delete_card`, under strict mutual exclusion (`(task_id IS NOT NULL AND legacy_task_id IS NULL) OR (task_id IS NULL AND legacy_task_id IS NOT NULL)`), keeping orphaned runs strictly **non-executable** (non-terminal V1 states map to non-executable `interrupted` while retaining original V1 state) and emitting mandatory `migration_anomalies` rows.
- **Alternatives:** Synthesize archived "Tombstone Task" rows in `tasks` for each orphaned `task_id` (rejected by `POD-10` Guarantee 5).
- **Trade-offs:** Strict mutual-exclusion nullable `task_id` avoids polluting `tasks` with artificial cards while preserving 100% of historical runs as read-only inspection records.
- **Reversibility:** Easy before cutover. **PO Approval:** **`POD-10` Option A approved `2026-12-12`** (5 guarantees locked; `TU-2` M1 SQLite gate met on `81b2499`; `execution_runs` DDL implementation in M1 and migration validation in M4 pending).

---

## 3. Unresolved Questions & Technical Investigations Required Before Implementation

### Product-Owner Decisions (`POD-01`–`POD-13`)

Tracked in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md) (**`POD-03` Option A `Approved` `2026-12-12`**; **`POD-10` `Superseded / Descoped` `2026-12-14`**; remaining 11 items `POD-01`, `POD-02`, `POD-04`–`POD-09`, `POD-11`–`POD-13` remain `Proposed` / pending PO approval):

- **Product & UX (`POD-01`–`POD-03`):** 4-tab navigation (`POD-01`, `Proposed`), safe column deletion/reassignment rules (`POD-02`, `Proposed`), and customizable columns mapped to 4 normalized roles (**`POD-03`, `Approved` Option A `2026-12-12`**, unimplemented).
- **Domain & Memory (`POD-04`–`POD-07`, `POD-13`):** Unifying V1 `Note`s into `MemoryEntry` (`reference`), repeated `Idea` promotion (no internal Idea subtasks) & `Memory ↔ Task` `EntityLink`s (`POD-05`), tiered memory approval & contradiction policy (`POD-06`), V2.0 custom-theme extension boundaries (`POD-07`), and `MemoryEntry → Idea` promotion & tri-entity lineage preservation (`POD-13`).
- **Supervision, Security, Migration & Retention (`POD-08`–`POD-12`):** Default supervision mode (`POD-08`, `Proposed`), privileged human channel isolation pending `TU-1` (`POD-09`, `Proposed`), orphaned V1 `AgentRun` migration (**`POD-10`, `Superseded / Descoped` `2026-12-14`** — Greenfield V2 DB), clean 37-tool MCP break vs. `--legacy-aliases` (`POD-11`, `Proposed`), and 5-tier operational cleanup vs. historical retention (`POD-12`, `Proposed`).

### Authoritative Technical Investigations (`TU-1`–`TU-4`)

Canonical definitions live in [V2_OPEN_QUESTIONS.md](./V2_OPEN_QUESTIONS.md#2-authoritative-technical-investigations-tu-1tu-4):

1. **TU-1 (Antigravity Host Reality):** Verify empirically against the installed Antigravity host whether caller/human-vs-agent identity exists, whether `_meta.ui.visibility: ["app"]` truly isolates privileged UI tools from the LLM, how a trusted human authorization channel (or loopback IPC + WebView iframe CSP) can be authenticated, whether reliable session/conversation identity is passed in `_meta`/`getHostContext()`, and how live UI push/sync behaves.
2. **TU-2 (Multi-Window SQLite Contention):** Verify whether Antigravity spawns one `kanban-server` process per window or shares one globally, and validate SQLite write contention, `SQLITE_BUSY` retry strategy, `BEGIN IMMEDIATE` transaction safety, process-aware session lease & heartbeat recovery, crash/restart behavior (`SIGKILL`), and protection against one live process interrupting another process's active run.
3. **TU-3 (Cross-Platform Workspace Picker):** Verify native host folder-picker RPC availability or platform-specific alternatives for macOS (`osascript`), Windows (PowerShell `FolderBrowserDialog`), Linux (`zenity`/`kdialog`), and headless/SSH fallback to manual validated path input.
4. **TU-4 (`ContextSnapshot` Retention Policy):** Define and validate retention, pruning, or cold-archival rules for `ContextSnapshot` and `ContextRetrievalEvent` tables (bounded query/storage performance and intact forensic traceability over multi-year use, paired with `POD-12` and `ADR-07`).

_(Note: Lexical `FTS5` vs. semantic memory search methodology and its 6 benchmark metrics live under **`ADR-05`** and [V2_OPEN_QUESTIONS.md](./V2_OPEN_QUESTIONS.md#alt-4--adr-05-semantic-vs-lexical-memory-search--fts5-benchmark-readiness); numerical pass/fail thresholds remain pending.)_
