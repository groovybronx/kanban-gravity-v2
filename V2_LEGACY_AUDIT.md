# Kanban Gravity V2 — Legacy Audit (`groovybronx/kanban-gravity`)

> **Audit Scope & Basis:** Read-only inspection of `https://github.com/groovybronx/kanban-gravity` (`main` branch, commit SHA `1e386649f6025455674256865db8307ff6a6d25e`).  
> **Important Methodological Note:** All findings below distinguish between **verified code behavior** (observed directly in source files), **documented/claimed behavior** (from `AGENTS.md`, `CHANGELOG.md`, `docs/PRD.md`, skills), and **recommendations/inferences**. No existing V1 files were modified, and no local test execution was run against the remote repository (test coverage is assessed by reading the test files in `tests/*.test.ts`).

---

## 1. Existing Architecture

### 1.1 Application Entry Points

1. **Plugin Manifest & MCP Launchers:**
   - `plugin/plugin.json`: Declares plugin metadata (`name: "kanban-gravity"`, `version: "1.0.0"`, `logo: "assets/logo.svg"`, `suggestedPrompts`).
   - `plugin/mcp_config.json`: Launches the MCP server via `bash ${PLUGIN_ROOT}/bin/kanban-server --data-dir=${PLUGIN_DATA}`.
   - `plugin/bin/kanban-server`: Bash wrapper resolving `node` across `PATH` and common version-manager locations (`nvm`, `volta`, `asdf`, `fnm`, `/opt/homebrew/bin/node`, `/usr/local/bin/node`), enforcing `Node.js >= 22.13.0` (required for built-in `node:sqlite`), and `exec`-ing `dist/server/index.js` with forwarded CLI arguments.
2. **Server Entry Point (`src/server/index.ts`):**
   - Resolves `dataDir` from `--data-dir=...`, `--data_dir=...`, `--data-dir <val>`, `KANBAN_DATA_DIR`, or defaults to `<cwd>/.local-data`.
   - Instantiates `new SqliteRepository(dataDir)`.
   - Instantiates `createKanbanMcpServer({ store: sqliteRepo, resolveAppHtml: loadAppHtml })` from `src/server/mcp.ts`, where `loadAppHtml()` reads `KANBAN_APP_HTML` or `../ui/index.html` relative to `dist/server/index.js`.
   - Registers `SIGINT`/`SIGTERM` handlers to call `sqliteRepo.close()` and connects over `StdioServerTransport`.
3. **UI Entry Point (`src/ui/index.html`, `src/ui/main.tsx`, `src/ui/App.tsx`):**
   - `src/ui/main.tsx` mounts `<App />` into `#root` using `React 19` `createRoot`.
   - Compiled by Vite + `vite-plugin-singlefile` into a single self-contained HTML bundle (`dist/ui/index.html`) served by the MCP server as resource `ui://kanban-gravity/app.html` (`RESOURCE_MIME_TYPE`).

### 1.2 Runtime & Dependency Requirements

