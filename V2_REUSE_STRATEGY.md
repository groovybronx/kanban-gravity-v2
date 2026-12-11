# Kanban Gravity V2 — Reuse vs. Rebuild Strategy

> **Guiding Principle:** Favor a clean, coherent, maintainable V2 architecture over maximizing V1 code reuse. Preserve V1 concepts and invariants that are proven sound; rebuild subsystems whose structural assumptions block V2 goals (dynamic structured memory, reliable session continuity, unbounded timeline, normalized persistence, and simplified MCP contract).

---

## Summary Matrix

| Subsystem                                              | V1 Source Modules                                                                                         | Classification                                          | Strategic Rationale                                                                                                                                                                                                                           |
| :----------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- | :------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SQLite Persistence & Repository Contract**           | `src/server/repositories/StoreRepository.ts`, `SqliteRepository.ts`                                       | **REBUILD**                                             | Whole-store `read()`/`update()` document-store pattern deletes & re-inserts 10 tables per mutation and forces memory caps (`1,000` events/messages). V2 needs entity-level SQL queries & incremental writes.                                  |
| **Domain Models & Polymorphic `Card`**                 | `src/shared/types.ts` (`CardSchema`, `BoardSchema`), `src/server/seedDefaults.ts`                         | **REBUILD**                                             | `Task`, `Idea`, and `Note`/`Memory` are jammed into one 32-field `cards` schema with `Board` mixing Project identity and Pipeline config. V2 needs clean domain separation.                                                                   |
| **Project Memory & Knowledge**                         | `src/server/services/KnowledgeService.ts`, `src/shared/knowledgeSearch.ts`                                | **REBUILD** (with selective **ADAPT** of graph lineage) | Flat `Decision` + unreviewed `Note` cards cannot support theme schemas, enrichment/correction, contradiction/duplicate checks, provenance, or revision history. Keep cycle-safe lineage graph logic (`getDecisionGraphChain`).                |
| **Search & Indexing (FTS5)**                           | `fts_entries` in `SqliteRepository.ts`, `searchBoardKnowledge` in `src/shared/knowledgeSearch.ts`         | **ADAPT**                                               | V1's FTS5 table is dead in production while runtime uses full-board JS `includes()`. V2 should wire real incremental SQLite FTS5 queries + structured facet filtering.                                                                        |
| **Agent Execution & Session Continuity**               | `src/server/services/AgentService.ts`, `src/shared/agentRunState.ts`                                      | **REBUILD** (keep state-machine pattern)                | No `Session` or `Checkpoint` entity; crash recovery misses `running` runs on active tasks; `ActionRun` duplicates `AgentRun`. Reuse `AGENT_RUN_STATUS_SEMANTICS` state-table design pattern.                                                  |
| **Conversations & Instruction Queue**                  | `src/server/services/ConversationService.ts`                                                              | **ADAPT**                                               | State machine (`queued -> sending -> delivered                                                                                                                                                                                                | delivery_unknown -> acknowledged | failed`) and`delivery_unknown`non-resend safety are strong; needs first-class`Conversation` entity, unified thread IDs, and decoupling from 1,000-row board cap. |
| **Activity Timeline**                                  | `src/server/services/ActivityService.ts`, `src/shared/activity.ts`                                        | **REBUILD** (adapt actor classifier)                    | In-memory `unshift` capped at 1,000; `ProjectCreated` never emitted; no MCP query/record API; mixes noisy internal transport ticks with meaningful project history.                                                                           |
| **Stage Progression & Column Roles**                   | `src/server/services/taskStageTransition.ts`, `src/shared/defaults.ts`                                    | **ADAPT**                                               | `Column.role` (`backlog                                                                                                                                                                                                                       | active                           | review                                                                                                                                                            | done`) + forward-only transition invariants + soft WIP limits are solid. Decouple from`Card`polymorphism and remove`agent_approve_run`auto-jump into`done`. |
| **Git Integration (`GitService`)**                     | `src/server/services/GitService.ts`                                                                       | **REUSE / ADAPT**                                       | Hardened `execFile("git", ...)` (no shell, `fsmonitor=false`, `hooksPath=NULL`, `rev-parse --end-of-options`, monorepo subdir rebasing, two-phase workspace check) is production-grade. Adapt only persistence calls to normalized V2 tables. |
| **Shell Action Runner (`actionRunner.ts`)**            | `src/server/actionRunner.ts`, `src/shared/template.ts`                                                    | **REUSE**                                               | Safe env allowlist (`SAFE_ENV_KEYS`), process-group termination (`-pid` / `taskkill /T /F`), UTF-8 safe 64 KiB truncation, and `renderActionTemplate` are clean, isolated, and ready for direct reuse.                                        |
| **MCP Server & Tool Contract**                         | `src/server/mcp.ts`, `src/server/mcp/*.ts`, `src/server/formatters.ts`                                    | **REBUILD**                                             | 42 tools with heavy `KanbanViewPayload` dumps, exposed UI transport plumbing, missing Memory/Timeline/Session operations, and advisory-only `["app"]` permissions.                                                                            |
| **UI Host Bridge & Reliability Primitives**            | `src/ui/hooks/useMcpHost.ts`, `useBoardSync.ts`, `ModalShell.tsx`, `ConfirmButton.tsx`, `ErrorBanner.tsx` | **ADAPT**                                               | Focus-trap `ModalShell`, async `ConfirmButton`, stale-board/generation guards, and `buildFileUri` are valuable. Must adapt away from monolithic `KanbanViewPayload` replacement toward scoped view queries/patches.                           |
| **UI Feature Views & `CardModal`**                     | `src/ui/App.tsx`, `src/ui/components/*`, `src/ui/styles/*`                                                | **REBUILD** (reuse CSS tokens/theme)                    | Tightly coupled to `Board` monolith, `cards` polymorphism, and missing Memory/Timeline/Session views. Preserve CSS design tokens (`tokens.css`) and visual grammar.                                                                           |
| **Plugin Packaging & Launcher**                        | `plugin/bin/kanban-server`, `plugin/plugin.json`, `plugin/mcp_config.json`, `scripts/install-plugin.mjs`  | **ADAPT**                                               | `kanban-server` Node `>=22.13.0` detection is reusable; `install-plugin.mjs` symlinked `node_modules` and macOS-only `osascript` picker need portable packaging/fallbacks.                                                                    |
| **V1 -> SQLite JSON Migration**                        | `src/server/migrations/jsonToSqlite.ts`, `src/server/storageUtils.ts`                                     | **ADAPT** (into V2 importer)                            | Non-destructive rotated `.bak` helpers (`writeRotatedBackup`, `withTimestampedRetry`) and `KanbanStoreError` are reusable for the one-time V1 (`boards.json` + `kanban.db`) -> V2 importer.                                                   |
| **`ActionRun` (`action_history`)**                     | `ActionRunSchema`, `action_history` table, `kanban_record_action_run`                                     | **DEPRECATE**                                           | Artificial split from `AgentRun` and `TimelineEvent`. Merge prompt dispatches into `ExecutionRun`/`DispatchRecord` and shell actions into `ShellExecution`/`TimelineEvent`.                                                                   |
| **`KanbanViewPayload` Full-Board Transport**           | `KanbanViewPayloadSchema`, `buildViewPayload()`                                                           | **DEPRECATE**                                           | Returning the entire database state of a board on every mutation does not scale once timeline, memory, and conversations are uncapped.                                                                                                        |
| **In-Memory `searchBoardKnowledge` as Primary Engine** | `src/shared/knowledgeSearch.ts` (`searchBoardKnowledge`)                                                  | **DEPRECATE** (as server search)                        | Replace server-side full-scan with SQLite FTS5 + SQL structured filtering (retain pure scoring only if needed for small client-side filtering).                                                                                               |
| **Antigravity UI Host Capability Assumptions**         | `useCardActions.ts` (`target: "new"`), `openLinkedFile`                                                   | **INVESTIGATE**                                         | Verify which `@modelcontextprotocol/ext-apps` and `com.google.antigravity/*` host capabilities are stable across Antigravity versions (side pane vs global view, session ID exposure, push notifications).                                    |

