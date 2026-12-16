# V2.0.1 Lot 2 (Token & MCP v2 Optimization) — Walkthrough & Verification

> **Scope:** Live E2E Remediation Wave 2 (`KBVT-29`, `mem_de406d68`, `mem_43ba38bc`)  
> **Date:** `2026-12-16`  
> **Branch:** `feat/lot2-tokens-toon-mcp-v2` (branched from `develop`, targeting `develop`)  
> **Kanban Tasks (`Kaban_GRAVITY_V2`):** `KBG-16`, `KBG-17`, `KBG-18`, `KBG-19`, `KBG-20`  
> **Implementation Plan:** [V2_0_1_LOT2_TOKENS_MCP_V2_PLAN.md](./V2_0_1_LOT2_TOKENS_MCP_V2_PLAN.md)

---

## 1. Summary of Delivered Changes

| Kanban Key | Deliverable | Implemented Changes | Key Files |
| :--- | :--- | :--- | :--- |
| **`KBG-16`** | Dual-format TOON (agent) / JSON (UI) serialization | Installed `@toon-format/toon` (bundled into `plugin/dist/kanban-server.mjs` by `esbuild`). Added `McpOutputFormatSchema` (`"toon" \| "json"`) and `serializeToolPayload` in `toolHelpers.ts`. All 25 model-accessible tools default to `"toon"` with opt-in `format: "json"`. All 12 `["app"]`-only `ui_*` tools and `errorToolResult` emit compact JSON. Added `enrichUiToolArgs()` in `mcpClient.ts` to auto-inject `format: "json"` (plus `detail: "full"` on search tools and `callerOrigin: "human_ui"` on shared mutations), and added TOON `prj_*` fallback extraction in `extractProjectIdFromResult`. | [package.json](../../package.json), [src/server/mcp/toolHelpers.ts](../../src/server/mcp/toolHelpers.ts), [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts), [src/ui/services/mcpClient.ts](../../src/ui/services/mcpClient.ts) |
| **`KBG-17`** | Flat `ContextSnapshot v2` (`<= 8,192` bytes inline) | Created `contextProjection.ts` (`buildFlatContextSnapshotV2`, `stripEmptyFields`) projecting `AssembledContextBundle` into flat top-level sections (`project`, `checkpoint`, `focusedTask`, `memory`, `activeTasks`) with zero double-escaped `serializedContent`, zero `contentHash`, and zero empty/null noise. Eliminated top-level vs nested `checkpoint` duplication in `session_start`. Enforced strict `MAX_INLINE_CONTEXT_BYTES = 8,192` UTF-8 bytes with deterministic staged compaction/trimming while preserving SQLite `ContextSnapshot` audit rows and `availableCounts`. | [src/server/mcp/contextProjection.ts](../../src/server/mcp/contextProjection.ts), [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) |
| **`KBG-18`** | Compact `detail: "index"` default across search tools | Added `detail: "index" \| "full"` (default `"index"`) to `task_search` (`id`, `title`, `stageRole`, `columnId`, `priority`, `blocked`, `tags`, `checklistDone`, `checklistTotal`), `idea_search` (`id`, `title`, `status`, `pinned`, `tags`), and `timeline_query` (omits raw `payloadJson`). Defaulted `memory_query` to `detail: "index"` (auto-upgrading to `"entry"` when `entryId` is supplied) and fixed `MemoryRetrievalService.query()` so `entryId` direct lookups work without requiring `includeRevisions: true`. | [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts), [src/server/services/MemoryRetrievalService.ts](../../src/server/services/MemoryRetrievalService.ts), [src/ui/services/mcpClient.ts](../../src/ui/services/mcpClient.ts) |
| **`KBG-19`** | Zero duplicated payload fields in `task_get` & `memory_query` | Removed duplicated root-level `stageRole` and `checklist` in agent-facing `task_get` output and flattened agent-facing `memory_query(detail: "entry")` via `projectFlatMemoryEntryItem` (removing 10 duplicated metadata fields between root item and `item.entry.*`) while keeping `format: "json"` backward-compatible for React UI drawers. | [src/server/mcp/contextProjection.ts](../../src/server/mcp/contextProjection.ts), [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) |
| **`KBG-20`** | Frugal orientation rules & cold-resume token benchmark | Added strict frugal orientation rules (`<= 2` calls on resume, no blind search cascade) to `SKILL.md` and `plugin/rules/AGENTS.md`, documented `format` and `detail` parameters in `references/mcp-tools.md`, and added `tests/mcp/lot2TokenOptimization.test.ts` with a 30-task / 20-memory / 10-idea / 50-timeline benchmark fixture. | [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md), [plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md), [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md), [tests/mcp/lot2TokenOptimization.test.ts](../../tests/mcp/lot2TokenOptimization.test.ts) |