- **Runtime:** Node.js `>= 22.13.0` (`package.json` `engines.node`, enforced at startup by `plugin/bin/kanban-server`) due to `import { DatabaseSync } from "node:sqlite"`.
- **Package Manager & Language:** `pnpm` (`pnpm-lock.yaml`), ESM (`"type": "module"`), TypeScript `^5.7.3` (`strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `noUnusedLocals: true`, `noUnusedParameters: true`).
- **Production Dependencies (`package.json`):**
  - `@modelcontextprotocol/sdk` (`^1.25.0`)
  - `@modelcontextprotocol/ext-apps` (`^1.0.0`)
  - `zod` (`^3.24.0`)
  - `react` & `react-dom` (`^19.0.0`)
  - `lucide-react` (`^1.89.0`)
- **Dev Dependencies:** `vite` (`^6.1.0`), `vite-plugin-singlefile` (`^2.2.0`), `@vitejs/plugin-react` (`^4.3.4`), `vitest` (`^3.0.5`), `typescript` (`^5.7.3`), `@types/node`, `@types/react`, `@types/react-dom`.
- **Platform Constraint:** `kanban_pick_workspace` in `src/server/mcp/boardTools.ts` executes macOS-only `osascript` and throws on non-`darwin` platforms.

### 1.3 Module Structure

- `src/shared/` — Isomorphic Node + browser code:
  - `types.ts`: Zod schemas, validation constants/caps, and inferred TypeScript types (`Board`, `Column`, `Card`/`ProjectCard`, `Decision`, `Message`, `PendingInstruction`, `AgentRun`, `ActionRun`, `ActivityEvent`, `GitCommitLink`, `GitWorkspaceStatus`, `KanbanViewPayload`, V1 legacy schemas).
  - `agentRunState.ts`: `AGENT_RUN_STATUS_SEMANTICS`, transition table, and `validateAgentRunTransition()`.
  - `defaults.ts`: Column sorting, card order normalization, `inferColumnRole()`, `inferTaskStatusFromColumn()`, `STAGE_COLUMN_ALIASES`, `DONE_COLUMN_TOKENS`.
  - `knowledgeSearch.ts`: `searchBoardKnowledge()`, `scoreWeightedFields()`, `getDecisionGraphChain()`, `matchesCardQuery()`.
  - `notifications.ts`: `isActiveAgentRun()`, `isPendingInstruction()`, `isActiveTask()`, `getActiveTasks()`, `getActiveBlockedTasks()`, `getActiveBlockedRuns()`, `computeNotificationCounts()`.
  - `activity.ts`: `classifyActivityActor()`, `filterActivityEvents()`.
  - `template.ts`: `renderActionTemplate()` (`{{card.*}}`, `{{column.*}}`, `{{board.*}}`, `{{runId}}`), `formatCardId()`.
- `src/server/` — MCP server, persistence, services, and command runners:
  - `index.ts`, `mcp.ts`, `formatters.ts`, `seedDefaults.ts`, `actionRunner.ts`, `storageUtils.ts`.
  - `mcp/`: `registerTool.ts` + 6 domain tool registrars (`boardTools.ts`, `cardTools.ts`, `conversationTools.ts`, `knowledgeTools.ts`, `agentTools.ts`, `gitTools.ts`).
  - `repositories/`: `StoreRepository.ts` (interface), `SqliteRepository.ts` (sole runtime implementation).
  - `migrations/`: `jsonToSqlite.ts` (cold-start `boards.json` loading and post-`COMMIT` archival).
  - `services/`: `ActivityService.ts`, `BoardService.ts`, `CardService.ts`, `ConversationService.ts`, `KnowledgeService.ts`, `AgentService.ts`, `GitService.ts`, `cardDomainHelpers.ts`, `taskStageTransition.ts`.
- `src/ui/` — React 19 single-file UI:
  - `App.tsx`, `main.tsx`, `theme.ts`, `styles.css` + `styles/*.css`.
  - `hooks/`: `useKanbanApp.ts` (facade), `useMcpHost.ts`, `useBoardSync.ts`, `useCardActions.ts`, `useConversationsAndKnowledge.ts`, `useGitStatus.ts`, `useTaskFilters.ts`, `useDeadlineClock.ts`, `kanbanHookTypes.ts`.
  - `components/`: `OverviewTab.tsx`, `BoardTab.tsx`, `PipelineTab.tsx`, `IdeasNotesTab.tsx`, `KnowledgePanel.tsx`, `ConversationsTab.tsx`, `ActionsTab.tsx`, `ActivityTimelineTab.tsx`, `CardModal.tsx`, `card-modal/*` (8 files), `BoardModals.tsx`, `GlobalSearchModal.tsx`, `ModalShell.tsx`, `ConfirmButton.tsx`, `ErrorBanner.tsx`, `MessageList.tsx`, `InstructionRetryActions.tsx`, `StageActionButton.tsx`, `TaskFilterBar.tsx`, `CardItem.tsx`.
- `plugin/` — Manifest, MCP config, shell launcher, rules (`plugin/rules/AGENTS.md`), and skill (`plugin/skills/kanban-workflow/SKILL.md` + `references/{mcp-tools,playbooks,states-and-transitions}.md`).
- `scripts/` — `install-plugin.mjs`.
- `tests/` — 18 Vitest test files (`vitest.config.ts`, `environment: "node"`).

### 1.4 Storage Architecture

- **Engine:** Single SQLite file `<dataDir>/kanban.db` via Node's `DatabaseSync` (`node:sqlite`), configured with `PRAGMA busy_timeout = 5000`, `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA quick_check` on existing DBs (`src/server/repositories/SqliteRepository.ts`).
- **Concurrency & Serialization:** In-process Promise chain (`this.enqueue()`) serializes all reads and writes inside the Node process; transactions use `BEGIN IMMEDIATE` and `COMMIT`/`ROLLBACK`.
- **Critical Structural Coupling (`StoreRepository` Document-Store Pattern):**
  - Although stored across 11 SQLite tables + 1 FTS5 virtual table (`schema_version = 5`), `StoreRepository` exposes only `read(): Promise<KanbanStoreData>` and `update(mutator: (data: KanbanStoreData) => T)` (`src/server/repositories/StoreRepository.ts`).
  - On **every** read or mutation, `readStoreFromDb(db)` executes 10 full-table `SELECT *` queries (loading all boards and all child records into JS objects).
  - On **every** mutation that modifies a board (`JSON.stringify(board) !== prevJson`), `writeBoardToDb(db, board)` calls `BoardSchema.parse(board)`, then executes **`DELETE FROM <table> WHERE board_id = ?` across all 10 child tables and `boards`**, followed by **re-inserting every row of the board** (`columns`, `cards`, `card_links`, `messages`, `pending_instructions`, `decisions`, `agent_runs`, `action_history`, `activity_events`, `fts_entries`).
  - Consequences:
    1. **O(N) write amplification:** Appending 1 message or toggling 1 checklist item deletes and re-inserts up to 1,000 messages, 1,000 activity events, 500 runs, 500 instructions, and all cards/FTS rows.
    2. **Silent data capping:** Because the entire `Board` object is materialized in memory and passed over MCP (`KanbanViewPayload`), V1 enforces hard array caps (`MAX_MESSAGES = 1000`, `MAX_PENDING_INSTRUCTIONS = 500`, `MAX_AGENT_RUNS = 500`, `MAX_ACTION_HISTORY = 200`, `MAX_ACTIVITY_EVENTS = 1000`) and silently drops older records (`splice`/`unshift`+trim) to bound payload size.
    3. **Full-state MCP payloads:** 12 MCP tools return the entire `KanbanViewPayload` (`boards[]` summaries + full `board` object with all arrays).
- **Cold-Start Migration:** On initial startup when `kanban.db` has no `active_board_id` in `store_meta`, `loadJsonForSqliteMigration()` reads `boards.json` (v1 or v2), writes `.bak` files (`boards.v1.bak.json`, `boards.v2.bak.json`), imports into SQLite, runs `migrateSingleActiveAgentRunPerTask()`, commits, and archives `boards.json` to `boards.migrated.<timestamp>.json` (`src/server/migrations/jsonToSqlite.ts`, `src/server/storageUtils.ts`).

### 1.5 Domain Models & Application Services

- **Domain Models:** Defined as Zod schemas in `src/shared/types.ts` (detailed in Section 2).
- **Application Services (`src/server/services/`):**
  - `ActivityService`: Static/instance `appendEvent()` that mutates `board.activityEvents` in-memory (capped at 1,000). Not backed by its own SQLite queries.
  - `BoardService`: CRUD on `Board`, `saveColumns()`, and `getOverview()`. **Debt:** `BoardService` does not receive `ActivityService` in `src/server/mcp.ts` and never emits `ProjectCreated` (leaving `ActivityEventTypeSchema`'s `"ProjectCreated"` dead). Also `saveColumns()` checks `board.cards.filter((card) => !uniqueIds.has(card.columnId))` across **all** cards (including `idea`, `note`, and archived cards).
  - `CardService`: CRUD for `idea | note | task`, `moveCard()`, `deleteCard()`, `recordActionRun()`, `searchCards()`, `archiveCard()`, `linkCards()`, `convertIdeaToTasks()`.
  - `KnowledgeService`: `proposeDecision()`, `approveDecision()`, `rejectDecision()`, `supersedeDecision()`, `searchKnowledge()`, `buildContext()`.
  - `ConversationService`: `addMessage()`, `getConversation()`, `queueInstruction()`, `getPendingInstructions()`, `markSending()`, `markDelivered()`, `markDeliveryUnknown()`, `acknowledgeInstruction()`, `failInstruction()`.
  - `AgentService`: `startRunWithTransition()`, `updateRun()`, `completeRunWithTransition()`, `approveRun()`, `reportBlocker()`.
  - `GitService`: Read-only `execFile("git", ...)` inspection (`getWorkspaceStatus()`, `getHeadContextForPath()`) and transactional `linkGitToCard()`.
  - Shared domain helpers: `cardDomainHelpers.ts`, `taskStageTransition.ts`.

### 1.6 MCP Server & Tool Registration

- `src/server/mcp.ts` creates `McpServer({ name: "kanban-gravity", version: "1.0.0" }, { instructions: KANBAN_MCP_INSTRUCTIONS })`.
- Registers 1 MCP App UI resource (`ui://kanban-gravity/app.html`) via `@modelcontextprotocol/ext-apps/server`.
- Registers **42 tools** across 6 modules (`src/server/mcp/*.ts`) using `registerAppTool`:
  - **26 tools** with `_meta.ui.visibility = ["model", "app"]` (callable by both AI models and the React UI).
  - **16 tools** with `_meta.ui.visibility = ["app"]` (UI-only via `app.callServerTool`, though technically still callable by any MCP client that ignores `_meta.ui.visibility` unless enforced at host level—there is **no server-side caller enforcement**!).
- All errors are caught by `withErrorHandling()` in `src/server/mcp/registerTool.ts` and formatted as `{ isError: true, content: [{ type: "text", text: "Error [<code>]: <message>" }] }`.

### 1.7 UI Architecture

- Single-page React 19 app (`src/ui/App.tsx`) running inside an `@modelcontextprotocol/ext-apps` host iframe (`useApp`, `useHostStyles`).
- **Host Transport Coupling:**
  - Uses standard ext-apps APIs (`app.callServerTool`, `app.updateModelContext`, `app.sendMessage`) AND Antigravity-proprietary extensions (`ui/message` with `_meta: { "com.google.antigravity/message": { target: "new" } }` and `com.google.antigravity/toggle-aux-pane` for `fileView`).
  - **No push/subscription from server:** UI refreshes only on initial connect (150 ms timer), window `focus`/`visibilitychange` (`useBoardSync.ts`), or `ontoolresult` callback when the host executes a model tool call.
  - **UI-driven instruction delivery (`useConversationsAndKnowledge.ts`):** When a user sends a message or instruction in the UI, the browser UI orchestrates a 3-step distributed protocol (`instruction_mark_sending` -> `app.updateModelContext` + `app.sendMessage` -> `instruction_mark_delivered` / `instruction_mark_delivery_unknown` / `instruction_fail`).
- **Navigation & Views:**
  - Primary tabs: `Overview`, `Board` (sub-modes `Lanes` / `List`), `Ideas & Notes` (sub-views `Inbox`, `All`, `Ideas`, `Notes`, `Knowledge & Decisions`), `Conversations` (threads + instruction queue).
  - Secondary header views: `Actions` (column/action editor), `Activity` (timeline events + `actionHistory`).
  - Global modals: `CardModal` (tabs `Details`, `Context & Git`, `Discussion & Runs`), `NewCardModal`, `BoardSettingsModal`, `GlobalSearchModal`.

### 1.8 Git Integration

- Implemented in `src/server/services/GitService.ts` and `src/server/mcp/gitTools.ts`.
- Uses `execFile("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=<null>", ...])` with sanitized env (`buildSafeEnv`), 5 s timeout, and 512 KiB output cap.
- Validates workspace directory and `git rev-parse --show-toplevel`, handles monorepo subdirectories via `rebaseRepoPathToSubdir()`, parses `git status --porcelain=v1 -b -z`, verifies commit SHAs via `git rev-parse --verify --end-of-options <sha>^{commit}` and `git log -1`.
- **Two-phase optimistic concurrency:** Reads board -> runs Git CLI outside lock -> enters `repo.updateIfChanged` -> checks `board.workspacePath` unchanged -> updates `card.gitBranch`, `card.gitCommits`, `card.linkedFiles`, and optionally `run.gitBranch`, `run.gitCommitSha`, `run.touchedFiles`.

### 1.9 Agent Integration

- **Prompt & Rule Layer:**
  - `KANBAN_MCP_INSTRUCTIONS` in `src/server/mcp.ts` (server-level MCP instructions).
  - `plugin/rules/AGENTS.md` (always-on agent rules installed into Antigravity).
  - `plugin/skills/kanban-workflow/SKILL.md` + 3 reference docs (`mcp-tools.md`, `playbooks.md`, `states-and-transitions.md`).
- **UI -> Agent Dispatch:**
  - Stage prompt buttons (`useCardActions.ts`) create a `queued` `AgentRun` (for tasks), render `promptTemplate` with `{{runId}}`, send via `app.sendMessage` / `ui/message(target: "new")` / `app.updateModelContext` (or copy to clipboard in global view when `capabilities.canMessage` is false), and record a separate `ActionRun`.
  - Conversation / instruction dispatch (`useConversationsAndKnowledge.ts`) formats `[Kanban Gravity Instruction <id>]` with up to 5 approved decisions and `instruction_acknowledge(...)` reminder.

### 1.10 Existing Tests & Gaps

- **18 test files in `tests/`:**
  - `acceptance.test.ts` (scenarios A–I), `releaseIntegration.test.ts` (scenarios A–F), `mcp.test.ts`, `sqliteRepository.test.ts`, `ftsSearchAndPerf.test.ts`, `services.test.ts`, `store.test.ts`, `knowledge.test.ts`, `gitService.test.ts`, `actionRunner.test.ts`, `activityAndNotifications.test.ts`, `agentRunStateMachine.test.ts`, `agentRunConcurrency.test.ts`, `instructionDelivery.test.ts`, `pendingInstructionBackoff.test.ts`, `pipelineRoles.test.ts`, `template.test.ts`, `launcher.test.ts`, `uiReliabilityAndAccessibility.test.ts`, `uiStateRaces.test.ts`.
- **Verified Testing Gaps:**
  1. **Zero real React DOM / component rendering tests:** `vitest.config.ts` runs exclusively in `environment: "node"`. `uiReliabilityAndAccessibility.test.ts` and `uiStateRaces.test.ts` only test extracted pure helper functions using mocked DOM/tool stubs. No React hooks (`useMcpHost`, `useBoardSync`, `useCardActions`, `useConversationsAndKnowledge`, `useGitStatus`) or JSX components (`App`, `CardModal`, `BoardTab`, `KnowledgePanel`, etc.) are ever mounted or rendered in tests.
  2. **Zero Playwright / E2E browser tests** against an ext-apps iframe host.
  3. **No CI/CD pipeline:** `.github/workflows/` does not exist in the repository.
  4. **Mismatch in test fixtures:** `tests/uiReliabilityAndAccessibility.test.ts` and `tests/uiStateRaces.test.ts` pass `conversations: []` in mock boards (silently stripped by Zod `BoardSchema`), and `tests/ftsSearchAndPerf.test.ts` passes `(repo, activity)` to `new BoardService(repo, activity)` even though `BoardService`'s constructor only accepts `(repo)`.
  5. **Untested `AgentRun` crash recovery on active tasks:** No test verifies what happens when the MCP server restarts while an `AgentRun` is `running` on an active, unarchived task (because `recoverInterruptedOperations` actually misses that case—see Section 4).

### 1.11 Build & Release Processes

- `pnpm typecheck` (`tsc -p tsconfig.server.json --noEmit && tsc -p tsconfig.ui.json --noEmit`).
- `pnpm build` (`vite build` -> `dist/ui/index.html` single-file bundle; `tsc -p tsconfig.server.json` -> `dist/server/`).
- `pnpm run install:plugin` (`scripts/install-plugin.mjs`) copies `plugin/`, `dist/`, and `package.json` to `~/.gemini/config/plugins/kanban-gravity`, `chmod 755` on `bin/kanban-server`, and **symlinks `node_modules` back to the source checkout**.
- **Technical Debt in Release:** No GitHub Actions release workflow, no tarball/bundled dependency packaging (relies on symlink to source `node_modules`), and no automated version sync check (`package.json` vs `plugin/plugin.json` vs `src/server/mcp.ts` vs `src/ui/hooks/useMcpHost.ts`).

---

## 2. Existing Data Model Audit

### 2.1 Complete Entity & Table Inventory

| V1 Entity                                  | SQLite Table(s)                                                                                        | Ownership             | Relationships                                                                                                                                                                                                                                                              | API (MCP) Exposure                                                                                                                                                                               | UI Exposure                                                                                 | V2 Disposition                                                                                                                                     |
| :----------------------------------------- | :----------------------------------------------------------------------------------------------------- | :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Store Meta**                             | `store_meta (key, value)`                                                                              | Repository infra      | Holds `schema_version` (`5`), `active_board_id`                                                                                                                                                                                                                            | Indirect (`boardId` default)                                                                                                                                                                     | `activeBoardId` in `KanbanViewPayload`                                                      | **ADAPT** (keep schema versioning + workspace/app prefs; move active project selection to client/session)                                          |
| **Board (Project)**                        | `boards`                                                                                               | `BoardService`        | 1:N with all child tables (`ON DELETE CASCADE`)                                                                                                                                                                                                                            | `open_kanban`, `kanban_list_boards`, `kanban_get_board`, `project_get_overview`, `kanban_create_board`_, `kanban_update_board`_, `kanban_delete_board`*                                          | Header board selector, `BoardSettingsModal`, `OverviewTab`                                  | **REDESIGN** (separate **Project** identity/workspace from **Board/Workflow** configuration; implement `status: active\|archived`)                 |
| **Column**                                 | `columns`                                                                                              | `BoardService`        | Belongs to `boards`; referenced loosely by `cards.column_id` (no FK)                                                                                                                                                                                                       | Via `kanban_get_board`, `project_get_overview`, `kanban_save_columns`*                                                                                                                           | `BoardTab`, `PipelineTab`, `ActionsTab`, `CardModal`                                        | **ADAPT** (belongs to Workflow/Board config; remove coupling to non-task Ideas/Notes)                                                              |
| **Card (Polymorphic: Task / Idea / Note)** | `cards` + `card_links`                                                                                 | `CardService`         | `board_id` FK; `card_links` self-referential M:N (`source_card_id`, `target_card_id`); loosely referenced by `messages.card_id`, `agent_runs.task_id`, `pending_instructions.task_id`, `action_history.card_id`, `activity_events.card_id` (none have SQL FKs to `cards`!) | `kanban_create_card`, `kanban_update_card`, `kanban_move_card`, `kanban_delete_card`*, `card_get`, `card_search`, `card_archive`, `card_link`, `card_convert`                                    | `BoardTab`, `PipelineTab`, `IdeasNotesTab`, `CardModal`, `GlobalSearchModal`, `OverviewTab` | **SPLIT / REDESIGN** into 3 distinct domain entities: **Task**, **Idea**, and **MemoryEntry** (absorbing Notes & Knowledge)                        |
| **Decision**                               | `decisions`                                                                                            | `KnowledgeService`    | `board_id` FK; self-link `superseded_by_id` (no FK)                                                                                                                                                                                                                        | `project_get_context`, `knowledge_search`, `knowledge_propose_decision`, `knowledge_approve_decision`_, `knowledge_reject_decision`_, `knowledge_supersede_decision`*                            | `KnowledgePanel`, `GlobalSearchModal`, attention bar                                        | **MERGE & REDESIGN** into **MemoryEntry** (with theme schemas, version history, provenance, approval workflow)                                     |
| **Message**                                | `messages`                                                                                             | `ConversationService` | `board_id` FK; optional `card_id` (no FK); grouped by virtual string `conversation_id`                                                                                                                                                                                     | `conversation_add_message`, `conversation_get`, `project_get_context`, `knowledge_search`                                                                                                        | `ConversationsTab`, `CardConversationSection`, `GlobalSearchModal`                          | **ADAPT** (introduce explicit `Conversation` entity; remove 1,000-message cap; unify thread addressing)                                            |
| **PendingInstruction**                     | `pending_instructions`                                                                                 | `ConversationService` | `board_id` FK; optional `task_id` & `conversation_id` (no FK)                                                                                                                                                                                                              | `instruction_queue`, `instruction_get_pending`, `instruction_acknowledge`, `instruction_mark_sending`_, `instruction_mark_delivered`_, `instruction_mark_delivery_unknown`_, `instruction_fail`_ | `ConversationsTab`, `CardConversationSection`, attention bar                                | **REDESIGN** (separate durable **Dispatch/Handoff** queue from domain `Message`; keep state machine & `delivery_unknown` safety)                   |
| **AgentRun**                               | `agent_runs`                                                                                           | `AgentService`        | `board_id` FK; `task_id` (no SQL FK, partial unique index `idx_agent_runs_one_active_per_task`); optional `agent_session_id`, `conversation_id`                                                                                                                            | `agent_start_run`, `agent_update_run`, `agent_complete_run`, `agent_report_blocker`, `agent_approve_run`*                                                                                        | `OverviewTab`, `CardAgentRunsSection`, `CardItem`, `PipelineTab`, attention bar             | **REDESIGN** into **AgentSession** + **ExecutionRun** + **SessionCheckpoint**                                                                      |
| **ActionRun**                              | `action_history`                                                                                       | `CardService`         | `board_id` FK; `card_id`, `column_id`, `conversation_id` (no FK)                                                                                                                                                                                                           | `kanban_record_action_run`_, `kanban_run_shell_action`_                                                                                                                                          | `ActivityTimelineTab` ("Action runs"), `CardActionHistorySection`                           | **MERGE / REDESIGN** (shell executions -> `ToolExecution` / `TimelineEvent`; agent prompt dispatches -> unified `ExecutionRun` / `DispatchRecord`) |
| **ActivityEvent**                          | `activity_events`                                                                                      | `ActivityService`     | `board_id` FK; optional `card_id` (no FK)                                                                                                                                                                                                                                  | Read via `project_get_overview`, `project_get_context`, `kanban_get_board` (no dedicated query/write MCP tool!)                                                                                  | `ActivityTimelineTab`, `OverviewTab`                                                        | **REBUILD** as **TimelineEvent** (append-only, un-capped, queryable via MCP, distinguishes significant events vs low-level audit logs)             |
| **FTS Index**                              | `fts_entries` (FTS5 virtual)                                                                           | `SqliteRepository`    | `entity_type`, `entity_id`, `board_id`                                                                                                                                                                                                                                     | **None** (never queried at runtime!)                                                                                                                                                             | **None**                                                                                    | **REBUILD** (make FTS5 active & incremental for Memory, Tasks, Ideas, Timeline, Conversations)                                                     |
| **Git References**                         | Embedded on `cards` (`git_branch`, `git_commits_json`) & `agent_runs` (`git_branch`, `git_commit_sha`) | `GitService`          | Derived from `board.workspace_path`                                                                                                                                                                                                                                        | `git_get_status`, `git_link_card`                                                                                                                                                                | `CardGitSection`, `CardAgentRunsSection`                                                    | **ADAPT** (extract normalized `git_links` / `commit_refs` rather than JSON blobs on cards, keep read-only `GitService`)                            |

_\* Marked tools have `visibility: ["app"]`._

### 2.2 Detailed Field & Lifecycle Gaps Observed

1. **Polymorphic `cards` Schema Debt (`src/shared/types.ts` lines 163–204):**
   - A single `CardSchema` carries 32 fields across 3 entity types:
     - Common: `id`, `type`, `columnId`, `order`, `title`, `description`, `priority`, `tags`, `category`, `linkedCardIds`, `linkedFiles`, `checklist`, `notes`, `createdAt`, `updatedAt`, `archivedAt`.
     - Idea-only: `ideaStatus` (`inbox | exploring | planned | converted | archived`), `explorationNotes`.
     - Note-only: `noteStatus` (`active | archived`), `pinned`, `favorite`.
     - Task-only: `taskStatus` (`todo | preparing | in_progress | review | done`), `blocked`, `blockerReason`, `dueDate`, `acceptanceCriteria`, `assignee`, `gitBranch`, `gitCommits`.
   - **Verified Coupling Bugs:**
     - `CardService.createCard()` assigns `columnId` (e.g. `"backlog"`) and `taskStatus` even to `idea` and `note` cards.
     - `BoardService.saveColumns()` rejects removing a column if _any_ card—even an archived `idea` or `note`—still holds that `columnId`.
     - `dueDate` exists in Zod (`CardSchema`), SQLite (`due_date`), and `formatters.ts`, yet **neither `CardService` (`createCard`/`updateCardWithView`), nor `cardTools.ts`, nor `CardModal` (`CardMetadataForm.tsx`) sets or displays `dueDate`**.
     - `category`, `acceptanceCriteria`, `assignee`, and `linkedCardIds` exist on `CardSchema` and partially in `CardService`, but `kanban_create_card` and `kanban_update_card` omit `category`, `acceptanceCriteria`, `assignee`, `dueDate`, and `linkedCardIds` from their MCP `inputSchema`s.
     - `Board.status` (`active | archived`) exists in `BoardSchema` and `boards.status`, but no service or UI ever sets or filters archived boards.
2. **Pinned / Favorite / Archived States:**
   - `pinned` and `favorite` are booleans on `CardSchema`, only editable in `CardMetadataForm` when `card.type !== "task"`, and treated identically (`c.pinned || c.favorite`) in `KnowledgeService.buildContext` and `KnowledgePanel`—leaving `favorite` semantically redundant with `pinned` for knowledge injection.
   - `archivedAt` is a soft-delete timestamp on `cards`; `card_archive` sets `archivedAt` and syncs `ideaStatus = "archived"` or `noteStatus = "archived"`, while `taskStatus` has no `"archived"` state (so archived tasks keep their last `taskStatus`).
   - `decisions` and `boards` have no `archivedAt`; decisions use `status: "rejected" | "superseded"` instead.
3. **Missing Foreign Keys & Dangling References:**
   - Only `columns`, `cards`, `card_links`, and board-child `board_id` have SQL foreign keys.
   - `messages.card_id`, `pending_instructions.task_id`, `agent_runs.task_id`, `action_history.card_id`, `activity_events.card_id`, and `decisions.superseded_by_id` have **no SQL foreign keys**, allowing orphaned references whenever `kanban_delete_card` or array truncation occurs (explicitly worked around in `GlobalSearchModal.tsx` with `"deleted card"` and `ActivityTimelineTab.tsx` with `"(deleted)"`).

---

## 3. Memory Architecture Audit

### 3.1 Current Mechanisms Inspected

1. **Knowledge Storage:** Split awkwardly between:
   - **`decisions` table (`Decision`):** Flat records with `title`, `description`, `rationale`, `category` (`goals | requirements | constraints | architecture | conventions | null`), `status` (`proposed | approved | rejected | superseded`), `proposedBy`, `approvedBy`, `supersededById`, `tags`.
   - **`cards` with `type: "note"` (`ProjectCard`):** Unstructured `title`, `description`, `notes`, `tags`, `category`, `pinned`, `favorite`. No approval gate (agents can create and pin notes directly via `kanban_create_card` + `kanban_update_card`).
   - **`cards` with `type: "idea"`:** `explorationNotes` not included in `project_get_context` unless linked to `activeTask`.
   - **`messages`:** Ephemeral conversational context capped at 1,000 per board.
2. **Search & Indexing:**
   - `src/shared/knowledgeSearch.ts` (`searchBoardKnowledge`): In-memory substring tokenization (`tokenizeKnowledgeQuery`), weighted field scoring (`tags: 5`, `title: 4`, `id: 4`, `category: 3`, `description: 2`, `rationale: 2`, `notes: 1.5`, `explorationNotes: 1`), +2 coverage bonus. Used by `KnowledgeService.searchKnowledge()` and `GlobalSearchModal.tsx`.
   - `fts_entries` FTS5 table in `SqliteRepository.ts`: Indexed on every board write (`rebuildFtsIndexFromDb` in migration v5, `insertFts` in `writeBoardToDb`), **but `repo.searchFts()` has zero production callers**—it is only called by unit tests (`tests/sqliteRepository.test.ts`, `tests/ftsSearchAndPerf.test.ts`)!
   - `CardService.searchCards()`: Separate ad-hoc substring `includes()` filter duplicating search logic.
3. **Context Assembly (`KnowledgeService.buildContext`):**
   - Loads full store, picks `activeTask` (if `taskId`), scores `linkedCards` (+20 boost), `pinnedNotes` (top 10), `approvedDecisions` (top 15), adds `pendingInstructions`, `activeAgentRuns`, `recentMessages` (last 12), `recentActivity` (top 15).
   - Approximates tokens as `Math.ceil(JSON.stringify(value).length / 4)` and greedily packs within `tokenBudget`.
   - **Limitations:** `project` + `activeTask` + `pendingInstructions` are pushed unconditionally before checking `tokenBudget` (so a large `pendingInstructions` list can blow past `tokenBudget`); `linkedCards` includes linked tasks/ideas even if irrelevant; `recentActivity` is fetched only as raw `ActivityEvent` JSON; no semantic/theme-based retrieval.
4. **Update, Approval & Provenance Mechanisms:**
   - **Approval asymmetry:** `knowledge_propose_decision` enforces `status: "proposed"`, `approvedBy: null`, and approval/rejection/superseding are `["app"]`-only tools (`knowledge_approve_decision`, `knowledge_reject_decision`, `knowledge_supersede_decision`). Meanwhile, `note` cards (which are injected into `project_get_context` as `pinnedNotes`) have **no approval gate**—an agent can bypass decision review by creating a pinned note!
   - **No edit/correct/enrich on Decisions:** Once proposed or approved, a `Decision` has **no update tool or UI edit form**. To change anything, a human must propose a new decision, approve it, and manually link `supersededById`.
   - **Minimal Provenance:** `Decision` stores only `proposedBy` (free string, default `"agent"`) and `approvedBy` (string). It does **not** record `taskId`, `runId`, `sessionId`, `conversationId`, `messageId`, `gitCommitSha`, or `linkedFiles`.

### 3.2 Readiness Assessment for Dynamic Structured Memory

| V2 Memory Requirement                  | V1 Support         | Assessment & Gap Analysis                                                                                                                                                                                                                                                                        |
| :------------------------------------- | :----------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Theme-specific schemas**             | **No**             | Only a fixed 5-value enum `KnowledgeCategorySchema` (`goals`, `requirements`, `constraints`, `architecture`, `conventions`) on flat `Decision` text fields. No typed payload schemas per theme.                                                                                                  |
| **Schema validation & versioning**     | **No**             | `DecisionSchema` has no `schemaId` or `schemaVersion`; `payload` is flat `description` + `rationale`.                                                                                                                                                                                            |
| **Structured memory entries**          | **Partial**        | `Decision` has `title`/`description`/`rationale`/`tags`, `Note` has free text. No structured attributes (e.g., `scope`, `invariants`, `tradeoffs`, `components`, `constraints`, `effectiveFrom`).                                                                                                |
| **Create, enrich, correct, deprecate** | **Partial / Weak** | Create exists (`proposeDecision` / `createCard(note)`). **Enrich** and **correct** do not exist on `Decision` (immutable after creation except status). **Deprecate** exists only via `supersedeDecision` (requires an already-approved replacement) or `rejectDecision` (only from `proposed`). |
| **Duplicate detection**                | **No**             | Relies purely on agent prompt discipline ("search first via `knowledge_search`"). No server-side similarity, canonical key, or deduplication check.                                                                                                                                              |
| **Contradiction detection**            | **No**             | No structural conflict checks (e.g., matching theme + subject/key or incompatible assertions across active entries).                                                                                                                                                                             |
| **Provenance tracking**                | **Minimal**        | Only `proposedBy` and `approvedBy` strings on `Decision`. No link to `taskId`, `runId`, `sessionId`, `messageId`, `files`, or `commits`.                                                                                                                                                         |
| **Version history**                    | **Partial**        | Only linear/DAG replacement via `Decision.supersededById` (no field-level revision log or edit history; `renderDecisionDiff` in `KnowledgePanel.tsx` only diffs two separate decision IDs).                                                                                                      |
| **Targeted retrieval**                 | **Weak**           | Substring-only `searchBoardKnowledge` + tag/category match in `buildContext`. Dead `fts_entries`. No theme/facet filtering, no canonical-key lookup, no importance/recency decay tuning.                                                                                                         |
| **Human approval where necessary**     | **Partial**        | Enforced for `Decision` via `["app"]`-only tools (though only via MCP metadata, not cryptographic/session auth), **bypassed** by `pinned` Notes, and no policy distinguishing minor factual enrichments vs breaking architectural changes.                                                       |

**Conclusion:** V1's memory architecture **cannot** support dynamic structured memory through incremental patching. Only `searchBoardKnowledge`'s weighted scoring concept, `getDecisionGraphChain()`'s cycle-safe lineage traversal, and the `proposed -> approved` HITL state concept are worth carrying forward conceptually.

---

## 4. Agent Continuity Audit

### 4.1 Current Execution & Session Lifecycle

1. **How an agent starts work:**
   - Either **UI-dispatched** (stage button creates a `queued` `AgentRun` and injects `(Run: run-...)` into prompt, OR user sends instruction in `ConversationsTab`/`CardModal` with `instruction_acknowledge(...)`) or **chat-initiated** (agent calls `project_get_context` + `agent_start_run`).
   - `AgentService.startRunWithTransition()` checks `findActiveTaskOrThrow`, resolves Git HEAD, deduplicates against active runs (`idx_agent_runs_one_active_per_task` enforces max 1 `queued | running | blocked` run per `(board_id, task_id)`), and optionally advances the task column to `role: "active"` (unless `autoAdvance: false` or `status: "queued"`).
2. **How it receives project context:**
   - Calls `project_get_context({ boardId?, taskId?, tokenBudget? })` and optionally `instruction_get_pending` / `project_get_overview`.
   - When UI dispatches an instruction, `buildInstructionDispatchPrompt()` in `useConversationsAndKnowledge.ts` inlines up to 5 approved decisions into the prompt text and calls `app.updateModelContext` + `app.sendMessage`.
3. **How tasks are associated with executions:**
   - `AgentRun.taskId` links to `Card.id` (type `"task"` only).
   - `ActionRun.cardId` links UI button triggers to `action_history` (completely separate table/ID from `agent_runs`).
   - `AgentRun.agentSessionId` and `AgentRun.conversationId` exist as optional strings, **but the UI never populates `agentSessionId`**, and `conversationId` is only captured on `ui/message(target: "new")` inside `ActionRun`, not propagated to the `queued` `AgentRun`!
4. **How progress is recorded & persisted:**
   - `agent_update_run` overwrites `run.summary` (single string, max 5,000 chars), replaces `run.touchedFiles` (if passed—not merged!), updates `gitBranch`/`gitCommitSha`, syncs `touchedFiles` to `card.linkedFiles`, and persists via full-board `SqliteRepository.update()`.
   - Checklist progress is updated separately via `kanban_update_card` (requiring manual read-then-replace of the entire `checklist` array).
5. **How interruptions, crashes, failures, and retries are handled:**
   - **Explicit block:** `agent_report_blocker` or `agent_update_run(status: "blocked")` sets `run.status = "blocked"`, `card.blocked = true`. Unblocking the card (`kanban_update_card({ blocked: false })`) automatically transitions `blocked` runs back to `queued`.
   - **Startup crash recovery (`SqliteRepository.recoverInterruptedOperations`, lines 706–845):**
     - Recovers `pending_instructions` stuck in `sending` older than `SENDING_RECOVERY_LEASE_MS` (5 min) -> transitions to `delivery_unknown`.
     - **Verified Bug / Gap:** For `agent_runs`, the SQL query is:

       ```sql
       SELECT ar.board_id, ar.id, ar.task_id
       FROM agent_runs ar
       LEFT JOIN cards c ON c.board_id = ar.board_id AND c.id = ar.task_id
       WHERE ar.status IN ('queued', 'running')
         AND (c.id IS NULL OR c.type != 'task' OR c.archived_at IS NOT NULL)
       ```

       Contrary to `AGENTS.md` / `CHANGELOG.md` claims, **this does NOT recover `running` runs whose task still exists and is active**! If the MCP server or agent process crashes mid-run on a valid task, the `AgentRun` stays `running` indefinitely across restarts, causing subsequent `agent_start_run` (without `runId`) to return `alreadyActive: true` without advancing/restarting until a human notices the 30-minute `"Stale"` badge in `OverviewTab` and manually cancels it.
   - **Checkpoints & Resume:** **Do not exist.** There is no `Session` entity, no `Checkpoint` entity, no structured record of what was verified, what remains, what files changed per step, or what assumptions/files invalidate the checkpoint. An agent resuming after context compaction or session restart only sees the last overwritten `run.summary`, `card.notes`, and `recentMessages`.
   - **Failure & Retry:** `agent_complete_run(status: "failed")` is terminal for that `AgentRun`. Retrying requires starting a brand-new `AgentRun` with no parent/attempt link (`parentRunId` / `attemptOfRunId` does not exist). `PendingInstruction` retries are managed purely client-side in `ConversationsTab`/`CardConversationSection` (capped exponential backoff `30s..15m` via `nextRetryAt`), with **no background timer/scheduler**—retries only happen when a human clicks Retry in the UI.

### 4.2 Minimum Architecture Needed for Reliable Session Continuity

1. **First-class `Session` entity** (`id`, `projectId`, `agentIdentity`, `externalConversationId`, `status: active | paused | completed | abandoned`, `startedAt`, `lastHeartbeatAt`, `endedAt`, `activeTaskId`).
2. **First-class `Checkpoint` entity** (append-only per session/task/run: `id`, `sessionId`, `taskId`, `runId`, `summary`, `workCompleted`, `nextSafeAction`, `openQuestions[]`, `verifiedChecks[]`, `touchedFiles[]`, `gitBranch`, `gitHeadSha`, `staleIfFiles[]`, `createdAt`).
3. **Structured Handoff / Resume API:** `session_start`, `session_checkpoint`, `session_get_resume_context`, `session_end` so a new session detects stale checkpoints (comparing `gitHeadSha` or `staleIfFiles` mtimes/hashes) before trusting prior state.
4. **Heartbeats / Lease Expiry on `ExecutionRun`:** Server startup + lease timeout automatically transition stale `running` runs (even on valid active tasks) to `interrupted` / `paused_needs_resume` instead of leaving zombie `running` locks.

---

## 5. MCP Contract Audit

### 5.1 Complete Inventory of All 42 Current Tools

#### Group A: Board & Project (9 tools: 4 Model, 5 App-only)

| Tool                    | Visibility        | Required Args | Key Optional Args                                     | Output                      | Side Effects & Dependencies                                                                 |
| :---------------------- | :---------------- | :------------ | :---------------------------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------ |
| `open_kanban`           | `["model","app"]` | —             | `boardId`                                             | `KanbanViewPayload` + text  | Read-only; declares `aux_pane` & `global` entrypoints                                       |
| `kanban_list_boards`    | `["model","app"]` | —             | —                                                     | `{ activeBoardId, boards }` | Read-only                                                                                   |
| `kanban_get_board`      | `["model","app"]` | —             | `boardId`                                             | `KanbanViewPayload` + text  | Read-only; **heavy full-board dump**                                                        |
| `project_get_overview`  | `["model","app"]` | —             | `boardId`                                             | Overview JSON + summary     | Read-only; counts + pipeline + runs + recentActivity(10)                                    |
| `kanban_create_board`   | `["app"]`         | `name`        | `description`, `workspacePath`, `keyPrefix`, `preset` | `KanbanViewPayload`         | Mutates `boards`, sets `activeBoardId` (no `ProjectCreated` event!)                         |
| `kanban_update_board`   | `["app"]`         | `boardId`     | `name`, `description`, `workspacePath`, `keyPrefix`   | `KanbanViewPayload`         | Mutates `boards`                                                                            |
| `kanban_delete_board`   | `["app"]`         | `boardId`     | —                                                     | `KanbanViewPayload`         | Hard-deletes board & all child rows (`LAST_BOARD` guard)                                    |
| `kanban_save_columns`   | `["app"]`         | `columns`     | `boardId`                                             | `KanbanViewPayload`         | Replaces columns; fails if any card (even archived/idea/note) references removed `columnId` |
| `kanban_pick_workspace` | `["app"]`         | —             | —                                                     | `{ path, cancelled }`       | Runs macOS `osascript`; fails on Linux/Windows                                              |

#### Group B: Cards (11 tools: 8 Model, 3 App-only)

| Tool                       | Visibility        | Required Args                                                                         | Key Optional Args                                                                                                                                                                                                     | Output                          | Side Effects & Dependencies                                                                                                                |
| :------------------------- | :---------------- | :------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------- |
| `kanban_create_card`       | `["model","app"]` | `title`                                                                               | `boardId`, `columnId`, `type`, `description`, `priority`, `tags`, `linkedFiles`, `checklist`, `notes`                                                                                                                 | `KanbanViewPayload`             | Allocates `<prefix>-<n>`; writes `CardCreated`; **sets `columnId` even on ideas/notes**; omits `category`, `acceptanceCriteria`, `dueDate` |
| `kanban_move_card`         | `["model","app"]` | `cardId`, `targetColumnId`                                                            | `boardId`, `targetOrder`, `actor`                                                                                                                                                                                     | `KanbanViewPayload`             | Active `task` only; reorders column, infers `taskStatus`, writes `TaskMoved`                                                               |
| `kanban_update_card`       | `["model","app"]` | `cardId`                                                                              | `boardId`, `title`, `description`, `priority`, `tags`, `linkedFiles`, `checklist`, `notes`, `ideaStatus`, `explorationNotes`, `noteStatus`, `pinned`, `favorite`, `taskStatus`, `blocked`, `blockerReason`, `restore` | `KanbanViewPayload`             | **Full array replacement** on `tags`/`linkedFiles`/`checklist`; `blocked:false` re-queues blocked runs; writes `CardUpdated`               |
| `kanban_delete_card`       | `["app"]`         | `cardId`                                                                              | `boardId`                                                                                                                                                                                                             | `KanbanViewPayload`             | Hard-deletes card & cleans `linkedCardIds`; leaves orphan `cardId` in messages/activity/history                                            |
| `kanban_record_action_run` | `["app"]`         | `cardId`, `columnId`, `columnTitle`, `actionKind`, `actionLabel`, `status`, `summary` | `boardId`, `output`, `exitCode`, `conversationId`                                                                                                                                                                     | `KanbanViewPayload`             | Appends `action_history`, mutates `ideaStatus`/`taskStatus`/card `blocked`, writes `CardUpdated`                                           |
| `kanban_run_shell_action`  | `["app"]`         | `cardId`                                                                              | `boardId`                                                                                                                                                                                                             | `KanbanViewPayload` + `lastRun` | Executes `/bin/sh -c` in `workspacePath` via `actionRunner.ts`, records `ActionRun`                                                        |
| `card_get`                 | `["model","app"]` | `cardId`                                                                              | `boardId`                                                                                                                                                                                                             | `{ boardId, card }`             | Read-only                                                                                                                                  |
| `card_search`              | `["model","app"]` | —                                                                                     | `boardId`, `type`, `query`, `tags`, `category`, `includeArchived`, `pinnedOnly`, `blockedOnly`                                                                                                                        | `{ count, cards }`              | Read-only; substring scan (ignores FTS5)                                                                                                   |
| `card_archive`             | `["model","app"]` | `cardId`                                                                              | `boardId`, `actor`                                                                                                                                                                                                    | `{ card }`                      | Sets `archivedAt`, updates `ideaStatus`/`noteStatus`, writes `CardArchived`                                                                |
| `card_link`                | `["model","app"]` | `sourceCardId`, `targetCardId`                                                        | `boardId`                                                                                                                                                                                                             | `{ source, target }`            | Bidirectional `linkedCardIds` mutation                                                                                                     |
| `card_convert`             | `["model","app"]` | `ideaId`, `tasks`                                                                     | `boardId`, `actor`                                                                                                                                                                                                    | `{ idea, tasks }`               | Unarchived `idea` only; creates tasks, sets `ideaStatus='converted'`, links cards, writes `CardConverted`                                  |

#### Group C: Conversations & Instructions (9 tools: 5 Model, 4 App-only)

| Tool                                | Visibility        | Required Args            | Key Optional Args                                               | Output                    | Side Effects & Dependencies                                 |
| :---------------------------------- | :---------------- | :----------------------- | :-------------------------------------------------------------- | :------------------------ | :---------------------------------------------------------- |
| `conversation_add_message`          | `["model","app"]` | `content`                | `boardId`, `cardId`, `conversationId`, `authorType`, `metadata` | `{ message }`             | Appends message (cap 1,000), writes `MessageAdded`          |
| `conversation_get`                  | `["model","app"]` | —                        | `boardId`, `cardId`, `conversationId`                           | `{ count, messages }`     | Read-only                                                   |
| `instruction_queue`                 | `["model","app"]` | `content`                | `boardId`, `taskId`, `conversationId`, `actor`                  | `{ instruction }`         | Appends instruction (cap 500), writes `InstructionQueued`   |
| `instruction_get_pending`           | `["model","app"]` | —                        | `boardId`, `includeDelivered`                                   | `{ count, instructions }` | Read-only; excludes `sending` & `delivery_unknown`          |
| `instruction_acknowledge`           | `["model","app"]` | `instructionId`          | `boardId`, `actor`                                              | `{ instruction }`         | Idempotent `acknowledged`, writes `InstructionAcknowledged` |
| `instruction_mark_sending`          | `["app"]`         | `instructionId`          | `boardId`, `allowResendUnknown`                                 | `{ instruction }`         | Transport state mutation                                    |
| `instruction_mark_delivered`        | `["app"]`         | `instructionId`          | `boardId`                                                       | `{ instruction }`         | Transport state mutation                                    |
| `instruction_mark_delivery_unknown` | `["app"]`         | `instructionId`, `error` | `boardId`                                                       | `{ instruction }`         | Transport state mutation                                    |
| `instruction_fail`                  | `["app"]`         | `instructionId`, `error` | `boardId`                                                       | `{ instruction }`         | Transport state mutation + exponential backoff              |

#### Group D: Knowledge & Decisions (6 tools: 3 Model, 3 App-only)

| Tool                           | Visibility        | Required Args                  | Key Optional Args                                                            | Output                  | Side Effects & Dependencies                                                                          |
| :----------------------------- | :---------------- | :----------------------------- | :--------------------------------------------------------------------------- | :---------------------- | :--------------------------------------------------------------------------------------------------- |
| `project_get_context`          | `["model","app"]` | —                              | `boardId`, `taskId`, `tokenBudget`                                           | `ProjectContextBundle`  | Read-only; packs linkedCards, approvedDecisions, pinnedNotes, messages, instructions, runs, activity |
| `knowledge_search`             | `["model","app"]` | —                              | `boardId`, `query`, `status`, `category`, `tags`, `includeMessages`, `limit` | `SearchKnowledgeResult` | Read-only; in-memory `searchBoardKnowledge` (ignores FTS5)                                           |
| `knowledge_propose_decision`   | `["model","app"]` | `title`                        | `boardId`, `description`, `rationale`, `category`, `proposedBy`, `tags`      | `{ decision }`          | Always `status: "proposed"`; writes `DecisionProposed`                                               |
| `knowledge_approve_decision`   | `["app"]`         | `decisionId`                   | `boardId`, `approvedBy`                                                      | `{ decision }`          | `proposed -> approved`; writes `DecisionApproved`                                                    |
| `knowledge_reject_decision`    | `["app"]`         | `decisionId`                   | `boardId`, `rejectedBy`                                                      | `{ decision }`          | `proposed -> rejected`; writes `DecisionRejected`                                                    |
| `knowledge_supersede_decision` | `["app"]`         | `decisionId`, `supersededById` | `boardId`                                                                    | `{ decision }`          | `approved -> superseded` (cycle-checked; no ActivityEvent!)                                          |

#### Group E: Agent Runs (5 tools: 4 Model, 1 App-only)

| Tool                   | Visibility        | Required Args             | Key Optional Args                                                                                                       | Output                                     | Side Effects & Dependencies                                                             |
| :--------------------- | :---------------- | :------------------------ | :---------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- | :-------------------------------------------------------------------------------------- |
| `agent_start_run`      | `["model","app"]` | `taskId`                  | `boardId`, `runId`, `status`, `agentSessionId`, `conversationId`, `summary`, `autoAdvance`, `gitBranch`, `gitCommitSha` | `{ run, stageTransition, alreadyActive? }` | Deduplicates `running`, promotes `queued`, rejects `blocked`, auto-advances to `active` |
| `agent_update_run`     | `["model","app"]` | `runId`                   | `boardId`, `status`, `summary`, `touchedFiles`, `error`, `blockerReason`, `gitBranch`, `gitCommitSha`                   | `{ run }`                                  | Updates run, syncs `touchedFiles` -> `card.linkedFiles`, syncs `blocked`                |
| `agent_complete_run`   | `["model","app"]` | `runId`, `summary`        | `boardId`, `status`, `result`, `error`, `touchedFiles`, `autoAdvance`, `gitBranch`, `gitCommitSha`                      | `{ run, stageTransition }`                 | Resolves Git HEAD, syncs files/branch, auto-advances to `review`                        |
| `agent_report_blocker` | `["model","app"]` | `taskId`, `blockerReason` | `boardId`, `runId`, `summary`                                                                                           | `{ run, card }`                            | Marks/creates `blocked` run + marks card `blocked`                                      |
| `agent_approve_run`    | `["app"]`         | `runId`                   | `boardId`                                                                                                               | `{ run }`                                  | `awaiting_review -> approved`, advances task column `+1` (including into `done`!)       |

#### Group F: Git (2 tools: 2 Model, 0 App-only)

| Tool             | Visibility        | Required Args | Key Optional Args                                                                                                                                                     | Output                | Side Effects & Dependencies                                                       |
| :--------------- | :---------------- | :------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------- | :-------------------------------------------------------------------------------- |
| `git_get_status` | `["model","app"]` | —             | `boardId`, `commitLimit`                                                                                                                                              | `GitWorkspaceStatus`  | Read-only git CLI inspection                                                      |
| `git_link_card`  | `["model","app"]` | `cardId`      | `boardId`, `branch`, `linkCurrentBranch`, `expectedBranch`, `expectedWorkspacePath`, `commitShas`, `removeCommitShas`, `linkModifiedFiles`, `files`, `runId`, `actor` | `LinkGitToCardResult` | Verifies commits via Git CLI, updates card + optional run, writes `CardGitLinked` |

### 5.2 Identified MCP Contract Defects

1. **Tool Sprawl & Overlapping Operations (42 tools!):**
   - `open_kanban`, `kanban_get_board`, and `project_get_overview` overlap heavily (`open_kanban` and `kanban_get_board` invoke the exact same service method `boardService.getViewPayload` and formatter `formatBoardSummaryText`).
   - `card_search` and `knowledge_search` both search `cards`, with slightly different filters (`type`/`pinnedOnly`/`blockedOnly` vs `status`/`includeMessages`/weighted scoring).
   - Blocking a task can be done 3 different ways: `agent_report_blocker`, `agent_update_run(status: "blocked")`, and `kanban_update_card(blocked: true)`.
   - `AgentRun` vs `ActionRun` (`kanban_record_action_run`) split execution tracking into two unlinked tools.
2. **Exposed Internal Implementation Details:**
   - The 4 instruction transport state tools (`instruction_mark_sending`, `instruction_mark_delivered`, `instruction_mark_delivery_unknown`, `instruction_fail`) and `kanban_record_action_run` expose client-UI transport plumbing directly in the global MCP tool registry.
   - 12 tools return the full `KanbanViewPayload` (entire DB dump of the active board) just to refresh the UI iframe after a mutation.
3. **Missing Business Operations:**
   - **Timeline:** No MCP tool to query timeline events with filters (`timeline_list` / `timeline_query`), and no explicit tool for an agent/user to record a significant milestone/event (`timeline_record_event`).
   - **Session & Checkpoints:** Zero session/checkpoint tools (`session_start`, `session_checkpoint`, `session_resume`, `session_end`).
   - **Memory:** No tool to list/get/enrich/correct/deprecate structured memory entries, or inspect theme schemas.
   - **Checklist & Incremental Array Updates:** No `task_toggle_checklist` or `task_add_files`; agents must do read-modify-write via `kanban_update_card`.
4. **Unsafe / Ambiguous Mutations:**
   - `kanban_update_card` replaces `tags`, `linkedFiles`, and `checklist` wholesale if provided—leading to silent data loss on concurrent edits or forgotten reads.
   - `agent_approve_run` automatically moves the task column `+1`, which **silently enters `role: "done"`** if the task is in the penultimate column, creating a documented trap in `SKILL.md`!
   - `kanban_create_card` accepts `type: "task"` without checking if the default column is `role: "done"` or `columnId` belongs to a task workflow when creating an `idea`/`note`.
5. **Idempotency Issues:**
   - `kanban_create_card`, `card_convert`, `knowledge_propose_decision`, `instruction_queue`, `conversation_add_message` have no idempotency key (`clientRequestId`)—retried MCP calls create duplicate cards, decisions, instructions, or messages.
   - `agent_start_run` only deduplicates when `runId` is omitted and an active run exists; if `runId` is omitted after a run moves to `awaiting_review`, calling `agent_start_run` silently creates a second concurrent run!
6. **Permission & Approval Gaps:**
   - `_meta.ui.visibility: ["app"]` is **advisory UI metadata** in `@modelcontextprotocol/ext-apps`—the MCP server (`src/server/mcp/*.ts`) performs **no runtime authorization check** to reject a model client that calls `kanban_delete_board`, `kanban_delete_card`, `knowledge_approve_decision`, `agent_approve_run`, or `kanban_run_shell_action` directly!
   - An agent can bypass `knowledge_propose_decision` approval by creating a `pinned: true` `note` via `kanban_create_card` + `kanban_update_card`, which is automatically injected into `project_get_context`.

---

## 6. Consolidated V1 Technical Debt & Risk Register

| Severity     | Area                                                        | Verified Evidence                                                                                                                                                                 | Impact                                                                                                                        |
| :----------- | :---------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
| **Critical** | **Storage Rewrite Amplification & Silent Caps**             | `SqliteRepository.ts` `writeBoardToDb` wipes & re-inserts 10 tables per mutation; `types.ts` caps messages (1,000), events (1,000), runs (500), instructions (500), actions (200) | Degrades write latency as data grows; **silently destroys historical memory & timeline**                                      |
| **Critical** | **Incomplete Crash Recovery for `AgentRun`**                | `SqliteRepository.ts` lines 714–720 only mark runs `blocked` if card is missing/archived                                                                                          | Server crash leaves `running` runs permanently stuck, blocking new runs                                                       |
| **Critical** | **Advisory-Only Security Boundary**                         | `src/server/mcp/*.ts` relies solely on `_meta.ui.visibility: ["app"]`                                                                                                             | Any MCP client ignoring UI metadata can invoke `kanban_delete_board`, `knowledge_approve_decision`, `kanban_run_shell_action` |
| **High**     | **No Structured Memory / No Provenance / Approval Bypass**  | Flat `Decision` + unreviewed `pinned` `Note` cards in `KnowledgeService.ts`                                                                                                       | Cannot support theme schemas, contradiction/duplicate checks, enrichment, or field revisions                                  |
| **High**     | **No Session / Checkpoint Continuity**                      | `AgentRun` only has overwritten `summary` string; `agentSessionId` unpopulated                                                                                                    | Agents cannot reliably resume interrupted work or detect stale context                                                        |
| **High**     | **Polymorphic `cards` Coupling**                            | `Idea`, `Note`, `Task` share `cards` table and `columnId` (`BoardService.saveColumns` blocks column removal due to ideas/notes)                                                   | Corrupted domain boundaries, unused fields per type, exposed bugs (`dueDate` unimplemented)                                   |
| **High**     | **Dead FTS5 Search Infrastructure**                         | `fts_entries` maintained on every write (`SqliteRepository.ts`) but **never queried in production**                                                                               | Wasted write I/O; runtime search limited to in-memory `includes()`                                                            |
| **Medium**   | **Split `AgentRun` vs `ActionRun` & Virtual Conversations** | `agent_runs` vs `action_history`; `Card`/`general` vs `card:<id>`/`project:general` mismatch                                                                                      | Fragmented execution history and inconsistent conversation thread IDs                                                         |
| **Medium**   | **Full-Board MCP Payloads & UI Coupling**                   | 12 tools return entire `KanbanViewPayload`; UI drives instruction transport state machine                                                                                         | High token/bandwidth overhead; fragile multi-step client orchestration                                                        |
| **Medium**   | **Zero UI DOM Tests & Zero CI**                             | `vitest.config.ts` (`node` only), no `.github/workflows`, `install-plugin.mjs` symlinks `node_modules`                                                                            | UI regressions uncaught; non-portable plugin install                                                                          |
