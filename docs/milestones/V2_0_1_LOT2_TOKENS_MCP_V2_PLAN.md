# V2.0.1 Lot 2 (Token & MCP v2 Optimization) — Implementation Plan

> **Scope:** Live E2E Remediation Wave 2 (`KBVT-29`, `mem_de406d68`, `mem_43ba38bc`)  
> **Date:** `2026-12-16`  
> **Target Branch:** `feat/lot2-tokens-toon-mcp-v2` (to be branched from `develop`, targeting `develop`)  
> **Kanban Tasks (`Kaban_GRAVITY_V2`):** `KBG-16`, `KBG-17`, `KBG-18`, `KBG-19`, `KBG-20`  
> **Primary Specs:** [PRD.md](../../PRD.md), [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md), [V2_MEMORY_SPEC.md](../specs/V2_MEMORY_SPEC.md), [AGENTS.md](../../AGENTS.md)  
> **Walkthrough (post-implementation):** [V2_0_1_LOT2_TOKENS_MCP_V2_WALKTHROUGH.md](./V2_0_1_LOT2_TOKENS_MCP_V2_WALKTHROUGH.md)

---

## 1. Objective & Measured Baseline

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

## 2. Dependency Impact Analysis (`graph-it path-in`)

Before planning edits, incoming dependency impact was traced across the 123-file workspace graph:

| Target File | Incoming Referencing Files | Key Impact Notes |
| :--- | :---: | :--- |
| [src/server/mcp/toolHelpers.ts](../../src/server/mcp/toolHelpers.ts) | `2` | Imported only by `registerModelTools.ts` and `registerUiTools.ts` -> clean single choke point for dual-format TOON/JSON serialization. |
| [src/server/services/ContextAssembler.ts](../../src/server/services/ContextAssembler.ts) | `5` | Imported by `src/server/index.ts`, `src/server/mcp/runtime.ts`, `tests/helpers/testEnv.ts`, `tests/integration/m3Acceptance.test.ts`, `tests/services/contextTransparency.test.ts`. **Decision:** keep `ContextAssembler` SQLite persistence & return contract intact; place flat ContextSnapshot v2 projection in a dedicated MCP-layer module (`src/server/mcp/contextProjection.ts`). |
| [src/ui/services/mcpClient.ts](../../src/ui/services/mcpClient.ts) | `20` | Central UI wrapper (`ExtAppsMcpClient.callTool`) used by every React view and hook (`useProjectSync`, `AppShell`, `OverviewView`, `WorkView`, `ChatView`, `ProjectMemoryView`, `TaskDetailDrawer`, `MemoryEntryDrawer`, `IdeaDetailDrawer`, `ColumnManagerModal`, `ProjectModal`). **Decision:** auto-inject `format: "json"` (and `detail: "full"`/`"entry"` where needed) centrally in `ExtAppsMcpClient.callTool` so all UI components stay 100% JSON without touching 20 callers. |

---

## 3. Architectural Decisions & Gates Requiring User Approval

> [!IMPORTANT]
> **Gate 1 — New Runtime Dependency (`@toon-format/toon`):**
> Per the Anti-Black-Box Protocol, installing `@toon-format/toon` into `package.json` requires explicit user approval before running `npm install`.
>
> - **Why:** TOON (Token-Oriented Object Notation) reduces token overhead by ~40–50% on uniform arrays of tasks, ideas, memory entries, and timeline events compared to minified JSON, while staying human- and LLM-readable.
> - **Bundling impact:** `npm run build:server` bundles `plugin/dist/kanban-server.mjs` with `esbuild --bundle`, so `@toon-format/toon` is cleanly inlined into the self-contained server bundle with zero external runtime install required for end users.
> - **Alternative:** Compact minified JSON only (zero new dependency, but leaves ~40% of the token savings on the table and contradicts approved architecture `mem_de406d68`).

### Key Design Decisions (Proposed Defaults)