---

## 2. Measured Before / After Metrics (`KabanVibetest`-Scale Fixture)

Fixture: **30 tasks** (with multi-paragraph descriptions & 3 checklist items each), **20 approved memory entries**, **10 ideas**, **50 timeline events**, and an active paused session checkpoint.

| Metric | `v2.0.0` Baseline | `v2.0.1` Lot 2 Measured | Target | Status |
| :--- | :---: | :---: | :---: | :---: |
| `session_start` cold-resume payload | 23–37 KB (spilled to `output.txt`) | **8,002 B** (`2,001` tokens, inline) | `<= 8,192 B` | PASS |
| `project_get_context` default payload | 23–37 KB (spilled to `output.txt`) | **`<= 8,192 B`** (inline, zero `serializedContent`/`contentHash`) | `<= 8,192 B` | PASS |
| `task_search` default payload (30 tasks) | 69.8 KB (live) / >25 KB (fixture) | **6,674 B** (`1,669` tokens, `> 70%` reduction vs full JSON) | `> 70%` reduction & `<= 8 KB` | PASS |
| Cold-resume total (2 MCP calls: `session_start` + `task_search`) | **78,200** conv tokens (live) | **3,670** estimated tokens | `< 10,000` tokens | PASS |

---

## 3. Automated Verification Results

All pre-PR quality gates passed cleanly:

- `npm run typecheck` — **PASS** (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`)
- `npm run lint` — **PASS** (`eslint .`)
- `npm test` — **PASS** (full Vitest suite including `tests/mcp/lot2TokenOptimization.test.ts`, existing MCP acceptance suites decoding TOON round-trips, UI suites using `enrichUiToolArgs`, and FTS5 benchmark)
- `npm run build` — **PASS** (`plugin/dist/ui/index.html`, `plugin/dist/kanban-server.mjs` with bundled `@toon-format/toon`, `plugin/dist/kanban-mcp.mjs`)
- `npm run validate:plugin` — **PASS** (`agy plugin validate --strict ./plugin`)

---

## 4. PR #35 Qodo Review Follow-Up (`KBG-21`, `KBG-22`, `KBG-23`)

- **`KBG-21` (`src/server/mcp/contextProjection.ts`):** `compactMemoryForContext` now reuses `extractPayloadFacets(themeId, payload).oneLineSummary` across all 7 built-in themes (preserving `statement`, `standard`, and `ruleStatement`), Stage 1 compaction always sets `truncated = true`, `parseSerializedRecord` logs corrupt JSON errors via `console.error` and sets `truncated = true` (no silent drops), and Stage 4 bounds only long historical lists (`pendingInstructions`, `checkpoint.recentActions`) without slicing `focusedTask.acceptanceCriteria` or `checkpoint.nextAction`/`decisions`/`blockers`.
- **`KBG-22` (`src/server/mcp/contextProjection.ts`, `src/server/mcp/registerModelTools.ts`):** `projectFlatMemoryEntryItem` preserves non-duplicated metadata (`createdAt`, `createdBy`, `updatedBy`, `schemaVersion`, `oneLineSummary`) so `memory_query({ entryId })` stays lossless; `task_search`, `idea_search`, and `timeline_query` apply a safe default pagination limit (`50`) in `detail: "index"` mode while preserving `total` / `nextCursor`.
- **`KBG-23` (`src/ui/services/mcpClient.ts`, `ROADMAP.md`, `PRD.md`):** `extractProjectIdFromResult` now uses explicit JSON or `@toon-format/toon` `decode()` (supporting custom non-`prj_` project IDs with explicit `console.warn` on malformed payloads), `ROADMAP.md` metrics are aligned to `8,002 B` / `3,670` tokens, and `PRD.md` §6 documents the MCP v2 dual-format & `ContextSnapshot v2` contract.
