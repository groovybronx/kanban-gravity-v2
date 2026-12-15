# Kanban Gravity V2 — Open Questions & Design Alternatives

> **Purpose:** Capture product-owner decisions, technical uncertainties, and competing architectural alternatives that must be resolved before V2 implementation begins. _(Consolidated with full ADRs in [V2_ARCHITECTURE_DECISIONS.md](./V2_ARCHITECTURE_DECISIONS.md) and the formal PO register in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md).)_

---

> **Classification Guide:** This document separates **Product-Owner Decisions** (formally tracked in [V2_PRODUCT_OWNER_DECISIONS.md](./V2_PRODUCT_OWNER_DECISIONS.md) as `POD-*`), **Technical Investigations** (requiring empirical verification, `TU-1`–`TU-4`), **Architecture Decisions** (`ADR-*` in [V2_ARCHITECTURE_DECISIONS.md](./V2_ARCHITECTURE_DECISIONS.md)), and **Implementation Tasks** (scheduled into Milestones 1–6).

## 1. Product-Owner Decisions Required (Cross-Referenced to `POD-*`)

### OQ-1 (`→ POD-04`): V1 `Note` Cards -> Unreviewed Memory vs. Separate Notes Library

- **Context:** In V1, `cards(type="note")` serves as both a general scratchpad and a knowledge injection mechanism (`pinned: true` surfaces in `project_get_context`), bypassing `Decision` human approval.
- **Options:**
  - **Option A (Recommended):** Unify Notes and Decisions into **Dynamic Project Memory** (`MemoryEntry`), mapping V1 Notes to theme `reference` (`reliability = "observed"`, `approvedBy = null` until reviewed) and deprecating standalone `Note` cards.
  - **Option B:** Keep lightweight unreviewed `Note` scratchpads outside `MemoryEntry`, but **forbid** them from injecting into `project_get_context` unless promoted to `MemoryEntry`.
- **Decision Needed:** Should V2 eliminate `Note` as a separate tab/card type in favor of `Memory` (`reference` / `troubleshooting` themes), or retain a non-authoritative scratchpad?

### OQ-2 (`→ POD-06`): Human Approval Granularity in Dynamic Memory

- **Context:** V1 required human approval for _all_ `Decision`s (`proposed -> approved`) and _none_ for `Note`s. In V2, agents actively enrich and correct structured memory.
- **Options:**
  - **Option A (Recommended):** Theme-based approval policy:
    - _Governed themes_ (`architecture`, `domain_rule`, `convention`, `constraint`, `requirement`): new entries and corrections enter `status: proposed` (`reliability: observed` or `verified` with evidence) and require human approval before becoming `status: active` + `reliability: approved`; deprecating or superseding a governed or `approved` entry likewise requires human approval and transitions to `status: deprecated` / `superseded` (never leaving a deprecated rule `active`).
    - _Operational themes_ (`reference`, `troubleshooting`): agents may create and enrich entries autonomously into `status: active` (`reliability: verified` when backed by concrete evidence, otherwise `observed`). Non-contradictory additive enrichments on an already `approved` entry preserve `reliability: approved` without downgrading it, while surfacing a new `MemoryRevision` in the Attention digest.
  - **Option B:** Strict HITL on _every_ memory write (all creates/enrichments/corrections stay `proposed` until human approval). Risk: creates review fatigue and slows down autonomous sessions.
- **Decision Needed:** Approve the tiered theme-based governance policy or mandate strict approval across all themes.

### OQ-3 (`→ POD-11`): MCP Backward Compatibility vs. Clean Break

- **Context:** Existing Antigravity prompts, user habits, or external scripts may call V1 tool names (`kanban_create_card`, `kanban_get_board`, `knowledge_propose_decision`, `agent_start_run`).
- **Options:**
  - **Option A (Clean V2 Break, Recommended):** Ship clean V2 tool names (`project_*`, `task_*`, `idea_*`, `memory_*`, `timeline_*`, `session_*`) with updated `plugin/rules/AGENTS.md` and `SKILL.md` so models aren't confused by 42 legacy aliases.
  - **Option B (Compatibility Shim):** Expose V2 tools plus a temporary deprecated V1 alias layer mapping old names to V2 services for 1 minor release. Risk: doubles tool-context token overhead for models.
- **Decision Needed:** Confirm clean break on MCP tool names vs. temporary compatibility shim.

### OQ-4 (`→ POD-03` — **Approved `2026-12-12`, Option A**): Task Workflow Presets vs. Fixed Board Columns

