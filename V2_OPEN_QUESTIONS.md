# Kanban Gravity V2 — Open Questions & Design Alternatives

> **Purpose:** Capture product-owner decisions, technical uncertainties, and competing architectural alternatives that must be resolved before V2 implementation begins. _(Consolidated with full ADRs in [V2_ARCHITECTURE_DECISIONS.md](./V2_ARCHITECTURE_DECISIONS.md) and the formal PO register in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md).)_

---

> **Classification Guide:** This document separates **Product-Owner Decisions** (formally tracked in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md) as `POD-*`), **Technical Investigations** (requiring empirical verification, `TU-1`–`TU-4`), **Architecture Decisions** (`ADR-*` in [V2_ARCHITECTURE_DECISIONS.md](./V2_ARCHITECTURE_DECISIONS.md)), and **Implementation Tasks** (scheduled into Milestones 1–6).

## 1. Product-Owner Decisions Required (Cross-Referenced to `POD-*`)

### OQ-1 (`→ POD-04`): V1 `Note` Cards -> Unreviewed Memory vs. Separate Notes Library

- **Context:** In V1, `cards(type="note")` serves as both a general scratchpad and a knowledge injection mechanism (`pinned: true` surfaces in `project_get_context`), bypassing `Decision` human approval.
- **Options:**
  - **Option A (Recommended):** Unify Notes and Decisions into **Dynamic Project Memory** (`MemoryEntry`), mapping V1 Notes to theme `reference` (`human_verified = false` until reviewed) and deprecating standalone `Note` cards.
  - **Option B:** Keep lightweight unreviewed `Note` scratchpads outside `MemoryEntry`, but **forbid** them from injecting into `project_get_context` unless promoted to `MemoryEntry`.
- **Decision Needed:** Should V2 eliminate `Note` as a separate tab/card type in favor of `Memory` (`reference` / `troubleshooting` themes), or retain a non-authoritative scratchpad?

### OQ-2 (`→ POD-06`): Human Approval Granularity in Dynamic Memory

- **Context:** V1 required human approval for _all_ `Decision`s (`proposed -> approved`) and _none_ for `Note`s. In V2, agents actively enrich and correct structured memory.
- **Options:**
  - **Option A (Recommended):** Theme-based approval policy:
    - _Governed themes_ (`architecture`, `domain_rule`, `convention`, `constraint`, `requirement`): creation, correction, and deprecation enter `proposed` / `pending_review` and require human approval before becoming authoritative.
    - _Operational themes_ (`reference`, `troubleshooting`) and _non-contradictory enrichments_ (e.g., adding `evidencePaths` or examples): auto-active with `reviewStatus: unverified` badge, surfaced in a digest for optional human confirmation.
  - **Option B:** Strict HITL on _every_ memory write (all creates/enrichments/corrections stay `proposed` until human approval). Risk: creates review fatigue and slows down autonomous sessions.
- **Decision Needed:** Approve the tiered theme-based governance policy or mandate strict approval across all themes.

### OQ-3 (`→ POD-11`): MCP Backward Compatibility vs. Clean Break

- **Context:** Existing Antigravity prompts, user habits, or external scripts may call V1 tool names (`kanban_create_card`, `kanban_get_board`, `knowledge_propose_decision`, `agent_start_run`).
- **Options:**
  - **Option A (Clean V2 Break, Recommended):** Ship clean V2 tool names (`project_*`, `task_*`, `idea_*`, `memory_*`, `timeline_*`, `session_*`) with updated `plugin/rules/AGENTS.md` and `SKILL.md` so models aren't confused by 42 legacy aliases.
  - **Option B (Compatibility Shim):** Expose V2 tools plus a temporary deprecated V1 alias layer mapping old names to V2 services for 1 minor release. Risk: doubles tool-context token overhead for models.
- **Decision Needed:** Confirm clean break on MCP tool names vs. temporary compatibility shim.

### OQ-4 (`→ POD-03`): Task Workflow Presets vs. Fixed Board Columns

- **Context:** V1 supports `simple` (4 cols), `advanced` (7 cols), and fully custom columns mapped via `Column.role` (`backlog | active | review | done`).
- **Decision Needed:** Keep V1's customizable `WorkflowColumn` + `Column.role` system in V2 (recommended), or simplify to fixed canonical task stages?

### OQ-5 (`→ POD-05`, `POD-13`): Scope of `Idea` Promotion & `Memory` Lineage

- **Context:** V1 supports `Idea -> Task(s)` (`card_convert`), while `docs/PRD.md` also mentions converting Notes -> Ideas/Tasks.
- **Decision Needed:** Should V2 allow promoting `MemoryEntry` (e.g., `requirement` / `troubleshooting`) into a `Task` or `Idea`, and should `Idea` support sub-tasks / milestones directly?

---

## 2. Authoritative Technical Investigations (`TU-1`–`TU-4`)

### TU-1: Antigravity Host Capabilities, Security Isolation, Session Identity & UI Sync

