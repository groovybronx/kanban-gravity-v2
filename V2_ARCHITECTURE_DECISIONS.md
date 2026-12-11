# Kanban Gravity V2 — Architecture Decisions & Open Questions

> **Purpose:** Consolidated Architecture Decision Records (ADRs) and unresolved Product-Owner / Technical decisions. Every major architectural choice lists options, trade-offs, reversibility, and whether Product-Owner approval is required before implementation.

---

## 1. Architecture Decision Records (Summary Matrix)

| ID         | Decision Topic                      | Recommended Option                                                                             | Reversible? | PO Approval Required?      |
| :--------- | :---------------------------------- | :--------------------------------------------------------------------------------------------- | :---------- | :------------------------- |
| **ADR-01** | Authoritative Task Business Stage   | `Task.columnId` → `WorkflowColumn.role` only (drop stored `taskStatus`)                        | Medium      | Confirmed by Vision (§3.2) |
| **ADR-02** | Persistence Architecture            | Modular monolith + normalized SQLite DAOs (`BEGIN IMMEDIATE`)                                  | Hard        | **Yes (Tech/Arch)**        |
| **ADR-03** | Dynamic Memory Storage              | Schema-validated `payloadJson` + `MemoryThemeSchema` registry + `MemoryRevision`               | Medium      | **Yes (OQ-1 / OQ-2)**      |
| **ADR-04** | Memory Governance & V1 Notes        | Unify Notes into Memory (`reference` theme) + tiered approval policy                           | Medium      | **Yes (PO)**               |
| **ADR-05** | Search Architecture                 | SQLite FTS5 (`bm25`) + canonical keys + structural facets (no vector DB)                       | Easy        | No (Measurable gate)       |
| **ADR-06** | Session Continuity & Crash Recovery | Explicit `AgentSession` + `ExecutionRun` + `SessionCheckpoint` + boot/lease recovery           | Medium      | Confirmed by Vision (§6)   |
| **ADR-07** | Context Transparency                | Explicit `ContextSnapshot` + `ContextRetrievalEvent` (`available/provided/retrieved/reported`) | Easy        | Confirmed by Vision (§7)   |
| **ADR-08** | Server-Side Authorization           | Layered `AuthorizationService` (separate UI capability token / policy guard)                   | Medium      | **Yes (Host check TU-1)**  |
| **ADR-09** | MCP Contract Evolution              | Clean V2 contract (26 model tools + 12 UI-only tools = 38 total), optional V1 shim flag        | Medium      | **Yes (PO)**               |
| **ADR-10** | Orphaned V1 Runs Migration          | Nullable `execution_runs.task_id` + preserved `legacy_task_id`                                 | Easy        | **Yes (PO)**               |
| **ADR-11** | UI State Sync & Navigation          | 4 top-level tabs (`Overview                                                                    | Work        | Project Memory             | Chat`) + scoped cursor/revision queries | Medium | Confirmed by Vision (§3.5) |
| **ADR-12** | Plugin Distribution                 | Self-contained bundle in `dist/` (remove `node_modules` symlink from `install-plugin.mjs`)     | Easy        | No                         |

---

## 2. Detailed Decision Records

### ADR-01: Single Authoritative Task Business Stage

- **Recommended Option:** Store only `Task.columnId` (FK → `workflow_columns`) and derive `stageRole` from `WorkflowColumn.role` (`backlog | active | review | done`). Eliminate V1's dual stored `card.taskStatus` field.
- **Rationale:** V1 stored both `column_id` and `task_status`, requiring inference helpers (`inferTaskStatusFromColumn`) and risking drift whenever columns were renamed or customized.
- **Alternatives:** Keep a separate stored `taskStatus` enum synchronized via triggers/services.
- **Trade-offs:** Custom columns must declare one of the 4 normalized `WorkflowColumn.role` values (`backlog | active | review | done`), which slightly constrains arbitrary column semantics in exchange for zero state drift.
- **Reversibility:** Medium (requires adding a column if ever decoupled). **PO Approval:** Aligned with non-negotiable §3.2; confirm custom `preparing` vs `in_progress` distinction is not needed as a stored field.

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

