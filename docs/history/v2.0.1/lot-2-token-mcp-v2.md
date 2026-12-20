# V2.0.1 Lot 2 — Token & MCP v2 Optimization

> **Series:** `v2.0.1` | **Date:** `2026-12-16` | **PR:** `#35` (`9469026`)
> **Status:** Delivered (merged into `develop`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Scope:** Live E2E Remediation Wave 2 (`KBVT-29`, `mem_de406d68`, `mem_43ba38bc`)  
> **Date:** `2026-12-16`  
> **Target Branch:** `feat/lot2-tokens-toon-mcp-v2` (to be branched from `develop`, targeting `develop`)  
> **Kanban Tasks (`Kaban_GRAVITY_V2`):** `KBG-16`, `KBG-17`, `KBG-18`, `KBG-19`, `KBG-20`  
> **Primary Specs:** [PRD.md](../../../PRD.md), [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md), [V2_MEMORY_SPEC.md](../../specs/memory-engine.md), [AGENTS.md](../../../AGENTS.md)  
> **Walkthrough (post-implementation):** [V2.0.1_HARDENING.md](../TIMELINE.md)

---

### 1. Objective & Measured Baseline

During live cold-resume testing of `v2.0.0` on `KabanVibetest`, **a single cold-resume prompt consumed 78,200 conversation tokens (104,700 total / > 400,000 cumulative)**:

- **Empirical Antigravity `output.txt` spill threshold:** measured between `8,796` bytes (kept inline) and `12,527` bytes (spilled to `output.txt`) -> **~10 KB**.
- **Measured `v2.0.0` payload sizes on `KabanVibetest`:**
  - `project_get_context`: **23–37 KB** (pretty-printed JSON + double-escaped `serializedContent` strings + SHA-256 `contentHash` + null noise).
  - `task_search`: **69.8 KB** (full descriptions + all UUID checklist items for every task).
  - `memory_query`: defaults to `detail: "entry"` with 10 metadata fields duplicated at root and inside `item.entry.*`.
  - `task_get`: duplicates `task.stageRole` and `task.checklist` at root level.
  - **Agent behavior:** blind orientation cascade (`project_get_context` + `task_search` + `idea_search` + `timeline_query` + `memory_query`) on session start.

**Target Outcome (Lot 2):**

- Every default agent-facing MCP response stays **<= 8,192 UTF-8 bytes** (strictly under Antigravity's ~10 KB threshold -> zero `output.txt` spills).
- Cold resume on a `KabanVibetest`-scale project stays **< 10,000 conversation tokens** in **<= 2 MCP calls** with **zero loss of business signal** (checkpoint, focused task, prioritized approved/verified memory, full board index, and `availableCounts`).
- **Zero regressions** in the React 19 UI, the 37-tool MCP surface (`25` model + `12` `["app"]`-only UI), fail-closed `AuthorizationService`, or SQLite `ContextSnapshot` audit trails.

---

### 2. Dependency Impact Analysis (`graph-it path-in`)

Before planning edits, incoming dependency impact was traced across the 123-file workspace graph:

| Target File | Incoming Referencing Files | Key Impact Notes |
| :--- | :---: | :--- |
| [src/server/mcp/toolHelpers.ts](../../../src/server/mcp/toolHelpers.ts) | `2` | Imported only by `registerModelTools.ts` and `registerUiTools.ts` -> clean single choke point for dual-format TOON/JSON serialization. |
| [src/server/services/ContextAssembler.ts](../../../src/server/services/ContextAssembler.ts) | `5` | Imported by `src/server/index.ts`, `src/server/mcp/runtime.ts`, `tests/helpers/testEnv.ts`, `tests/integration/m3Acceptance.test.ts`, `tests/services/contextTransparency.test.ts`. **Decision:** keep `ContextAssembler` SQLite persistence & return contract intact; place flat ContextSnapshot v2 projection in a dedicated MCP-layer module (`src/server/mcp/contextProjection.ts`). |
| [src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts) | `20` | Central UI wrapper (`ExtAppsMcpClient.callTool`) used by every React view and hook (`useProjectSync`, `AppShell`, `OverviewView`, `WorkView`, `ChatView`, `ProjectMemoryView`, `TaskDetailDrawer`, `MemoryEntryDrawer`, `IdeaDetailDrawer`, `ColumnManagerModal`, `ProjectModal`). **Decision:** auto-inject `format: "json"` (and `detail: "full"`/`"entry"` where needed) centrally in `ExtAppsMcpClient.callTool` so all UI components stay 100% JSON without touching 20 callers. |

---

### 3. Architectural Decisions & Gates Requiring User Approval

> [!IMPORTANT]
> **Gate 1 — New Runtime Dependency (`@toon-format/toon`):**
> Per the Anti-Black-Box Protocol, installing `@toon-format/toon` into `package.json` requires explicit user approval before running `npm install`.
>
> - **Why:** TOON (Token-Oriented Object Notation) reduces token overhead by ~40–50% on uniform arrays of tasks, ideas, memory entries, and timeline events compared to minified JSON, while staying human- and LLM-readable.
> - **Bundling impact:** `npm run build:server` bundles `plugin/dist/kanban-server.mjs` with `esbuild --bundle`, so `@toon-format/toon` is cleanly inlined into the self-contained server bundle with zero external runtime install required for end users.
> - **Alternative:** Compact minified JSON only (zero new dependency, but leaves ~40% of the token savings on the table and contradicts approved architecture `mem_de406d68`).

#### Key Design Decisions (Proposed Defaults)

1. **Dual-Format Serialization Routing (`KBG-16`):**
   - **25 Model-accessible tools (`registerModelTools.ts`):** accept optional `format: z.enum(["toon", "json"]).optional()`, defaulting to `"toon"`.
   - **12 `["app"]`-only UI tools (`registerUiTools.ts`):** always emit **compact JSON** (`JSON.stringify(data)` — never TOON).
   - **React UI (`ExtAppsMcpClient.callTool`):** automatically injects `format: "json"` on all shared model tools (every tool not starting with `ui_`) when `args.format === undefined`.
   - **Error payloads (`errorToolResult`):** remain compact deterministic JSON across both surfaces so `parseEnvelope` and error handlers stay 100% predictable.
   - **Existing MCP tests (`tests/mcp/mcpServerAcceptance.test.ts`, `m6BackendReadiness.test.ts`, `lot1Regressions.test.ts`):** pass `format: "json"` in existing JSON-parsing test helpers while adding dedicated TOON-default verification in `tests/mcp/lot2TokenOptimization.test.ts` (using `@toon-format/toon`'s `decode()` to verify lossless round-trips).

2. **Flat `ContextSnapshot v2` Projection (`KBG-17`):**
   - Keep `ContextAssembler.assembleContext()` and SQLite `context_snapshots` table 100% unchanged (preserving `contentHash`, `providedItems`, `availableCounts`, and all `M3` transparency invariants).
   - Add [src/server/mcp/contextProjection.ts](../../../src/server/mcp/contextProjection.ts) used by `project_get_context` and `session_start`:
     - Parses `assembled.bundle.items` into clean flat top-level sections: `project`, `checkpoint`, `focusedTask`, `memory[]`, `activeTasks[]`.
     - Strips `serializedContent` double-encoding, `contentHash`, `estimatorContract`, and empty/null fields.
     - In `session_start`, omits duplicate `checkpoint` from `context` because `checkpoint` + `freshness` + `stalenessReasons` are already returned at top level.
     - Enforces a **strict `<= 8,192` UTF-8 byte cap** on the serialized default response by deterministically trimming lowest-priority `activeTasks` then lowest-priority `memory` entries if needed, setting `truncated: true` while always preserving `availableCounts`.

3. **Progressive `detail: "index" | "full"` Search Defaults (`KBG-18`):**
   - `task_search`: `detail?: "index" | "full"` (default `"index"`). Index shape: `{ id, title, stageRole, columnId, priority, blocked, tags, checklistDone, checklistTotal }`.
   - `idea_search`: `detail?: "index" | "full"` (default `"index"`). Index shape: `{ id, title, status, pinned, tags }`.
   - `timeline_query`: `detail?: "index" | "full"` (default `"index"`). Index shape: `{ id, category, significance, eventType, summary, entityType, entityId, actorType, createdAt }` (omits raw `payloadJson`).
   - `memory_query`: defaults to `detail: "index"` when omitted, **auto-upgrading to `"entry"` when `entryId` is provided**; fixes `MemoryRetrievalService.query()` so `entryId` filters directly even when `includeRevisions` is false.
   - **UI safety:** `ExtAppsMcpClient.callTool` auto-injects `detail: "full"` for `task_search` / `idea_search` / `timeline_query` when omitted by UI views (React views already pass explicit `detail` on `memory_query`).

4. **Zero Payload Duplication in `task_get` and `memory_query` (`KBG-19`):**
   - For agent-facing responses (`format !== "json"`), strip duplicated root-level `stageRole` and `checklist` from `task_get` (already inside `task`), and flatten `memory_query(detail: "entry")` items so metadata (`id`, `themeId`, `canonicalKey`, `title`, `status`, `reliability`, `tags`, `affectedPaths`, `currentRevision`, `pinned`) appears once instead of twice.
   - Keep `format: "json"` responses backward-compatible with `TaskDetailData` and `MemoryQueryResponse` in the React UI (zero risk to `TaskDetailDrawer`, `ProjectMemoryView`, or `MemoryEntryDrawer`).

5. **Frugal Orientation Rules & Cold-Resume Benchmark (`KBG-20`):**
   - Update `plugin/skills/kanban-gravity-v2/SKILL.md`, `plugin/skills/kanban-gravity-v2/references/mcp-tools.md`, and `plugin/rules/AGENTS.md` with explicit frugal-orientation instructions (`session_start` / `project_get_context` first, `<= 2` calls on resume, never cascade `task_search` + `idea_search` + `timeline_query` + `memory_query` blindly).
   - Add `tests/mcp/lot2TokenOptimization.test.ts` with a realistic `KabanVibetest`-scale fixture (30 tasks with descriptions & checklists, 20 approved memory entries, 10 ideas, 50 timeline events) asserting exact byte/token budgets.

---

### 4. Scoped Work Items (1 Kanban Task per Sub-Deliverable)

| Kanban Key | Source | Priority | Deliverable | Target Files |
| :--- | :--- | :--- | :--- | :--- |
| **`KBG-16`** | `KBVT-29` | Critical | Dual-format TOON (agent default) / JSON (UI & opt-in) serialization via `@toon-format/toon` + `ExtAppsMcpClient` auto-injection. | [package.json](../../../package.json), [src/server/mcp/toolHelpers.ts](../../../src/server/mcp/toolHelpers.ts), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/server/mcp/registerUiTools.ts](../../../src/server/mcp/registerUiTools.ts), [src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts) |
| **`KBG-17`** | `KBVT-29` | Critical | Flat `ContextSnapshot v2` projection (`<= 8,192` bytes inline) for `project_get_context` & `session_start` while preserving SQLite audit rows. | [src/server/mcp/contextProjection.ts](../../../src/server/mcp/contextProjection.ts), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts) |
| **`KBG-18`** | `KBVT-29`, `mem_43ba38bc` | High | Compact `detail: "index" \| "full"` default across `task_search`, `idea_search`, `timeline_query`, `memory_query` + fix `memory_query(entryId)` filtering + UI `detail: "full"` injection. | [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/server/services/MemoryRetrievalService.ts](../../../src/server/services/MemoryRetrievalService.ts), [src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts) |
| **`KBG-19`** | `KBVT-29` | Medium | Eliminate duplicated root vs nested fields in agent-facing `task_get` and `memory_query(detail: "entry")` outputs while preserving JSON UI contracts. | [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/server/services/MemoryRetrievalService.ts](../../../src/server/services/MemoryRetrievalService.ts) |
| **`KBG-20`** | `KBVT-29` | High | Frugal orientation rules in `SKILL.md` / `references/mcp-tools.md` / `plugin/rules/AGENTS.md` + `KabanVibetest`-scale cold-resume token/byte benchmark + Walkthrough & `ROADMAP.md` sync. | [plugin/skills/kanban-gravity-v2/SKILL.md](../../../plugin/skills/kanban-gravity-v2/SKILL.md), [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md), [plugin/rules/AGENTS.md](../../../plugin/rules/AGENTS.md), [ROADMAP.md](../../../ROADMAP.md), [tests/mcp/lot2TokenOptimization.test.ts](../../../tests/mcp/lot2TokenOptimization.test.ts) |

---

### 5. Verification Plan

1. **Automated Suite (`tests/mcp/lot2TokenOptimization.test.ts`):**
   - Verifies TOON default encoding & lossless `decode()` on model tools + `format: "json"` opt-in + pure JSON on `ui_*` tools and `ExtAppsMcpClient`.
   - Verifies `project_get_context` and `session_start` default payloads stay strictly `<= 8,192` UTF-8 bytes on a 30-task / 20-memory fixture.
   - Verifies `task_search` (`detail: "index"` + TOON) reduces payload size by `> 70%` vs full JSON.
   - Verifies zero duplicated fields in agent-facing `task_get` and `memory_query(detail: "entry")`, and verifies `memory_query({ entryId })` returns only the targeted entry.
   - Simulates a cold resume (`session_start` + optional `task_search(detail: "index")`) and asserts `< 10,000` estimated tokens.
2. **Development Fast Loop:** `npm run typecheck`, `npm run lint`, `npm run test:fast`.
3. **Pre-PR Gate (after user validation):** `npm test`, `npm run build`, and `npm run validate:plugin` (mandatory since `plugin/skills/` and `plugin/rules/` are updated).

---

## Walkthrough

> **Scope:** Live E2E Remediation Wave 2 (`KBVT-29`, `mem_de406d68`, `mem_43ba38bc`)  
> **Date:** `2026-12-16`  
> **Branch:** `feat/lot2-tokens-toon-mcp-v2` (branched from `develop`, targeting `develop`)  
> **Kanban Tasks (`Kaban_GRAVITY_V2`):** `KBG-16`, `KBG-17`, `KBG-18`, `KBG-19`, `KBG-20`  
> **Implementation Plan:** [V2.0.1_HARDENING.md](../TIMELINE.md)

---

### 1. Summary of Delivered Changes

| Kanban Key | Deliverable | Implemented Changes | Key Files |
| :--- | :--- | :--- | :--- |
| **`KBG-16`** | Dual-format TOON (agent) / JSON (UI) serialization | Installed `@toon-format/toon` (bundled into `plugin/dist/kanban-server.mjs` by `esbuild`). Added `McpOutputFormatSchema` (`"toon" \| "json"`) and `serializeToolPayload` in `toolHelpers.ts`. All 25 model-accessible tools default to `"toon"` with opt-in `format: "json"`. All 12 `["app"]`-only `ui_*` tools and `errorToolResult` emit compact JSON. Added `enrichUiToolArgs()` in `mcpClient.ts` to auto-inject `format: "json"` (plus `detail: "full"` on search tools and `callerOrigin: "human_ui"` on shared mutations), and added TOON `prj_*` fallback extraction in `extractProjectIdFromResult`. | [package.json](../../../package.json), [src/server/mcp/toolHelpers.ts](../../../src/server/mcp/toolHelpers.ts), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts) |
| **`KBG-17`** | Flat `ContextSnapshot v2` (`<= 8,192` bytes inline) | Created `contextProjection.ts` (`buildFlatContextSnapshotV2`, `stripEmptyFields`) projecting `AssembledContextBundle` into flat top-level sections (`project`, `checkpoint`, `focusedTask`, `memory`, `activeTasks`) with zero double-escaped `serializedContent`, zero `contentHash`, and zero empty/null noise. Eliminated top-level vs nested `checkpoint` duplication in `session_start`. Enforced strict `MAX_INLINE_CONTEXT_BYTES = 8,192` UTF-8 bytes with deterministic staged compaction/trimming while preserving SQLite `ContextSnapshot` audit rows and `availableCounts`. | [src/server/mcp/contextProjection.ts](../../../src/server/mcp/contextProjection.ts), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts) |
| **`KBG-18`** | Compact `detail: "index"` default across search tools | Added `detail: "index" \| "full"` (default `"index"`) to `task_search` (`id`, `title`, `stageRole`, `columnId`, `priority`, `blocked`, `tags`, `checklistDone`, `checklistTotal`), `idea_search` (`id`, `title`, `status`, `pinned`, `tags`), and `timeline_query` (omits raw `payloadJson`). Defaulted `memory_query` to `detail: "index"` (auto-upgrading to `"entry"` when `entryId` is supplied) and fixed `MemoryRetrievalService.query()` so `entryId` direct lookups work without requiring `includeRevisions: true`. | [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/server/services/MemoryRetrievalService.ts](../../../src/server/services/MemoryRetrievalService.ts), [src/ui/services/mcpClient.ts](../../../src/ui/services/mcpClient.ts) |
| **`KBG-19`** | Zero duplicated payload fields in `task_get` & `memory_query` | Removed duplicated root-level `stageRole` and `checklist` in agent-facing `task_get` output and flattened agent-facing `memory_query(detail: "entry")` via `projectFlatMemoryEntryItem` (removing 10 duplicated metadata fields between root item and `item.entry.*`) while keeping `format: "json"` backward-compatible for React UI drawers. | [src/server/mcp/contextProjection.ts](../../../src/server/mcp/contextProjection.ts), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts) |
| **`KBG-20`** | Frugal orientation rules & cold-resume token benchmark | Added strict frugal orientation rules (`<= 2` calls on resume, no blind search cascade) to `SKILL.md` and `plugin/rules/AGENTS.md`, documented `format` and `detail` parameters in `references/mcp-tools.md`, and added `tests/mcp/lot2TokenOptimization.test.ts` with a 30-task / 20-memory / 10-idea / 50-timeline benchmark fixture. | [plugin/skills/kanban-gravity-v2/SKILL.md](../../../plugin/skills/kanban-gravity-v2/SKILL.md), [plugin/rules/AGENTS.md](../../../plugin/rules/AGENTS.md), [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md), [tests/mcp/lot2TokenOptimization.test.ts](../../../tests/mcp/lot2TokenOptimization.test.ts) |