- **Context:** V1 supports `simple` (4 cols), `advanced` (7 cols), and fully custom columns mapped via `Column.role` (`backlog | active | review | done`).
- **Resolution:** Product Owner explicitly approved **`POD-03` Option A (`2026-12-12`)** with all 8 design rules (default 4 columns, customizable columns across 4 strict roles, multiple columns per role, minimum `1 backlog + 1 active + 1 done`, advisory WIP limits, guarded stage actions, confirmed/transactional role changes). Column deletion/reassignment UX (`POD-02`) and implementation remain pending.

### OQ-5 (`→ POD-05`, `POD-13`): Scope of `Idea` Promotion & `Memory` Lineage

- **Context:** V1 supports `Idea -> Task(s)` (`card_convert`), while `docs/PRD.md` also mentions converting Notes -> Ideas/Tasks.
- **Decision Needed:** Should V2 allow promoting `MemoryEntry` (e.g., `requirement` / `troubleshooting`) into a `Task` or `Idea`, and should `Idea` support sub-tasks / milestones directly?

---

## 2. Authoritative Technical Investigations (`TU-1`–`TU-4`)

### TU-1: Antigravity Host Reality

- **What we verified in V1:** The UI uses `@modelcontextprotocol/ext-apps` (`sendMessage`, `updateModelContext`, `callServerTool`) plus custom Antigravity requests (`ui/message` with `target: "new"`, `com.google.antigravity/toggle-aux-pane`). `AgentRun.agentSessionId` is **never populated** in V1, and `StdioServerTransport` carries zero built-in per-caller identity.
- **Unknowns to verify empirically against the Antigravity host runtime:**
  1. Does Antigravity strip `_meta.ui.visibility: ["app"]` tools from the LLM catalog and block LLM calls to them at the host MCP router?
  2. Can the server reliably determine caller identity (human UI vs. model caller), or does Antigravity provide trusted caller metadata / interactive `elicitation` for a trusted human authorization channel?
  3. Does Antigravity expose a trustworthy host conversation/session ID via `_meta` or `getHostContext()`?
  4. Does Antigravity WebView iframe CSP allow local loopback HTTP/IPC (`127.0.0.1`), and how can a secret be delivered safely outside `resources/read` if `stdio` cannot isolate callers (`POD-09`)?
  5. Does Antigravity forward `notifications/resources/updated` to push live UI updates vs. requiring `projectRevision` polling/focus refresh?
  6. Is `ui/message(target: "new")` guaranteed to return `conversationId` across side-pane and global modes?
- **Assessment Status (`2026-12-15`):** Documentation-grounded capability matrix recorded in [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md). Official Antigravity MCP App docs confirm `visibility: ["app"]` catalog hiding, `_meta.ui.csp.connectDomains` syntax, absence of `conversationId`/actor identity in `getHostContext()`, and `ui/message(target: "new")` availability in `aux_pane`/`inline` (unavailable in `global`). However, host-router enforcement against forged model calls and out-of-band secret delivery for localhost IPC remain **unverified**; consequently, **`POD-09` stays fail-closed and privileged human operations remain blocked by design in M3**.

### TU-2: Multi-Window SQLite Contention

- **Context:** V1 serializes writes via an in-process `enqueue()` promise queue, assuming a single MCP server process per `dataDir`.
- **Runtime assumptions requiring empirical verification:**
  1. **Multi-window & multi-process behavior:** Does Antigravity spawn one MCP server per workspace window or one shared server globally across windows pointing to `${PLUGIN_DATA}`?
  2. **SQLite write contention:** How do multiple independent Node `DatabaseSync` (`WAL`) processes behave under simultaneous writes to the same project database?
  3. **`SQLITE_BUSY` handling & retry strategy:** Tune `busy_timeout = 5000` and bounded jittered retry under contention without masking genuine deadlocks or errors.
  4. **Transaction safety:** Verify `BEGIN IMMEDIATE` atomicity and rollback integrity across concurrent writers.
  5. **Process-aware session lease & heartbeat recovery:** Verify lease tracking (`bootId`, OS PID, `lastActivityAt`, `RUN_LEASE_MS`).
  6. **Crash & restart behavior:** Verify `SIGKILL` / host crash recovery (`PRAGMA quick_check`, WAL replay, zero lost committed writes).
  7. **Live-sibling protection:** Guarantee that one active process never falsely interrupts a still-live execution owned by another running process (dead-owner recovery requires both lease expiry and mandatory independent process liveness verification).