1. **Dual-Format Serialization Routing (`KBG-16`):**
   - **25 Model-accessible tools (`registerModelTools.ts`):** accept optional `format: z.enum(["toon", "json"]).optional()`, defaulting to `"toon"`.
   - **12 `["app"]`-only UI tools (`registerUiTools.ts`):** always emit **compact JSON** (`JSON.stringify(data)` — never TOON).
   - **React UI (`ExtAppsMcpClient.callTool`):** automatically injects `format: "json"` on all shared model tools (every tool not starting with `ui_`) when `args.format === undefined`.
   - **Error payloads (`errorToolResult`):** remain compact deterministic JSON across both surfaces so `parseEnvelope` and error handlers stay 100% predictable.
   - **Existing MCP tests (`tests/mcp/mcpServerAcceptance.test.ts`, `m6BackendReadiness.test.ts`, `lot1Regressions.test.ts`):** pass `format: "json"` in existing JSON-parsing test helpers while adding dedicated TOON-default verification in `tests/mcp/lot2TokenOptimization.test.ts` (using `@toon-format/toon`'s `decode()` to verify lossless round-trips).

2. **Flat `ContextSnapshot v2` Projection (`KBG-17`):**
   - Keep `ContextAssembler.assembleContext()` and SQLite `context_snapshots` table 100% unchanged (preserving `contentHash`, `providedItems`, `availableCounts`, and all `M3` transparency invariants).
   - Add [src/server/mcp/contextProjection.ts](../../src/server/mcp/contextProjection.ts) used by `project_get_context` and `session_start`:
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

## 4. Scoped Work Items (1 Kanban Task per Sub-Deliverable)

| Kanban Key | Source | Priority | Deliverable | Target Files |
| :--- | :--- | :--- | :--- | :--- |
| **`KBG-16`** | `KBVT-29` | Critical | Dual-format TOON (agent default) / JSON (UI & opt-in) serialization via `@toon-format/toon` + `ExtAppsMcpClient` auto-injection. | [package.json](../../package.json), [src/server/mcp/toolHelpers.ts](../../src/server/mcp/toolHelpers.ts), [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts), [src/server/mcp/registerUiTools.ts](../../src/server/mcp/registerUiTools.ts), [src/ui/services/mcpClient.ts](../../src/ui/services/mcpClient.ts) |
| **`KBG-17`** | `KBVT-29` | Critical | Flat `ContextSnapshot v2` projection (`<= 8,192` bytes inline) for `project_get_context` & `session_start` while preserving SQLite audit rows. | [src/server/mcp/contextProjection.ts](../../src/server/mcp/contextProjection.ts), [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) |
| **`KBG-18`** | `KBVT-29`, `mem_43ba38bc` | High | Compact `detail: "index" \| "full"` default across `task_search`, `idea_search`, `timeline_query`, `memory_query` + fix `memory_query(entryId)` filtering + UI `detail: "full"` injection. | [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts), [src/server/services/MemoryRetrievalService.ts](../../src/server/services/MemoryRetrievalService.ts), [src/ui/services/mcpClient.ts](../../src/ui/services/mcpClient.ts) |
| **`KBG-19`** | `KBVT-29` | Medium | Eliminate duplicated root vs nested fields in agent-facing `task_get` and `memory_query(detail: "entry")` outputs while preserving JSON UI contracts. | [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts), [src/server/services/MemoryRetrievalService.ts](../../src/server/services/MemoryRetrievalService.ts) |
| **`KBG-20`** | `KBVT-29` | High | Frugal orientation rules in `SKILL.md` / `references/mcp-tools.md` / `plugin/rules/AGENTS.md` + `KabanVibetest`-scale cold-resume token/byte benchmark + Walkthrough & `ROADMAP.md` sync. | [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md), [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md), [plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md), [ROADMAP.md](../../ROADMAP.md), [tests/mcp/lot2TokenOptimization.test.ts](../../tests/mcp/lot2TokenOptimization.test.ts) |

---

## 5. Verification Plan

1. **Automated Suite (`tests/mcp/lot2TokenOptimization.test.ts`):**
   - Verifies TOON default encoding & lossless `decode()` on model tools + `format: "json"` opt-in + pure JSON on `ui_*` tools and `ExtAppsMcpClient`.
   - Verifies `project_get_context` and `session_start` default payloads stay strictly `<= 8,192` UTF-8 bytes on a 30-task / 20-memory fixture.
   - Verifies `task_search` (`detail: "index"` + TOON) reduces payload size by `> 70%` vs full JSON.
   - Verifies zero duplicated fields in agent-facing `task_get` and `memory_query(detail: "entry")`, and verifies `memory_query({ entryId })` returns only the targeted entry.
   - Simulates a cold resume (`session_start` + optional `task_search(detail: "index")`) and asserts `< 10,000` estimated tokens.
2. **Development Fast Loop:** `npm run typecheck`, `npm run lint`, `npm run test:fast`.
3. **Pre-PR Gate (after user validation):** `npm test`, `npm run build`, and `npm run validate:plugin` (mandatory since `plugin/skills/` and `plugin/rules/` are updated).