---

### 2. Measured Before / After Metrics (`KabanVibetest`-Scale Fixture)

Fixture: **30 tasks** (with multi-paragraph descriptions & 3 checklist items each), **20 approved memory entries**, **10 ideas**, **50 timeline events**, and an active paused session checkpoint.

| Metric | `v2.0.0` Baseline | `v2.0.1` Lot 2 Measured | Target | Status |
| :--- | :---: | :---: | :---: | :---: |
| `session_start` cold-resume payload | 23–37 KB (spilled to `output.txt`) | **8,002 B** (`2,001` tokens, inline) | `<= 8,192 B` | PASS |
| `project_get_context` default payload | 23–37 KB (spilled to `output.txt`) | **`<= 8,192 B`** (inline, zero `serializedContent`/`contentHash`) | `<= 8,192 B` | PASS |
| `task_search` default payload (30 tasks) | 69.8 KB (live) / >25 KB (fixture) | **6,674 B** (`1,669` tokens, `> 70%` reduction vs full JSON) | `> 70%` reduction & `<= 8 KB` | PASS |
| Cold-resume total (2 MCP calls: `session_start` + `task_search`) | **78,200** conv tokens (live) | **3,670** estimated tokens | `< 10,000` tokens | PASS |

---

### 3. Automated Verification Results