- **Empirical Execution Status (Verified for M1 Scope on `81b2499`, `2026-12-14`):**
  - Protocol & harnesses: [TU-2_EXPERIMENT_PROTOCOL.md](../../experiments/TU-2_EXPERIMENT_PROTOCOL.md), [experiments/tu-2/README.md](../../experiments/tu-2/README.md).
  - **Phase A (IDE R1–R3):** Confirmed separate MCP child processes per IDE window, absence of `roots` (`-31001`) / `_meta` / `windowId` / `conversationId`, and absence of immediate `stdin` EOF / `SIGTERM` on window close ([PHASE_A_RUNTIME_REPORT.md](../../experiments/tu-2/PHASE_A_RUNTIME_REPORT.md)). Inter-window routing (`R1`) and brutal host crash (`R4`) remain unverified limits.
  - **Phases B (`B1`–`B4`), B5 & C (`C1`–`C4`):** Full `PASS` on `81b2499` (`24` runs / `60,000` ops, `SQLITE_BUSY` overflow + bounded retry verified, `C1`–`C4` `SIGKILL` recovery verified on local APFS — [tu2-bc-report-2026-12-14T20-05-11-618Z-e8175f67.json](../../experiments/tu-2/reports/tu2-bc-report-2026-12-14T20-05-11-618Z-e8175f67.json)).
  - **Phase D Real (`D1`–`D4`, `D6`–`D8B` + IPC `T1`–`T7`):** `7/7` IPC tests `PASS` and `16/16` executed scenarios `PASS` with verdict `PARTIAL_UNTESTED_D5` ([PHASE_D_REAL_REPORT.md](../../experiments/tu-2/PHASE_D_REAL_REPORT.md), [phase-d-real-report-6657d9a5-bac0-4fb0-9546-d28a7c420da4.json](../../experiments/tu-2/reports/phase-d-real-report-6657d9a5-bac0-4fb0-9546-d28a7c420da4.json)).
  - **D5 OS Process-Start Identity & PID Reuse (Partially verified `2026-12-15`; genuine PID reuse UNVERIFIED, `G0-C` open):** harness `PASS` (`5/5`, including supplemental synthetic `D5-2S`, which is not kernel PID reuse) and unit tests via [d5-process-identity-harness.mjs](../../experiments/tu-2/d5-process-identity-harness.mjs) and [processIdentity.ts](../../src/server/runtime/processIdentity.ts) ([D5_PROCESS_IDENTITY_REPORT.md](../../experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md), [d5-process-identity-report-6c5eed3c-082c-4a70-8158-03c6452d9848.json](../../experiments/tu-2/reports/d5-process-identity-report-6c5eed3c-082c-4a70-8158-03c6452d9848.json)). Known platform limits: `darwin` `ps -o lstart=` has 1-second resolution; `linux` `/proc/<pid>/stat` field-22 parser is mocked-unit-tested only (not exercised against real processes in CI); `win32` intentionally fails closed (`indeterminate_fail_closed`) until verified on Windows.

### TU-3: Cross-Platform Workspace Picker

- **Context:** V1 `kanban_pick_workspace` runs macOS `osascript` and throws errors on Linux/Windows.
- **Expected Cross-Platform Behavior to Verify:**
  - **Native Host Picker Check:** Verify whether Antigravity `ext-apps` exposes a host folder-picker RPC; if so, prefer it across all OSes.
  - **Platform-Specific Alternatives:** macOS (`osascript` folder dialog), Linux (`zenity` / `kdialog`), Windows (PowerShell `FolderBrowserDialog`).
  - **Validation, Cancellation & Headless Environments:** Cancellation returns `{ cancelled: true, path: null }` without error; server validates selected paths exist and are directories; headless / remote SSH / CI / missing-GUI-tool setups fall back deterministically to validated manual path input in UI/settings (`{ fallbackRequired: true, reason }`).
- **Status (`2026-12-15` — Gate Met on `darwin`, Linux/Windows Contract-Verified):** Probe completed via [tu3_picker_probe.mjs](../../experiments/tu-3/tu3_picker_probe.mjs) (`5/5 PASS`; [TU-3_WORKSPACE_PICKER_REPORT.md](../../experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md)). Confirmed no native host folder-picker RPC in Antigravity `ext-apps`; empirically verified `darwin` `osascript` execution, locale-independent `(-128)` cancellation detection (tested on French macOS), server-side directory validation, and headless/SSH/CI/`ENOENT` manual fallback (`{ fallbackRequired: true, path: null, reason }`). Linux (`zenity`/`kdialog`) and Windows (PowerShell `FolderBrowserDialog`) cancellation/fallback contracts are mocked/contract-verified only (not executed on Linux/Windows desktop hosts).