- **Recommended Option:** Implement an explicit `AuthorizationService` evaluating `(actorContext, toolRiskTier, projectSupervisionSettings)` on the server, rather than relying solely on MCP `_meta.ui.visibility: ["app"]`. For UI-only privileged tools (`ui_*`), require an ephemeral UI-session capability token issued when `ui://kanban-gravity/app.html` is served (or verified host-origin metadata once Antigravity host behavior is confirmed).
- **Alternatives:** Rely exclusively on Antigravity client-side `_meta.ui.visibility` filtering (V1 approach—unverified server-side).
- **Trade-offs:** Slightly more handshake plumbing between UI HTML resource and MCP server, but closes the critical security gap if any MCP client ignores `_meta.ui.visibility`.
- **Reversibility:** Medium. **PO / Tech Investigation Required:** Verify Antigravity host behavior (see Open Question TU-1).

### ADR-09: Clean V2 MCP Contract vs. V1 Compatibility Shim

- **Recommended Option:** Ship the clean 38-tool V2 MCP contract (26 model tools across 6 namespaces + 12 UI-only tools) without V1 aliases enabled by default; optionally support a `--legacy-aliases` CLI flag only if external scripts require transition time.
- **Rationale:** Eliminates V1's 42-tool bloat and prevents models from calling deprecated `kanban_create_card` / `knowledge_propose_decision` alongside V2 tools.
- **Alternatives:** Enable both V1 and V2 tools simultaneously by default (doubles tool schema token cost and causes model confusion).
- **Reversibility:** Medium. **PO Approval Required:** **Yes.**

### ADR-10: Migrating Orphaned V1 `AgentRun`s

- **Recommended Option:** Make `execution_runs.task_id` nullable when `legacy_task_id` is populated for V1 runs whose task card was hard-deleted via `kanban_delete_card`.
- **Alternatives:** Synthesize archived "Tombstone Task" rows in `tasks` for each orphaned `task_id`.
- **Trade-offs:** Nullable `task_id` (enforced via SQLite `CHECK (task_id IS NOT NULL OR legacy_task_id IS NOT NULL)`) avoids polluting the V2 `tasks` table with fake tasks while preserving 100% of historical runs.
- **Reversibility:** Easy before cutover. **PO Approval Required:** **Yes.**

---

## 3. Unresolved Questions & Technical Investigations Required Before Implementation

### Product-Owner Decisions (`PO`)

1. **PO-1 (V1 Notes Disposition — ADR-04):** Confirm absorbing V1 `Note` cards into `MemoryEntry` (`reference` theme) vs. maintaining a separate un-injected scratchpad.
2. **PO-2 (Memory Approval Granularity — ADR-04):** Confirm tiered theme approval (governed themes require human approval; operational themes can become `verified` with evidence) vs. requiring human approval for every memory write.
3. **PO-3 (MCP Clean Break — ADR-09):** Confirm clean V2 tool names without default V1 aliases.
4. **PO-4 (Custom Workflow Columns):** Confirm keeping customizable `WorkflowColumn` + `Column.role` (with `Simple` 4-stage default `To Do | In Progress | Review | Done`) vs. fixed 4 stages.
5. **PO-5 (Memory → Task Promotion):** Confirm that creating a Task from a `MemoryEntry` links them (`EntityLink`) without modifying or deleting the MemoryEntry (already mandated in §5).
6. **PO-6 (Orphaned V1 `AgentRun`s — ADR-10):** Confirm nullable `task_id` + `legacy_task_id` vs. Tombstone tasks.

### Technical Uncertainties (`INVESTIGATE`)

1. **TU-1 (Antigravity Host Reality):** Verify empirically against the installed Antigravity host:
   - Does the host strictly hide/block `_meta.ui.visibility: ["app"]` tools from the LLM?
   - Does the host pass any session/conversation ID in MCP request `_meta` or `getHostContext()`?
   - Does the host support MCP resource/tool notifications (`notifications/resources/updated`) to push live updates to the UI iframe, or must V2 use lightweight `project_revision` polling/focus refresh?
   - Does `ui/message` (`target: "new"`) always return `conversationId`?
2. **TU-2 (Multi-Window SQLite Contention):** Verify whether Antigravity spawns one `kanban-server` process globally per plugin or one per workspace window; if multi-process is possible, implement cross-process `SQLITE_BUSY` jittered retry and process-aware session lease checks.
3. **TU-3 (Cross-Platform Workspace Picker):** Replace macOS-only `osascript` in `kanban_pick_workspace` with Antigravity host picker (if available) or OS fallbacks (`zenity`/`kdialog` on Linux, PowerShell on Windows) + validated path input.
4. **TU-4 (ContextSnapshot Retention Policy):** Define retention window/pruning policy for `ContextSnapshot` and `ContextRetrievalEvent` (e.g., retain last N days or N snapshots per project, or archive to cold export) so audit tables stay fast over years of use.