All pre-PR quality gates passed cleanly:

- `npm run typecheck` — **PASS** (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`)
- `npm run lint` — **PASS** (`eslint .`)
- `npm test` — **PASS** (full Vitest suite including `tests/mcp/lot2TokenOptimization.test.ts`, existing MCP acceptance suites decoding TOON round-trips, UI suites using `enrichUiToolArgs`, and FTS5 benchmark)
- `npm run build` — **PASS** (`plugin/dist/ui/index.html`, `plugin/dist/kanban-server.mjs` with bundled `@toon-format/toon`, `plugin/dist/kanban-mcp.mjs`)
- `npm run validate:plugin` — **PASS** (`agy plugin validate --strict ./plugin`)

---

### 4. PR #35 Qodo Review Follow-Up (`KBG-21`, `KBG-22`, `KBG-23`)

- **`KBG-21` (`src/server/mcp/contextProjection.ts`):** `compactMemoryForContext` now reuses `extractPayloadFacets(themeId, payload).oneLineSummary` across all 7 built-in themes (preserving `statement`, `standard`, and `ruleStatement`), Stage 1 compaction always sets `truncated = true`, `parseSerializedRecord` logs corrupt JSON errors via `console.error` and sets `truncated = true` (no silent drops), and Stage 4 bounds only long historical lists (`pendingInstructions`, `checkpoint.recentActions`) without slicing `focusedTask.acceptanceCriteria` or `checkpoint.nextAction`/`decisions`/`blockers`.
- **`KBG-22` (`src/server/mcp/contextProjection.ts`, `src/server/mcp/registerModelTools.ts`):** `projectFlatMemoryEntryItem` preserves non-duplicated metadata (`createdAt`, `createdBy`, `updatedBy`, `schemaVersion`, `oneLineSummary`) so `memory_query({ entryId })` stays lossless; `task_search`, `idea_search`, and `timeline_query` apply a safe default pagination limit (`50`) in `detail: "index"` mode while preserving `total` / `nextCursor`.
- **`KBG-23` (`src/ui/services/mcpClient.ts`, `ROADMAP.md`, `PRD.md`):** `extractProjectIdFromResult` now uses explicit JSON or `@toon-format/toon` `decode()` (supporting custom non-`prj_` project IDs with explicit `console.warn` on malformed payloads), `ROADMAP.md` metrics are aligned to `8,002 B` / `3,670` tokens, and `PRD.md` §6 documents the MCP v2 dual-format & `ContextSnapshot v2` contract.