---

## Detailed Subsystem Assessments

### 1. Persistence & Storage Layer -> **REBUILD**

- **V1 Reality:** `StoreRepository` (`read()` / `update()`) forces `SqliteRepository` to hydrate the entire `KanbanStoreData` graph and rewrite every row of a modified board via `deleteBoardFromDb()` + bulk re-insertions.
- **Why Rebuild:**
  - Unbounded V2 entities (Memory versions, Timeline events, Session checkpoints, Conversations) cannot live inside an in-memory board JSON document with arbitrary `1,000`-row caps.
  - True SQL foreign keys (`ON DELETE RESTRICT` / `CASCADE`), incremental `INSERT`/`UPDATE`, paginated queries (`LIMIT`/`OFFSET` or cursor), and real FTS5 maintenance triggers/service updates are impossible under `StoreRepository.update((data) => ...)`.
- **Dependencies:** Blocks all V2 services, FTS5 runtime search, and Memory/Session/Timeline subsystems.

### 2. Domain Model (`Board`/`Card` Polymorphism) -> **REBUILD**

- **V1 Reality:** `Project`, `Board`, `Task`, `Idea`, and `Note` collapse into `boards` + `cards`.
- **Why Rebuild:**
  - `Idea` and `Note` do not belong in Kanban pipeline columns (`columnId`), and `Note` is an awkward precursor to structured `MemoryEntry`.
  - Unfinished fields (`dueDate`, `assignee`, `acceptanceCriteria`) were bolted onto `CardSchema` without consistent MCP or UI exposure.
