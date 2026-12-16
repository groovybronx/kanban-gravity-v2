# Kanban Gravity V2 — Architecture Decisions & Open Questions

> **Purpose:** Consolidated Architecture Decision Records (ADRs) and Product-Owner / Technical decision status. Updated `2026-12-15` upon completion of Milestone 6 (`M6-0`–`M6-4`): `POD-01`–`POD-09` and `POD-11`–`POD-13` are **Approved** (`POD-10` / `ADR-10` Superseded/Descoped `2026-12-14` by the Greenfield V2 DB decision); `ADR-01`–`ADR-09`, `ADR-11`, and `ADR-12` are **Implemented** across `M1`–`M3`, `M5`, and `M6`. Remaining open technical/governance items are tracked honestly below (`TU-2` `D5` genuine OS PID reuse, `TU-4` retention pruning, and `ADR-05` numerical threshold ratification).

---

## 1. Architecture Decision Records (Summary Matrix)

| ID         | Decision Topic                      | Classification                                                           | Recommended / Decided Option                                                                                                                                                         | Reversible? | PO / Technical Gate                                                                                         |
| :--------- | :---------------------------------- | :----------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------- | :---------------------------------------------------------------------------------------------------------- |
| **ADR-01** | Authoritative Task Business Stage   | **Implemented (`M1` + `M6`) — PO Approved (`POD-03`, `POD-02`)**         | `Task.columnId` → `WorkflowColumn.role` (customizable columns, 4 strict roles, min `1 backlog/active/done`, `POD-02` atomic deletion reassignment)                                   | Medium      | `POD-03` ✅ (`2026-12-12`), `POD-02` ✅ (`2026-12-15`); implemented & verified (`M1`, `M6-0`, `M6-2`)       |
| **ADR-02** | Persistence Architecture            | **Implemented (`M1`–`M6`) — Tech Validated (`TU-2` M1 gate)**            | Modular monolith + normalized SQLite DAOs (`kanban-v2.db`, `WAL`, `5000 ms` `busy_timeout` ceiling clamped per retry, `BEGIN IMMEDIATE`, bounded `SQLITE_BUSY` retry)                | Hard        | **`TU-2` M1 gate met (`81b2499`)**; migrations `0001`–`0005` implemented & verified                          |
| **ADR-03** | Dynamic Memory Storage              | **Implemented (`M2` + `M6`) — PO Approved (`POD-06`, `POD-07`)**         | Schema-validated `payloadJson` + `MemoryThemeSchema` registry (7 built-in themes; custom theme UI deferred to V2.1) + immutable `MemoryRevision`                                     | Medium      | **`POD-06`** ✅, **`POD-07`** ✅; implemented & verified (`M2`, `M6-3`)                                     |
| **ADR-04** | Memory Governance & V1 Notes        | **Implemented (`M2` + `M6`) — PO Approved (`POD-04`, `POD-06`)**         | Unify Notes into Memory (`reference` theme) + tiered `(status, reliability)` human-only approval (`ui_memory_review`)                                                                | Medium      | **`POD-04`** ✅, **`POD-06`** ✅; implemented & verified (`M2`, `M6-3`)                                     |
| **ADR-05** | Search Architecture                 | **Implemented (`M2`) — Benchmark Baseline Recorded**                     | SQLite FTS5 (`bm25` on `fts_memory` & `fts_timeline`) + canonical keys + structural facets (no vector DB in V2.0)                                                                    | Easy        | **7-theme baseline recorded (`M2`); numerical threshold ratification pending**                              |
| **ADR-06** | Session Continuity & Crash Recovery | **Implemented (`M3`) — Partial `TU-2` `D5` Open**                        | Explicit `AgentSession` + `ExecutionRun` + `SessionCheckpoint` + independent liveness + lease/fencing recovery                                                                       | Medium      | `D1`–`D4`, `D6`–`D8B` passed (`81b2499`); **genuine OS PID reuse (`D5` / `G0-C`) remains open**             |
| **ADR-07** | Context Transparency                | **Implemented (`M3`) — Retention Pruning (`TU-4`) Open**                 | Explicit `ContextSnapshot` + `ContextRetrievalEvent` (`available/provided/retrieved/reported`)                                                                                       | Easy        | **`POD-12`** ✅; operational pruning policy **`TU-4`** remains open (post-M3 maintenance)                   |
| **ADR-08** | Server-Side Authorization           | **Implemented (`M3` + `M5` + `M6`) — `TU-1` & `POD-09` Verified**        | Unconditional `AuthorizationService` guards on all model tools + Antigravity host-router `["app"]` isolation for 12 `ui_*` tools (no HTML tokens)                                    | Medium      | **`TU-1`** ✅ (`2026-12-15`) & **`POD-09` Option A** ✅ (`2026-12-15`); verified in `M5` & `M6-4`           |
| **ADR-09** | MCP Contract Evolution              | **Implemented (`M5` + `M6`) — `POD-11` Strict Clean Break**              | Clean 37-tool V2 contract (`25` model + `12` `["app"]`-only UI tools), **zero `--legacy-aliases` / V1 fallback code**                                                                | Medium      | **`POD-11`** ✅ (`2026-12-15`); verified by `InMemoryTransport` + stdio + `M6-4` audit                      |
| **ADR-10** | Orphaned V1 Runs Migration          | **Superseded / Descoped (`2026-12-14` — Greenfield V2 DB)**              | ~~Nullable `execution_runs.task_id` + `legacy_task_id` mutual exclusion~~ _(Not required: V2 starts on a clean greenfield SQLite DB; M4 descoped)_                                   | N/A         | **`POD-10` Superseded (`2026-12-14`)** — previously approved `2026-12-12`; M4 descoped                      |
| **ADR-11** | UI State Sync & Navigation          | **Implemented (`M6`) — PO Approved (`POD-01`, `POD-02`)**                | 4 top-level tabs (`Overview \| Work \| Project Memory \| Chat`) + `projectRevision` (`Alt-2`) scoped sync + `TU-3` `ui_pick_workspace` fallback                                      | Medium      | **`POD-01`** ✅, **`POD-02`** ✅, **`TU-1`** ✅, **`TU-3`** ✅ (`darwin` verified; `linux`/`win32` mocked)  |
| **ADR-12** | Plugin Distribution                 | **Implemented (`M5` + `M6` + Packaging) — Isolated `plugin/` Bundle**    | Isolated `plugin/` directory (`plugin/dist/kanban-mcp.mjs` pre-flight launcher + `plugin/dist/kanban-server.mjs` + `plugin/dist/ui/index.html` + release `.zip`), zero runtime `node_modules` | Easy        | Verified via `npm run build`, `agy plugin validate --strict`, packaging & zero-secret audits               |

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
- **Reversibility:** Easy before cutover. **Status:** Superseded (`2026-12-14`, Greenfield V2 DB).