### TU-4: `ContextSnapshot` Retention Policy

- **Context:** V2 introduces `ContextSnapshot` and `ContextRetrievalEvent` to audit `Available / Provided / Retrieved / Agent-Reported` context (`ADR-07`). Over multi-year project use, retaining every full `providedItemsJson` snapshot indefinitely could bloat SQLite tables and slow forensic queries, while arbitrary fixed pruning could undermine traceability.
- **Retention, Archival, Performance & Traceability Scope (Coordinated with `POD-12` & `ADR-07`):**
  1. Define configurable operational retention / cold-archival rules (e.g., count-based, age-based, or size-triggered `.jsonl.gz` archival) strictly for temporary `ContextSnapshot` / `ContextRetrievalEvent` payload blobs and `idempotency_keys` — never touching permanent `TimelineEvent` (`milestone`/`normal`) or `MemoryRevision` history.
  2. Benchmark query latency and index size at realistic multi-year volumes (e.g., `1,000+` sessions / `10,000+` snapshots) to ensure bounded read latency and intact traceability (`snapshotId`, source versions, and attribution confidence).
  3. Define restore/inspection semantics if aged `ContextSnapshot` payloads are offloaded to cold archive files.

---

## 3. Competing Design Alternatives

### Alt-1: Memory Schema Storage — Dynamic JSON Registry vs. Typed SQL Tables per Theme

- **Alternative A (Recommended — Schema-Validated JSON Payload + Indexed Facets):** Single `memory_entries` table with `theme_id`, `schema_version`, `canonical_key`, `payload_json` validated by Zod schemas in a `ThemeRegistry`, plus extracted FTS5 fields (`title`, `body`, `tags`, `paths`). Allows adding/versioning themes without SQL DDL migrations.
- **Alternative B (Dedicated SQL Table per Theme):** Separate tables (`memory_architecture`, `memory_rules`, etc.). Stronger SQL constraints, but rigid when adding custom project themes.

### Alt-2: UI State Synchronization — Scoped Query Hooks vs. Server Push Events

- **Alternative A (Incremental Event Stream / Cursor Polling + Invalidation):** Server maintains a monotonic `project_revision` counter; UI hooks (`useProjectOverview`, `useBoardTasks`, `useMemoryEntries`, `useTimeline`) fetch scoped slices and revalidate cheaply when `project_revision` advances.
- **Alternative B (Full-Store Push):** Rejected due to V1's scaling and coupling issues.

### Alt-3: Orphaned `AgentRun` Migration in `V2_DATA_MIGRATION_STRATEGY.md`

- **Alternative A (Approved — `POD-10` Option A, `2026-12-12`):** Allow `execution_runs.task_id = NULL` paired with `legacy_task_id` under strict XOR mutual exclusion for orphaned V1 runs, keeping them permanently non-executable.
- **Alternative B (Rejected — Tombstone Task):** Synthesize placeholder tasks (rejected by `POD-10` Guarantee 5).

### Alt-4 (`→ ADR-05`): Semantic vs. Lexical Memory Search & `FTS5` Benchmark Readiness

- **Technical Question (Preserved Under `ADR-05`, Not a Conflicting `TU`):** Can SQLite `FTS5` (`bm25`) + canonical keys + `affectedPaths` / tag facets meet V2 memory retrieval, duplicate-detection, and contradiction-surfacing quality without introducing vector embeddings (`sqlite-vec` / local ONNX)?
- **Defined `ADR-05` Benchmark Methodology & 6 Metrics:**
  - Evaluate across a seeded corpus (`200+` `MemoryEntry` records balanced over all 7 initial themes: `architecture`, `domain_rule`, `convention`, `requirement`, `constraint`, `reference`, `troubleshooting`) containing exact duplicates, synonymous paraphrases, and semantic contradictions without overlapping vocabulary.
  - Measure: (1) top-k recall (`k = 5, 10`), (2) duplicate detection rate, (3) semantic contradiction candidate surfacing rate, (4) false positives & false negatives, (5) P50/P95 search latency, and (6) behavior with synonyms & paraphrases.
- **Pending Thresholds & Architectural Conclusion:** Specific numerical success thresholds remain to be established and justified; until those thresholds are defined and tested, the benchmark **cannot produce a definitive pass/fail architectural conclusion** on retaining `FTS5` alone vs. adding optional semantic re-ranking behind `MemorySearchService` in V2.1. The policy of **not introducing vector dependencies without empirical evidence** remains unchanged.