- **Dependencies:** Core prerequisite for V2 SQLite schema, services, and migration mapping.

### 3. Project Memory & Knowledge -> **REBUILD**

- **V1 Reality:** `KnowledgeService` manages flat `Decision` objects (`proposed | approved | rejected | superseded`) plus unreviewed `pinned` `Note` cards.
- **Why Rebuild:** V2 requires theme-specific Zod/JSON schemas with versioning, structured entries, enrichment/correction/deprecation operations, duplicate & contradiction detection, rich provenance (`taskId`, `runId`, `sessionId`, `commitSha`, `files`), field-level revision history, and targeted retrieval.
- **What to Adapt:** Keep `getDecisionGraphChain()`'s cycle-safe BFS traversal concept (`src/shared/knowledgeSearch.ts`) for superseding/replacement lineage and `KnowledgeService`'s `tokenBudget` estimation discipline (fixing the bug where `pendingInstructions` bypasses the budget).

### 4. Agent Continuity & Run Tracking -> **REBUILD**

- **V1 Reality:** `AgentService` tracks `AgentRun` with a single mutable `summary` string, no `Session` or `Checkpoint` records, duplicate `ActionRun` records, and a crash-recovery query that ignores `running` runs on active tasks.
- **Why Rebuild:** Reliable Session Continuity requires explicit `Session` + `Checkpoint` + `ExecutionRun` boundaries, lease/heartbeat staleness detection, and structured handoff/resume bundles.
- **What to Adapt:** `src/shared/agentRunState.ts`'s declarative `STATUS_SEMANTICS` table + pure transition validator (`validateAgentRunTransition`) is an exemplary pattern to reuse for V2 `ExecutionRun` and `Session` state machines.

### 5. Git Integration & Shell Action Runner -> **REUSE / ADAPT**

- **V1 Reality:** `GitService.ts` (962 lines) and `actionRunner.ts` (221 lines) are the most security-hardened, well-tested (`tests/gitService.test.ts`, `tests/actionRunner.test.ts`) modules in V1.
- **Why Reuse / Adapt:**
  - `actionRunner.ts` requires **zero domain changes**—it can be reused directly (`REUSE`).
  - `GitService.ts` CLI execution, NUL/option-injection guards, `DETACHED_HEAD_LABEL` handling, monorepo subdir rebasing, and commit verification (`rev-parse --verify --end-of-options`) should be **ADAPTED** to read/write normalized V2 `Task` / `GitRef` / `TimelineEvent` repositories instead of `StoreRepository`.

### 6. UI Layer & Host Integration -> **ADAPT (Infra) / REBUILD (Views)**

- **What to Adapt:** `ModalShell.tsx` (focus trap, ref-counted scroll lock, topmost `Escape`), `ConfirmButton.tsx`, `ErrorBanner.tsx`, `useMcpHost.ts` generation/stale-board guard pattern, `useGitStatus.ts` sequence guard, and `src/ui/styles/tokens.css`.
- **What to Rebuild:** `App.tsx`, `useKanbanApp.ts` (and its split hooks), `CardModal` & tabs—because V2 introduces first-class **Memory** (theme explorer, schema-driven forms, approval/contradiction queue), **Timeline** (paginated project history), and **Session** (active session & checkpoint inspector), and replaces full-board `KanbanViewPayload` polling with targeted view queries.

### 7. Test Suite & Tooling -> **ADAPT + EXPAND**

- **What to Reuse/Adapt:** Keep Vitest + `@modelcontextprotocol/sdk` `InMemoryTransport` pattern (`tests/mcp.test.ts`), `launcher.test.ts`, `gitService.test.ts`, `actionRunner.test.ts`.
- **What to Add:**
  - DOM/React component & hook testing (`jsdom` + `@testing-library/react`).
  - GitHub Actions CI (`typecheck`, `test`, `build`).
  - Portable plugin bundle build (eliminating `node_modules` symlink in `install-plugin.mjs`).
