# Kanban Gravity V2 — Target Technical Architecture

> **Status:** Consolidated Implementation-Ready Technical Architecture  
> **Companion Specs:** [V2_PRODUCT_SPEC.md](./V2_PRODUCT_SPEC.md), [V2_MEMORY_SPEC.md](./V2_MEMORY_SPEC.md), [V2_DOMAIN_MODEL.md](./V2_DOMAIN_MODEL.md), [V2_ARCHITECTURE_DECISIONS.md](./V2_ARCHITECTURE_DECISIONS.md)

---

## 1. Architectural Style & Runtime Stack

Kanban Gravity V2 is a **modular monolith** running locally over MCP (`stdio`) with an embedded React UI served as an `@modelcontextprotocol/ext-apps` resource. Distributed infrastructure, external databases, or microservices are explicitly excluded.

| Layer             | Technology & Constraint                                                    | Architectural Role                                                                   |
| :---------------- | :------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| **Language**      | TypeScript `^5.7+` (`strict`, `noUncheckedIndexedAccess`, zero `any`)      | Shared types/Zod contracts across server, UI, and tests                              |
| **Runtime**       | Node.js `>= 22.13.0` (enforced by `package.json` and launcher)             | Built-in `node:sqlite` (`DatabaseSync`) with zero native addon build step            |
| **Persistence**   | SQLite (`kanban_v2.db`, `WAL`, `foreign_keys = ON`, `busy_timeout = 5000`) | Incremental transactional DAOs (`BEGIN IMMEDIATE`) + FTS5 + versioned SQL migrations |
| **Validation**    | `zod` at MCP, schema-registry, and migration boundaries                    | Runtime input validation + dynamic Memory theme schema enforcement                   |
| **MCP Transport** | `@modelcontextprotocol/sdk` + `@modelcontextprotocol/ext-apps`             | 26 model tools + 12 UI-only privileged tools (`38` total) + `ui://` single-file app  |
| **UI**            | React 19 + Vite (`vite-plugin-singlefile`)                                 | 4 primary views (`Overview`, `Work`, `Project Memory`, `Chat`) + scoped query hooks  |

---

## 2. Application Architecture & Module Boundaries

```mermaid
flowchart TD
    Host["Antigravity Host / MCP Client"] --> McpLayer["MCP Tool & Resource Router"]
    Host --> UiFrame["React 19 Single-File UI (ext-apps)"]
    UiFrame --> McpLayer

    McpLayer --> Auth["AuthorizationService & Policy Guard"]
    Auth --> Services

    subgraph Services["Application Services (Modular Monolith)"]
        direction TB
        ProjSvc["ProjectService"]
        TaskSvc["TaskService"]
        IdeaSvc["IdeaService"]
        MemSvc["MemoryService & ThemeRegistry"]
        TimeSvc["TimelineService"]
        SessSvc["SessionService & Continuity"]
        CtxSvc["ContextAssembler"]
        ConvSvc["ConversationService"]
        GitSvc["GitService (read-only CLI)"]
    end

    Services --> TxMgr["SqliteTransactionManager (BEGIN IMMEDIATE / FKs)"]
    TxMgr --> Daos["Normalized DAOs + FTS5 Indexes"]
    Daos --> Db[("SQLite kanban_v2.db")]
    GitSvc --> Repo[("Local Git Workspace")]

    classDef ext fill:#1e293b,stroke:#94a3b8,color:#f8fafc
    classDef guard fill:#4c1d95,stroke:#c4b5fd,color:#f8fafc
    classDef svc fill:#0f172a,stroke:#38bdf8,color:#f8fafc
    classDef store fill:#064e3b,stroke:#34d399,color:#f8fafc
    class Host,UiFrame,Repo ext
    class McpLayer,Auth guard
    class ProjSvc,TaskSvc,IdeaSvc,MemSvc,TimeSvc,SessSvc,CtxSvc,ConvSvc,GitSvc svc
    class TxMgr,Daos,Db store
```

### 2.1 Storage & Migration Responsibilities (`src/server/storage/`)

- **Targeted Incremental DAOs:** Every service mutates only affected rows inside `txManager.runInTransaction(fn)` (`BEGIN IMMEDIATE`, `COMMIT`, `ROLLBACK` on error). V1's `readStoreFromDb()` + `deleteBoardFromDb()` full-board rewrite is completely eliminated.
- **Database-Enforced Invariants:**
  - `PRAGMA foreign_keys = ON` on every connection.
  - Partial unique index `idx_execution_runs_one_active_per_task` on `execution_runs(project_id, task_id) WHERE status IN ('queued', 'running', 'blocked')`.
  - Check constraints on `execution_runs` (`task_id IS NOT NULL OR legacy_task_id IS NOT NULL`), `memory_entries` (`status`, `reliability`), and `workflow_columns` (`role`).