### ADR-11: UI State Sync & 4-Tab Navigation (`Overview | Work | Project Memory | Chat`)

- **Classification:** **Implemented (`M6-0`–`M6-4`)** — PO Approved (`POD-01` Option A, `POD-02` Option A) & Tech Verified (`TU-1`, `TU-3`).
- **Implemented Option:** Consolidate the React 19 MCP App shell into 4 primary spaces (`Overview | Work | Project Memory | Chat`) with `⌘K` global search, `+ New` quick capture, `POD-02` atomic column deletion/reassignment, and `TU-3` cross-platform `ui_pick_workspace` with automatic manual path fallback. Synchronize UI state via lightweight `projectRevision` (`migration 0005`, `Alt-2`) polling and focus-triggered scoped invalidation rather than whole-board reloads.
- **Rationale:** Matches V2's domain separation (Board + Ideas under `Work`, governed knowledge under `Project Memory`, human-agent dispatch recovery under `Chat`, telemetry/attention/timeline under `Overview`) while fitting comfortably inside Antigravity's `420px` auxiliary side pane.
- **Alternatives:** V1's 6+ separate tabs or full-state SSE/WebSocket push daemon (unnecessary once `TU-1` confirmed `ext-apps` tool calls and `projectRevision` polling).
- **Trade-offs:** Polling on a 5 s interval + window focus trades sub-100 ms push latency for zero background WebSocket complexity and deterministic `InMemoryTransport` / `jsdom` testability.
- **Reversibility:** Medium. **Status:** Implemented & verified (`M6-0`–`M6-4`).

### ADR-12: Self-Contained Plugin Distribution (`plugin/` + `plugin/dist/`)