- **What we verified in V1:** The UI uses `@modelcontextprotocol/ext-apps` (`sendMessage`, `updateModelContext`, `callServerTool`) plus custom Antigravity requests (`ui/message` with `target: "new"`, `com.google.antigravity/toggle-aux-pane`). `AgentRun.agentSessionId` is **never populated** in V1, and `StdioServerTransport` carries zero built-in per-caller identity.
- **Unknowns to verify empirically against the Antigravity host runtime:**
  1. Does Antigravity strip `_meta.ui.visibility: ["app"]` tools from the LLM catalog and block LLM calls to them at the host MCP router?
  2. Can the server distinguish human UI callers from model callers, or does Antigravity provide trusted caller metadata / interactive `elicitation`?
  3. Does Antigravity expose a trustworthy host conversation/session ID via `_meta` or `getHostContext()`?
  4. Does Antigravity WebView iframe CSP allow local loopback HTTP/IPC (`127.0.0.1`) for an isolated trusted human channel if `stdio` cannot isolate callers?
  5. Does Antigravity forward `notifications/resources/updated` to push live UI updates vs. requiring `projectRevision` polling/focus refresh?
  6. Is `ui/message(target: "new")` guaranteed to return `conversationId` across side-pane and global modes?

### TU-2: SQLite Multi-Process Concurrency & Process-Interruption Recovery

- **Context:** V1 serializes writes via an in-process `enqueue()` promise queue, assuming a single MCP server process per `dataDir`.
- **Runtime assumptions requiring empirical verification:**
  1. Does Antigravity spawn one MCP server per workspace window or one shared server globally across windows pointing to `${PLUGIN_DATA}`?
  2. How do multiple concurrent Node `DatabaseSync` (`WAL`, `busy_timeout = 5000`, `BEGIN IMMEDIATE`) processes behave under simultaneous writes to the same project?
  3. How cleanly does `bootId` + heartbeat lease recovery detect interrupted `ExecutionRun`s after `SIGKILL` / host crash without colliding with a live second window?
- **Smallest Practical Experiment:** Spawn two concurrent Node `DatabaseSync` child processes against a shared temp `kanban_v2.db` running parallel `BEGIN IMMEDIATE` transactions + abrupt `SIGKILL` mid-run, and inspect Antigravity's plugin process spawning behavior across two open IDE windows.

### TU-3: Cross-Platform Workspace Folder Selection

- **Context:** V1 `kanban_pick_workspace` runs macOS `osascript` and errors on Linux/Windows.
- **Investigation:** Check if Antigravity's host exposes a native folder-picker RPC; otherwise standardize OS fallbacks (`zenity`/`kdialog` on Linux, PowerShell `FolderBrowserDialog` on Windows) plus server-validated typed path input.

### TU-4: Lexical (`FTS5`) vs. Semantic Memory Search Benchmark Gate

- **Context:** V1 used substring matching (`searchBoardKnowledge`) and had unused FTS5 (`fts_entries`).
- **Uncertainty:** Confirm via benchmark/retrieval evaluation whether SQLite FTS5 (`bm25` + prefix/trigram + canonical keys + structural facets) meets V2 memory retrieval and duplicate-detection accuracy without introducing native embedding extensions (`sqlite-vec` / ONNX). _(Note: Operational `ContextSnapshot` retention sizing is tracked as `POD-12` + engineering benchmark, not `TU-4`.)_

---

## 3. Competing Design Alternatives

### Alt-1: Memory Schema Storage — Dynamic JSON Registry vs. Typed SQL Tables per Theme

- **Alternative A (Recommended — Schema-Validated JSON Payload + Indexed Facets):** Single `memory_entries` table with `theme_id`, `schema_version`, `canonical_key`, `payload_json` validated by Zod schemas in a `ThemeRegistry`, plus extracted FTS5 fields (`title`, `body`, `tags`, `paths`). Allows adding/versioning themes without SQL DDL migrations.
- **Alternative B (Dedicated SQL Table per Theme):** Separate tables (`memory_architecture`, `memory_rules`, etc.). Stronger SQL constraints, but rigid when adding custom project themes.

### Alt-2: UI State Synchronization — Scoped Query Hooks vs. Server Push Events

- **Alternative A (Incremental Event Stream / Cursor Polling + Invalidation):** Server maintains a monotonic `project_revision` counter; UI hooks (`useProjectOverview`, `useBoardTasks`, `useMemoryEntries`, `useTimeline`) fetch scoped slices and revalidate cheaply when `project_revision` advances.
- **Alternative B (Full-Store Push):** Rejected due to V1's scaling and coupling issues.

### Alt-3: Orphaned `AgentRun` Migration in `V2_DATA_MIGRATION_STRATEGY.md`

- **Alternative A (Nullable `task_id` + `legacy_task_id`):** Allow `execution_runs.task_id` to be `NULL` only for migrated V1 orphan runs where the card was hard-deleted, preserving run history cleanly.
- **Alternative B (Synthesize Tombstone Task):** Create an archived placeholder task per orphaned `task_id` so `execution_runs.task_id` remains `NOT NULL`.
- **Recommendation:** Alternative A keeps the Tasks table clean of synthetic rows while preserving 100% of historical runs; confirm with product owner.