- **Active Incremental FTS5:** `fts_memory`, `fts_work` (tasks + ideas), and `fts_timeline` updated inside the same transaction as entity writes; queries use `bm25` ranking + SQL filters (`archived_at IS NULL`, `project_id = ?`).
- **Versioned Forward SQL Migrations:** Tracked in `schema_migrations (version, name, applied_at, checksum)`. Startup verifies `PRAGMA quick_check`.
- **Backup & Restore:** Built-in `backupDatabase()` using SQLite online backup / WAL checkpoint (`PRAGMA wal_checkpoint(TRUNCATE)`) into rotated `.bak` files before schema upgrades or migrations.

---

## 3. Session Continuity Specification

Session Continuity enables an AI agent—or a **different successor agent**—to resume work reliably after interruptions, context compaction, or application restarts without requiring manual checkpoint management by the user.

```mermaid
flowchart TD
    Start["session_start (taskId?, agentIdentity)"] --> Recover["Check Interrupted Runs & Stale Leases"]
    Recover --> LoadChk["Load Latest SessionCheckpoint"]
    LoadChk --> Validate{"Validate Against Current State (Git HEAD, file mtimes, task column)"}

    Validate -- "Valid" --> Bundle["Assemble Resume Bundle + ContextSnapshot"]
    Validate -- "Stale (workspace/memory changed)" --> WarnBundle["Assemble Resume Bundle + Staleness Warnings"]

    Bundle --> Work["Agent Executes Work"]
    WarnBundle --> Work

    Work --> Checkpoint["Auto/Milestone session_checkpoint"]
    Checkpoint --> EndOrCrash{"Completion or Interruption?"}

    EndOrCrash -- "session_end (awaiting_review / paused / blocked / failed)" --> Finalize["Update ExecutionRun + TimelineEvent"]
    EndOrCrash -- "Crash / Restart / Lease Expired" --> Interrupted["Startup Recovery Marks Run: interrupted"]
    Interrupted --> Start

    classDef step fill:#0f172a,stroke:#38bdf8,color:#f8fafc
    classDef check fill:#312e81,stroke:#a78bfa,color:#f8fafc
    classDef warn fill:#78350f,stroke:#fbbf24,color:#f8fafc
    classDef ok fill:#064e3b,stroke:#34d399,color:#f8fafc
    class Start,Recover,LoadChk,Work,Checkpoint step
    class Validate,EndOrCrash check
    class WarnBundle,Interrupted warn
    class Bundle,Finalize ok
```

### 3.1 Session Checkpoint Payload (All Required Fields)

Every `SessionCheckpoint` preserves:

1. `projectId` — Project scope.
2. `taskId` — Related task (`null` only for project-wide non-task sessions).
3. `objective` — Concrete goal of the session/run.
4. `currentState` — Concise status of progress (`string`).
5. `completedWork[]` — List of finished steps/subtasks.
6. `recentActions[]` — Key commands/edits/checks run (`{ action, outcome, timestamp }`).
7. `decisions[]` — Choices made or referenced (`{ summary, memoryEntryId? }`).
8. `assumptions[]` — Working assumptions that must hold for continuation.
9. `blockers[]` — Active obstacles or open questions.
10. `memoryRefs[]` — Referenced memory entries (`[{ entryId, revisionNumber }]`).
11. `nextAction` — Exact, actionable next safe step for the resuming agent.
12. `createdAt` — ISO-8601 timestamp (plus `gitBranch`, `gitHeadSha`, and `staleIfPaths[]`).

### 3.2 Continuity Mechanics

- **Creation:** Triggered automatically at `session_end` (`paused`, `blocked`, `awaiting_review`, `failed`) and explicitly by agents at meaningful milestones via `session_checkpoint` (invisible to users unless inspected in Task → History & Agent).
- **Restoration & Validation:** `session_start` loads the latest checkpoint for `(projectId, taskId)` and validates:
  1. **Workspace Drift:** Compares `checkpoint.gitHeadSha` and `staleIfPaths[]` (`mtimeMs` / existence) via `GitService` / `fs`.
  2. **Task Drift:** Checks if `Task.columnId`, `Task.blocked`, or `Task.archivedAt` changed since the checkpoint.
  3. **Memory Drift:** Checks if any `memoryRefs[].revisionNumber` was superseded or corrected (`currentRevision > revisionNumber`).
- **Context Invalidation:** Any mismatch sets `checkpoint.freshness = "stale"` with explicit `stalenessReasons[]` (e.g., `"Git HEAD moved from abc1234 to def5678"`, `"Memory mem-12 updated to rev 3"`). The resuming agent is instructed to re-verify affected files/rules rather than blindly trusting the old checkpoint.
- **Interrupted Executions & App Restart Recovery:** Server generates a fresh `bootId` on startup. Any `ExecutionRun` still in `running` from a prior `bootId` (or exceeding `RUN_LEASE_MS` heartbeat timeout) transitions automatically to `interrupted` inside `BEGIN IMMEDIATE`—fixing V1's crash-recovery bug on active tasks—and emits a `TimelineEvent(ExecutionRunInterrupted)`.
- **Failed Executions & Retries:** `failed` runs are terminal; retrying via `session_start` creates a new `ExecutionRun` linked via `parentRunId`, inheriting the latest checkpoint and failure summary.
- **Handover Between Agents:** Because `AgentSession` records `agentIdentity` while `SessionCheckpoint` and `ContextSnapshot` persist in SQLite independently of the caller process, a second agent calling `session_start({ taskId, agentIdentity: "reviewer-agent" })` receives the full validated checkpoint, memory refs, and unacknowledged instructions.