- **Classification:** **Implemented (`M5` + `M6` + Antigravity Packaging Hardening)** — Engineering delivery requirement.
- **Implemented Option:** Isolate the distributable Antigravity plugin inside `plugin/` (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `rules/AGENTS.md`, `skills/kanban-gravity-v2/`, `README.md`) cleanly separated from developer repository files (`src/`, `tests/`, `docs/`, root `AGENTS.md`). Bundle the MCP server CLI with `esbuild` into `plugin/dist/kanban-server.mjs`, guard startup with a cross-platform `plugin/dist/kanban-mcp.mjs` launcher that verifies Node `>= 22.13.0` before dynamically importing `node:sqlite`, and bundle the React 19 UI with Vite + `vite-plugin-singlefile` into `plugin/dist/ui/index.html` (served at `ui://kanban/app.html`), with zero external runtime `node_modules` or external CDN links. Ship `scripts/install-plugin.mjs` (`--copy` / `--link`) and `scripts/pack-plugin.mjs` for standalone `.zip` release archives validated with `agy plugin validate --strict`.
- **Rationale:** Eliminates V1's fragile `node_modules` symlink, avoids leaking contributor files (`AGENTS.md`, `src/`, `tests/`) into user plugin installs, guarantees clear cross-platform Node version diagnostics, and satisfies strict Antigravity Marketplace validation.
- **Alternatives:** Keep `plugin.json` at repository root (conflicts with developer `AGENTS.md` under `agy plugin validate --strict` and bloats `agy plugin install`) or wrap startup in a POSIX-only `bash` script (breaks native Windows).
- **Trade-offs:** Larger single-file build artifacts (`plugin/dist/kanban-server.mjs` ~1.5 MB, `plugin/dist/ui/index.html` ~614 KB) and a build step before installing from source, in exchange for trivial plugin installation, strict Antigravity validation, and zero runtime dependency drift.
- **Reversibility:** Easy. **Status:** Implemented & verified (`M5`, `M6-1`, `M6-4`, and `v2.0.0` packaging audit).

---

## 3. Governance & Technical Probe Status Summary

### Product-Owner Decisions (`POD-01`–`POD-13`)

Tracked in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md) (**`POD-01`–`POD-09`, `POD-11`–`POD-13` Approved**; **`POD-10` `Superseded / Descoped` `2026-12-14`**):

- **Product & UX (`POD-01`–`POD-03`):** 4-tab navigation (`POD-01` ✅), safe column deletion/reassignment rules (`POD-02` ✅), and customizable columns mapped to 4 normalized roles (`POD-03` ✅).
- **Domain & Memory (`POD-04`–`POD-07`, `POD-13`):** Unifying V1 `Note`s into `MemoryEntry` (`reference`, `POD-04` ✅), repeated `Idea` promotion & `Memory ↔ Task` `EntityLink`s (`POD-05` ✅), tiered memory approval & contradiction policy (`POD-06` ✅), V2.0 custom-theme extension boundaries (`POD-07` ✅), and `MemoryEntry → Idea` promotion & tri-entity lineage preservation (`POD-13` ✅).
- **Supervision, Security, Migration & Retention (`POD-08`–`POD-12`):** Default supervision mode (`POD-08` ✅), privileged human channel isolation via `["app"]` host router (`POD-09` Option A ✅), orphaned V1 `AgentRun` migration (**`POD-10`, `Superseded / Descoped` `2026-12-14`** — Greenfield V2 DB), clean 37-tool MCP break with zero `--legacy-aliases` (`POD-11` ✅), and 5-tier operational cleanup vs. historical retention (`POD-12` ✅).

### Authoritative Technical Investigations (`TU-1`–`TU-4`)

Canonical definitions live in [V2_OPEN_QUESTIONS.md](./V2_OPEN_QUESTIONS.md#2-authoritative-technical-investigations-tu-1tu-4):

1. **TU-1 (Antigravity Host Reality) — Verified (`2026-12-15`):** `["app"]` host-router isolation, loopback `fetch`, and `_meta["antigravity.google/conversation_id"]` empirically confirmed on `antigravity-client v1.0.0`.
2. **TU-2 (Multi-Window SQLite Contention) — M1 Gate Met (`81b2499`), `D5` Open:** Phases A, B/B5, C (`C1`–`C4`), and D (`D1`–`D4`, `D6`–`D8B` + IPC `T1`–`T7`) verified. **Genuine OS PID reuse (`D5` / `G0-C`) remains `NOT_TESTED` / open** (only synthetic `D5-2S` evidence exists).
3. **TU-3 (Cross-Platform Workspace Picker) — Verified (`2026-12-15`):** `darwin` `osascript` + locale-independent `(-128)` cancel + server directory validation + headless/SSH/CI/`ENOENT` fallback empirically verified; `linux` (`zenity`/`kdialog`) and `win32` (PowerShell) contracts verified via mocked tests.
4. **TU-4 (`ContextSnapshot` Retention Policy) — Open (Post-M3 Maintenance):** Operational pruning/archival policy for `ContextSnapshot` and `ContextRetrievalEvent` remains non-destructive (pruning disabled by default) until validated.

_(Note: Lexical `FTS5` vs. semantic memory search methodology and its 6 benchmark metrics live under **`ADR-05`** and [V2_OPEN_QUESTIONS.md](./V2_OPEN_QUESTIONS.md#alt-4--adr-05-semantic-vs-lexical-memory-search--fts5-benchmark-readiness); numerical pass/fail thresholds remain pending.)_