---

## 4. Agent Context Transparency (`ContextSnapshot`)

V2 treats context assembly as an auditable pipeline, never equating "sent to model" with "used by model", and never claiming access to private host LLM transcripts or internal chain-of-thought not exposed by MCP.

```mermaid
sequenceDiagram
    participant Agent as "AI Agent"
    participant MCP as "MCP Server"
    participant Ctx as "ContextAssembler"
    participant DB as "SQLite (kanban_v2.db)"

    Agent->>MCP: "session_start / project_get_context (taskId, tokenBudget)"
    MCP->>Ctx: "assembleContext(projectId, taskId, tokenBudget)"
    Ctx->>DB: "Query available counts + ranked Memory, Task, Checkpoint, Instructions"
    DB-->>Ctx: "Candidate records + revisionNumbers"
    Ctx->>Ctx: "Pack within tokenBudget + compute contentHashes"
    Ctx->>DB: "INSERT ContextSnapshot (available vs provided)"
    Ctx-->>MCP: "ContextBundle (snapshotId, items, truncated)"
    MCP-->>Agent: "Provided Context"

    Agent->>MCP: "memory_query / timeline_query (explicit retrieval)"
    MCP->>DB: "INSERT ContextRetrievalEvent (system_observed_retrieval)"
    MCP-->>Agent: "Retrieved records"

    Agent->>MCP: "session_checkpoint (referencedMemoryIds)"
    MCP->>DB: "INSERT ContextRetrievalEvent (agent_reported_reference)"
```

### Four Distinct Context States

1. **`Available`:** All active records existing in SQLite for the project (`availableCountsJson`: counts by memory theme, tasks, ideas, checkpoints).
2. **`Provided`:** The exact bounded subset serialized into the response of `project_get_context` or `session_start`, recorded in `ContextSnapshot.providedItemsJson` (`entityType`, `entityId`, `revisionNumber`, `contentHash`, `section`, `tokens`).
3. **`Retrieved`:** Records explicitly fetched by the agent via query tools (`memory_query`, `task_get`, `task_search`, `timeline_query`), logged in `ContextRetrievalEvent` (`attributionConfidence: "system_observed_retrieval"`).
4. **`Agent-Reported Referenced`:** IDs explicitly declared by the agent in `session_checkpoint.memoryRefs` or `memory_mutate` provenance (`attributionConfidence: "agent_reported_reference"`).

---

## 5. Human Supervision & Server-Side Authorization

### 5.1 Three Supervision Levels

1. **`Autonomous`:** Agent can execute permitted work without interrupting humans: read context, update task progress/checklists, capture/refine ideas, create/enrich `observed`/`verified` operational memory (`reference`, `troubleshooting`), save checkpoints, record timeline milestones.
2. **`Supervised`:** Agent acts and records outcomes visibly, surfacing non-blocking attention items for human awareness: proposing governed memory, flagging detected contradictions (`MemoryConflict`), advancing tasks into `review`, completing `ExecutionRun` into `awaiting_review`.
3. **`Approval Required`:** Server blocks execution unless human-authorized:
   - Moving a task into a `role: "done"` column.
   - Approving/rejecting/deprecating governed memory (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) or overwriting an `approved` entry.
   - Approving an `ExecutionRun` (`awaiting_review → approved`).
   - Deleting entities permanently (`ui_task_delete`) or modifying `Project` / `WorkflowColumn` definitions.
   - Executing local shell commands configured on workflow columns (`ui_run_shell_action`).

### 5.2 Server-Side Authorization Model

V1 relied solely on `_meta.ui.visibility: ["app"]`, which is client-side metadata and offers no enforcement if an MCP client invokes hidden tools directly. V2 separates:

- **Actor & Principal (`HumanPrincipal` vs `AgentPrincipal`):** Determined by MCP session/transport context + UI capability token.
- **Authorization Gate (`AuthorizationService.assertAllowed(principal, action, resource)`):** Evaluated inside every application service/tool handler before opening write transactions.
- **UI Session Capability Token:** When `ui://kanban-gravity/app.html` is served to the host UI iframe, the server injects an ephemeral per-server-boot `uiSessionToken` (or validates Antigravity's verified host channel if exposed—see `V2_ARCHITECTURE_DECISIONS.md` TU-1) that `ui_*` privileged handlers require in addition to `_meta.ui.visibility: ["app"]`. Model-only callers without the UI session token receive `FORBIDDEN_APPROVAL_REQUIRED` even if they guess tool names.

---

## 6. Audited V2 MCP Contract (38 Tools Exact)

**Exact Audited Count:** **26 Model-Accessible Tools** (`visibility: ["model", "app"]`) + **12 UI-Only Privileged Tools** (`visibility: ["app"]` + server-side UI capability guard) = **38 Tools Total** (down from 42 in V1, with zero overlapping `open_kanban`/`kanban_get_board` or `card_search`/`knowledge_search` redundancies).

### Summary Count Verification

- `Project` (Model): **3** (`project_open`, `project_list`, `project_get_context`)
- `Tasks` (Model): **7** (`task_create`, `task_get`, `task_update`, `task_move`, `task_search`, `task_link_git`, `task_archive`)
- `Ideas` (Model): **4** (`idea_capture`, `idea_update`, `idea_search`, `idea_promote`)
- `Memory` (Model): **4** (`memory_list_themes`, `memory_query`, `memory_propose`, `memory_mutate`)
- `Timeline` (Model): **2** (`timeline_query`, `timeline_record`)
- `Session` (Model — includes continuity, conversation & instruction ack): **6** (`session_start`, `session_checkpoint`, `session_end`, `conversation_post`, `conversation_read`, `instruction_acknowledge`)
- **Subtotal Model Tools:** `3 + 7 + 4 + 4 + 2 + 6 = 26`
- `UI-Only Privileged` (`app` + `uiSessionToken`): **12** (`ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`, `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_instruction_queue`, `ui_dispatch_transition`)
- **Grand Total:** `26 + 12 = 38`

### 6.1 Model-Accessible Tools (`visibility: ["model", "app"]`, 26 Tools)

#### Namespace: `project_*` (3)

| Tool                  | Purpose                                                                   | Input Schema                                     | Output Schema                                                                                                                            | Side Effects                        | Permissions  | Idempotency                   | Error Behavior                        |
| :-------------------- | :------------------------------------------------------------------------ | :----------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------- | :----------- | :---------------------------- | :------------------------------------ |
| `project_open`        | Open/focus Kanban UI (`aux_pane`, `global`) & return lightweight overview | `{ projectId? }`                                 | `{ project, columns[], counts, attention, projectRevision }`                                                                             | Read-only (also serves UI resource) | `Autonomous` | Inherently idempotent         | `PROJECT_NOT_FOUND`                   |
| `project_list`        | List projects with summary counts                                         | `{ includeArchived? }`                           | `{ activeProjectId, projects[] }`                                                                                                        | Read-only                           | `Autonomous` | Inherently idempotent         | `INTERNAL`                            |
| `project_get_context` | Assemble bounded, traceable project/task context                          | `{ projectId?, taskId?, tokenBudget?, themes? }` | `{ snapshotId, project, task?, linkedIdeas[], memory[], recentTimeline[], pendingInstructions[], activeRun?, tokenEstimate, truncated }` | Inserts `ContextSnapshot`           | `Autonomous` | Creates new snapshot per call | `PROJECT_NOT_FOUND`, `TASK_NOT_FOUND` |

#### Namespace: `task_*` (7)

| Tool            | Purpose                                                              | Input Schema                                                                                                                                                                                                                                     | Output Schema                                                                                | Side Effects                                                                                                | Permissions                                             | Idempotency                                 | Error Behavior                                                                                                          |
| :-------------- | :------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------- |
| `task_create`   | Create Task in non-`done` column                                     | `{ projectId?, columnId?, title, description?, acceptanceCriteria?, priority?, tags?, linkedFiles?, checklist?, assignee?, dueDate?, idempotencyKey? }`                                                                                          | `{ task, stageRole, projectRevision }`                                                       | Inserts `Task` + `ChecklistItem`s + `fts_work` + `TimelineEvent`                                            | `Autonomous`                                            | Keyed via `idempotencyKey`                  | `INVALID_INPUT`, `COLUMN_NOT_FOUND`, `FORBIDDEN_DONE_STAGE`                                                             |
| `task_get`      | Fetch full task, checklist, links, Git, active run & checkpoint      | `{ projectId?, taskId }`                                                                                                                                                                                                                         | `{ task, stageRole, checklist[], gitLinks[], entityLinks[], activeRun?, latestCheckpoint? }` | Read-only                                                                                                   | `Autonomous`                                            | Inherently idempotent                       | `PROJECT_NOT_FOUND`, `TASK_NOT_FOUND`                                                                                   |
| `task_update`   | Safe partial update + incremental patches (no array overwrite traps) | `{ projectId?, taskId, title?, description?, acceptanceCriteria?, priority?, assignee?, dueDate?, addTags?, removeTags?, addLinkedFiles?, removeLinkedFiles?, addChecklistItems?, toggleChecklistItemIds?, blocked?, blockerReason?, restore? }` | `{ task, stageRole, requeuedRunIds[] }`                                                      | Updates `Task` / `ChecklistItem` + `fts_work`; `blocked:false` re-queues blocked run; emits `TimelineEvent` | `Autonomous`                                            | Idempotent per field/op                     | `TASK_NOT_FOUND`, `INVALID_STATE` (archived without `restore`)                                                          |
| `task_move`     | Move/reorder task across workflow columns                            | `{ projectId?, taskId, targetColumnId, targetOrder? }`                                                                                                                                                                                           | `{ task, fromColumnId, toColumnId, stageRole, wipWarning? }`                                 | Updates `columnId`/`sortOrder`, normalizes orders, emits `TimelineEvent`                                    | `Autonomous` up to `review`; `done` rejected for agents | Safe repeat to same column (`moved: false`) | `TASK_NOT_FOUND`, `COLUMN_NOT_FOUND`, `FORBIDDEN_APPROVAL_REQUIRED` (if target `role=done`), `INVALID_STATE` (archived) |
| `task_search`   | FTS5 + faceted search across tasks                                   | `{ projectId?, query?, columnId?, stageRole?, blocked?, priority?, tags?, assignee?, includeArchived?, limit?, offset? }`                                                                                                                        | `{ total, tasks[] }`                                                                         | Read-only (FTS5 `fts_work` + SQL filters)                                                                   | `Autonomous`                                            | Inherently idempotent                       | `PROJECT_NOT_FOUND`, `INVALID_INPUT`                                                                                    |
| `task_link_git` | Link verified Git branch, commits & modified files                   | `{ projectId?, taskId, runId?, branch?, linkCurrentBranch?, expectedBranch?, commitShas?, removeCommitShas?, linkModifiedFiles?, files? }`                                                                                                       | `{ task, linkedBranch, addedCommits[], removedCommits[], addedFiles[], warnings[] }`         | Runs read-only `git`, inserts `GitLink`s, updates `linkedFiles` & `TimelineEvent`                           | `Autonomous`                                            | Deduplicates SHAs and files                 | `GIT_UNAVAILABLE`, `INVALID_INPUT` (bad SHA), `INVALID_STATE` (branch mismatch)                                         |
| `task_archive`  | Soft-archive a task preserving all history & links                   | `{ projectId?, taskId, reason? }`                                                                                                                                                                                                                | `{ task }`                                                                                   | Sets `archivedAt`, removes from `fts_work` active hits, emits `TimelineEvent`                               | `Autonomous`                                            | Idempotent if already archived              | `TASK_NOT_FOUND`, `INVALID_STATE` (active `running` run must pause/end first)                                           |

#### Namespace: `idea_*` (4)

| Tool           | Purpose                                                    | Input Schema                                                                                                                  | Output Schema                             | Side Effects                                                                                        | Permissions  | Idempotency                | Error Behavior                                                       |
| :------------- | :--------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------- | :-------------------------------------------------------------------------------------------------- | :----------- | :------------------------- | :------------------------------------------------------------------- |
| `idea_capture` | Capture a new Idea outside Board lanes                     | `{ projectId?, title, summary?, tags?, priority?, pinned?, idempotencyKey? }`                                                 | `{ idea }`                                | Inserts `Idea` + `fts_work` + `TimelineEvent`                                                       | `Autonomous` | Keyed via `idempotencyKey` | `INVALID_INPUT`                                                      |
| `idea_update`  | Refine exploration notes, status, tags, or archive/restore | `{ projectId?, ideaId, title?, summary?, explorationNotes?, status?, priority?, addTags?, removeTags?, pinned?, archived? }`  | `{ idea }`                                | Updates `Idea` + `fts_work` + `TimelineEvent`                                                       | `Autonomous` | Idempotent                 | `IDEA_NOT_FOUND`, `INVALID_STATE`                                    |
| `idea_search`  | FTS5 + status/tag search across ideas                      | `{ projectId?, query?, status?, tags?, pinnedOnly?, includeArchived?, limit?, offset? }`                                      | `{ total, ideas[] }`                      | Read-only                                                                                           | `Autonomous` | Inherently idempotent      | `PROJECT_NOT_FOUND`                                                  |
| `idea_promote` | Convert Idea into 1..N linked Tasks (preserves Idea)       | `{ projectId?, ideaId, tasks: [{ title, description?, columnId?, priority?, tags?, acceptanceCriteria? }], idempotencyKey? }` | `{ idea, createdTasks[], entityLinks[] }` | Creates `Task`s + `EntityLink(derived_from)`, sets `idea.status="converted"`, emits `TimelineEvent` | `Supervised` | Keyed via `idempotencyKey` | `IDEA_NOT_FOUND`, `FORBIDDEN_DONE_STAGE`, `INVALID_STATE` (archived) |

#### Namespace: `memory_*` (4)

| Tool                 | Purpose                                                                    | Input Schema                                                                                                                                                                             | Output Schema                                                    | Side Effects                                                                                                                               | Permissions                                                                                             | Idempotency                                                  | Error Behavior                                                                                         |
| :------------------- | :------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| `memory_list_themes` | Inspect registered themes, Zod/JSON schemas, versions, governance policies | `{ projectId?, includeInactive? }`                                                                                                                                                       | `{ themes[] }`                                                   | Read-only                                                                                                                                  | `Autonomous`                                                                                            | Inherently idempotent                                        | `PROJECT_NOT_FOUND`                                                                                    |
| `memory_query`       | Layered FTS5 + facet search (index, full entries, revisions, conflicts)    | `{ projectId?, query?, themes?, status?, reliability?, canonicalKey?, taskId?, affectedPath?, tags?, detail?: "index"\|"entry", includeRevisions?, includeConflicts?, limit?, offset? }` | `{ total, entries[], revisions?, conflicts[] }`                  | Logs `ContextRetrievalEvent` when `sessionId`/`runId` active                                                                               | `Autonomous`                                                                                            | Inherently idempotent                                        | `PROJECT_NOT_FOUND`, `INVALID_INPUT`                                                                   |
| `memory_propose`     | Create structured entry with 4-layer duplicate/conflict check              | `{ projectId?, themeId, title, payload, tags?, provenance, replacesEntryId?, forceCreate?, idempotencyKey? }`                                                                            | `{ entry, revision, duplicateCandidates?, conflictsDetected[] }` | Inserts `MemoryEntry` + `MemoryRevision` + `fts_memory` + `MemoryConflict?` + `TimelineEvent`                                              | `Autonomous` (operational w/ evidence) or `Approval Required` (governed → `proposed`)                   | Keyed via `idempotencyKey`                                   | `INVALID_MEMORY_SCHEMA`, `DUPLICATE_OR_CONFLICT_DETECTED`, `APPROVAL_REQUIRED`                         |
| `memory_mutate`      | Enrich, correct, deprecate, or restore an existing entry                   | `{ projectId?, entryId, op: "enrich"\|"correct"\|"deprecate"\|"restore", patchPayload?, changeReason, provenance, supersededById? }`                                                     | `{ entry, revision, pendingApproval?, conflictsDetected[] }`     | Appends `MemoryRevision`; updates entry directly or stages pending proposal if `approved`/governed; updates `fts_memory` + `TimelineEvent` | `Autonomous` (additive operational enrich); `Approval Required` (correct/deprecate `approved`/governed) | Checks `changeReason` + revision guard (`expectedRevision?`) | `MEMORY_NOT_FOUND`, `INVALID_MEMORY_SCHEMA`, `APPROVAL_REQUIRED`, `VERSION_CONFLICT`, `CYCLE_DETECTED` |

#### Namespace: `timeline_*` (2)

| Tool              | Purpose                                                        | Input Schema                                                                                                                                     | Output Schema         | Side Effects                                               | Permissions  | Idempotency                | Error Behavior                      |
| :---------------- | :------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------- | :--------------------------------------------------------- | :----------- | :------------------------- | :---------------------------------- |
| `timeline_query`  | Paginated query over project/entity timeline                   | `{ projectId?, categories?, significance?, entityType?, entityId?, actorType?, query?, since?, until?, limit?, offset? }`                        | `{ total, events[] }` | Read-only (logs `ContextRetrievalEvent` if session active) | `Autonomous` | Inherently idempotent      | `PROJECT_NOT_FOUND`                 |
| `timeline_record` | Record a significant project milestone or external observation | `{ projectId?, category, significance?: "milestone"\|"normal", summary, entityType?, entityId?, sessionId?, runId?, payload?, idempotencyKey? }` | `{ event }`           | Appends `TimelineEvent` + `fts_timeline`                   | `Autonomous` | Keyed via `idempotencyKey` | `INVALID_INPUT`, `ENTITY_NOT_FOUND` |

#### Namespace: `session_*` & Communication (6)

| Tool                      | Purpose                                                                                        | Input Schema                                                                                                                                                                                | Output Schema                                                                                                                      | Side Effects                                                                                                                               | Permissions                       | Idempotency                                                      | Error Behavior                                           |
| :------------------------ | :--------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------- | :--------------------------------------------------------------- | :------------------------------------------------------- |
| `session_start`           | Start or resume `AgentSession` + `ExecutionRun`, validate latest checkpoint & assemble context | `{ projectId?, taskId?, runId?, agentIdentity, externalConversationId?, autoAdvance?, tokenBudget? }`                                                                                       | `{ session, run?, checkpoint?, freshness, stalenessReasons[], contextSnapshotId, context, pendingInstructions[], alreadyActive? }` | Creates/resumes `AgentSession` & `ExecutionRun`, checks staleness, saves `ContextSnapshot`, emits `TimelineEvent`                          | `Autonomous`                      | Reuses active `running` run on same task (`alreadyActive: true`) | `TASK_NOT_FOUND`, `INVALID_STATE` (`blocked` run exists) |
| `session_checkpoint`      | Persist structured `SessionCheckpoint` & update active run progress/memory refs                | `{ projectId?, sessionId, runId?, objective?, currentState, completedWork?, recentActions?, decisions?, assumptions?, blockers?, memoryRefs?, nextAction, touchedFiles?, idempotencyKey? }` | `{ checkpoint, run? }`                                                                                                             | Inserts `SessionCheckpoint`, updates `ExecutionRun` + `lastHeartbeatAt` + `ContextRetrievalEvent` (`agent_reported_reference`)             | `Autonomous`                      | Keyed via `idempotencyKey`                                       | `SESSION_NOT_FOUND`, `RUN_NOT_FOUND`                     |
| `session_end`             | Complete (`awaiting_review`), pause, block, or fail run/session                                | `{ projectId?, sessionId, runId?, outcome: "awaiting_review"\|"paused"\|"blocked"\|"failed", summary, result?, error?, blockerReason?, nextAction?, autoAdvance?, touchedFiles? }`          | `{ session, run?, checkpoint?, stageTransition? }`                                                                                 | Updates `ExecutionRun`/`AgentSession`, saves final `SessionCheckpoint`, advances task up to `review` (never `done`), emits `TimelineEvent` | `Supervised` (never marks `done`) | Terminal transitions reject duplicate changes                    | `SESSION_NOT_FOUND`, `INVALID_STATE`                     |
| `conversation_post`       | Append message to unified `Conversation` thread                                                | `{ projectId?, scopeType: "project"\|"task"\|"idea"\|"memory", scopeId?, authorType?, content, metadata?, idempotencyKey? }`                                                                | `{ conversation, message }`                                                                                                        | Creates `Conversation` if absent, appends `Message` (no `TimelineEvent` clutter)                                                           | `Autonomous`                      | Keyed via `idempotencyKey`                                       | `INVALID_INPUT`, `ENTITY_NOT_FOUND`                      |
| `conversation_read`       | Paginated read of conversation messages                                                        | `{ projectId?, scopeType?, scopeId?, conversationId?, limit?, offset? }`                                                                                                                    | `{ conversation?, total, messages[] }`                                                                                             | Read-only                                                                                                                                  | `Autonomous`                      | Inherently idempotent                                            | `PROJECT_NOT_FOUND`                                      |
| `instruction_acknowledge` | Acknowledge handled `InstructionDispatch`                                                      | `{ projectId?, instructionId, sessionId?, actor? }`                                                                                                                                         | `{ instruction }`                                                                                                                  | Marks `acknowledged`, sets `acknowledgedAt`                                                                                                | `Autonomous`                      | Fully idempotent                                                 | `INSTRUCTION_NOT_FOUND`                                  |

### 6.2 UI-Only Privileged Tools (`visibility: ["app"]` + UI Capability Guard, 12 Tools)

| Tool                       | Purpose                                                                                        | Input Schema                                                                                                              | Permissions & Guard                                       |
| :------------------------- | :--------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------- |
| `ui_project_create`        | Create new project & initial columns                                                           | `{ name, description?, workspacePath?, keyPrefix?, preset? }`                                                             | Human UI only (`uiSessionToken`)                          |
| `ui_project_update`        | Update project name, description, workspacePath, settings                                      | `{ projectId, name?, description?, workspacePath?, settings? }`                                                           | Human UI only                                             |
| `ui_project_archive`       | Archive/restore a project                                                                      | `{ projectId, archived }`                                                                                                 | Human UI only                                             |
| `ui_workflow_save_columns` | Add/reorder/update `WorkflowColumn`s and stage actions                                         | `{ projectId?, columns[] }`                                                                                               | Human UI only; validates `role`s & non-empty task columns |
| `ui_pick_workspace`        | Open native folder picker (with cross-platform fallback)                                       | `{}`                                                                                                                      | Human UI only                                             |
| `ui_run_shell_action`      | Execute column `shell_command` via `actionRunner.ts`                                           | `{ projectId?, taskId }`                                                                                                  | Human UI only (`Approval Required`)                       |
| `ui_memory_review`         | Approve, reject, deprecate, supersede, or resolve contradiction                                | `{ projectId?, action: "approve"\|"reject"\|"deprecate"\|"resolve_conflict", entryId?, conflictId?, resolution?, note? }` | Human UI only (`Approval Required`)                       |
| `ui_run_approve`           | Approve `awaiting_review` run (`→ approved`, optional `moveToNextStage`, `allowDone?`)         | `{ projectId?, runId, allowDone? }`                                                                                       | Human UI only (`Approval Required`)                       |
| `ui_task_complete`         | Explicit human confirmation to move task into `role: "done"`                                   | `{ projectId?, taskId, targetColumnId? }`                                                                                 | Human UI only (`Approval Required`)                       |
| `ui_task_delete`           | Hard-delete a task (with explicit orphan cleanup/confirmation)                                 | `{ projectId?, taskId }`                                                                                                  | Human UI only (`Approval Required`)                       |
| `ui_instruction_queue`     | Queue human instruction from Chat UI                                                           | `{ projectId?, conversationId, taskId?, content }`                                                                        | Human UI only                                             |
| `ui_dispatch_transition`   | Transition `InstructionDispatch` bridge state (`sending\|delivered\|delivery_unknown\|failed`) | `{ projectId?, instructionId, state, error?, allowResendUnknown? }`                                                       | Human UI only                                             |

---

## 7. Acceptance Criteria & Verification Plan

| #      | Criterion                                            | Expected Behavior                                                                                                                                                                              | Required Verification Test                                                                                                               |
| :----- | :--------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| **1**  | Agent creates and updates a task                     | `task_create` assigns `<PREFIX>-<N>` in non-`done` column; `task_update` modifies fields & toggles checklist incrementally without overwriting other arrays.                                   | Integration test via `InMemoryTransport` verifying concurrent checklist toggle + tag append + `WorkflowColumn` stage authority.          |
| **2**  | Agent discovers architectural fact & stores in theme | `memory_propose(themeId: "architecture")` validates Zod payload, creates `proposed` / `observed` entry + `MemoryRevision` rev 1 + `fts_memory` row + `TimelineEvent`.                          | Unit + MCP test verifying schema rejection on missing fields and `proposed` state enforcement.                                           |
| **3**  | Agent enriches existing entry without duplicate      | Layer 1/2 check detects existing `canonicalKey`/FTS match; agent calls `memory_mutate(op: "enrich")`, merging `affectedPaths`/`keyFacts` into rev 2 without duplicate entry.                   | Test verifying duplicate collision response + additive `enrich` preserving rev 1 values.                                                 |
| **4**  | Contradiction detected & handled explicitly          | Conflicting assertion on overlapping `canonicalKey`/`subject` creates `MemoryConflict(status: "open")` instead of overwriting; surfaced in `memory_query` and resolved via `ui_memory_review`. | Test proposing conflicting `constraint` values → asserts `MemoryConflict` created and old entry untouched until human resolution.        |
| **5**  | Approved decision cannot be silently overwritten     | `memory_mutate(op: "correct")` on an `approved` entry by an agent principal rejects direct overwrite or stages a pending revision requiring `ui_memory_review`.                                | Authorization + service test confirming `approved` entry payload remains unchanged until human approval.                                 |
| **6**  | Memory revision retains previous values & provenance | `memory_query(includeRevisions: true)` returns all revisions with `previousPayloadJson`, `nextPayloadJson`, `changeReason`, `actorId`, `provenanceJson`.                                       | Persistence test executing create → enrich → correct → supersede and asserting full immutable revision chain.                            |
| **7**  | Agent retrieves only relevant project knowledge      | `project_get_context` & `memory_query` use FTS5 `bm25` + task/path boosting and strictly enforce `tokenBudget` across all sections (`detail: "index"` before full entries).                    | Perf/ranking test with 500 memory entries verifying bounded token output and relevant top-k selection.                                   |
| **8**  | Task interrupted & resumed using checkpoint          | Server restart transitions `running` run on active task to `interrupted`; `session_start` loads latest `SessionCheckpoint`, checks Git/file staleness, and resumes run cleanly.                | Crash-recovery test closing SQLite DB mid-`running` run, reopening with new `bootId`, asserting `interrupted` + validated resume bundle. |
| **9**  | Another agent resumes same work with context         | Second `agentIdentity` calling `session_start` receives prior `SessionCheckpoint` (`completedWork`, `assumptions`, `nextAction`, `memoryRefs`) and stale warnings if files changed.            | Cross-agent handover test modifying a `staleIfPath` file between Agent A pause and Agent B `session_start`.                              |
| **10** | User inspects and corrects project memory            | UI/human `ui_memory_review` & `memory_mutate` (with human principal) inspect revision diffs, edit/correct entries, and resolve open conflicts.                                                 | React UI test (jsdom + Testing Library) + MCP test verifying Memory explorer, diff view, and conflict resolution.                        |
| **11** | Operation requiring approval cannot bypass auth      | Model caller invoking `ui_run_approve`, `ui_memory_review`, `ui_task_complete`, or `task_move(done)` without valid human UI token fails with `FORBIDDEN_APPROVAL_REQUIRED`.                    | Security test calling every `ui_*` tool and `task_move` to `done` from unprivileged MCP client.                                          |
| **12** | System explains available vs provided vs retrieved   | `ContextSnapshot` stores `availableCountsJson` & `providedItemsJson` (hashes/revisions); `ContextRetrievalEvent` distinguishes `system_observed_retrieval` from `agent_reported_reference`.    | Audit test inspecting DB tables after `session_start` → `memory_query` → `session_checkpoint`.                                           |
| **13** | Failed operation does not corrupt project state      | Validation/FK/constraint errors inside `BEGIN IMMEDIATE` execute `ROLLBACK`; `PRAGMA integrity_check` & `foreign_key_check` stay clean.                                                        | Fault-injection test throwing mid-transaction during `idea_promote` and `memory_mutate`.                                                 |
| **14** | V1 data migrated without silent loss                 | V1 `kanban.db` / `boards.json` importer preserves every record via `id_crosswalk` and `migration_anomalies`, flags unverified Git links, and produces reconciliation report.                   | Full fixture migration test covering Tasks, Ideas, Notes, Decisions, Orphaned records, Messages, Instructions, Runs, and ActionHistory.  |

---

## 8. Reconciliation With Initial Audit Documents

- **Retained from `V2_LEGACY_AUDIT.md`:** All identified V1 defects (full-board rewrite in `SqliteRepository.ts`, silent history caps, crash-recovery bug on active tasks, dead `fts_entries`, advisory-only `["app"]` permissions, `pinned` Note governance bypass).
- **Modified from initial `V2_TARGET_ARCHITECTURE.md`:**
  1. Removed stored `Task.status` field so `Task.columnId` + `WorkflowColumn.role` is the single authoritative business stage (§3.2 rule).
  2. Corrected tool count mismatch (initial draft stated "18" in header while listing 25; consolidated specification audits an exact **26 model + 12 UI-only = 38 tools**).
  3. Updated top-level UI navigation from 6 scattered views to 4 coherent spaces (`Overview | Work | Project Memory | Chat`) with contextual Timeline and secondary Agent execution details.
  4. Added `ContextSnapshot` + `ContextRetrievalEvent` and explicit `Reliability` tiers (`Observed | Verified | Approved`).
