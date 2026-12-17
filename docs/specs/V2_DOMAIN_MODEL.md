# Kanban Gravity V2 — Definitive Domain Model

> **Maturity Status (`2026-12-16`):** `Specification Complete: Yes` | `Product Owner Approved: Yes` (`POD-01`–`POD-09`, `POD-11`–`POD-13` Approved; `POD-10` Superseded `2026-12-14` by Greenfield V2 DB) | `Technically Validated: TU-1 ✅, TU-2 M1 gate ✅ (D5 open), TU-3 ✅, TU-4 open` | **Implementation Status: V2.0 Implemented (`M1`–`M3`, `M5`, `M6`)**  
> **Companion Product Document:** [PRD.md](../../PRD.md)  
> **Purpose:** Establish one unambiguous, contradiction-free domain model separating **business state**, **agent execution state**, **durable project knowledge**, **temporary session context**, and **historical events**.

---

## 1. State Separation Matrix

| State Dimension                   | Authoritative Entity & Field            | Allowed Values / Semantics                                                             | Never Conflate With                      |
| :-------------------------------- | :-------------------------------------- | :------------------------------------------------------------------------------------- | :--------------------------------------- |
| **Business Work Stage**           | `Task.columnId` → `WorkflowColumn.role` | `backlog \| active \| review \| done`                                                  | `ExecutionRun.status` or `Task.blocked`  |
| **Work Obstruction**              | `Task.blocked` + `blockerReason`        | `true \| false` (transversal across any column)                                        | A Kanban column or `ExecutionRun.status` |
| **Idea Maturity**                 | `Idea.status`                           | `captured \| exploring \| promoted \| archived`                                        | `WorkflowColumn` or `Task`               |
| **Agent Execution State**         | `ExecutionRun.status`                   | `queued \| running \| blocked \| interrupted \| awaiting_review \| approved \| failed` | `Task` business stage (`columnId`)       |
| **Agent Session Lifecycle**       | `AgentSession.status`                   | `active \| paused \| completed \| abandoned`                                           | `ExecutionRun.status`                    |
| **Memory Lifecycle**              | `MemoryEntry.status`                    | `proposed \| active \| deprecated \| superseded \| rejected`                           | `MemoryEntry.reliability`                |
| **Memory Reliability**            | `MemoryEntry.reliability`               | `observed \| verified \| approved`                                                     | `MemoryEntry.status`                     |
| **Temporary Session Context**     | `ContextSnapshot` + `SessionCheckpoint` | Point-in-time assembled bundle & resumable work state                                  | Durable `MemoryEntry`                    |
| **Historical Audit / Milestones** | `TimelineEvent`                         | Immutable append-only events (`milestone \| normal \| audit`)                          | `Message` chat transcripts               |
| **Delivery Transport**            | `InstructionDispatch.status`            | `queued \| sending \| delivered \| delivery_unknown \| acknowledged \| failed`         | `ExecutionRun.status`                    |

---

## 2. Domain Relationship Diagram

```mermaid
erDiagram
    Project ||--o{ WorkflowColumn : "defines pipeline"
    Project ||--o{ Task : "owns"
    Project ||--o{ Idea : "owns"
    Project ||--o{ MemoryThemeSchema : "configures"
    Project ||--o{ MemoryEntry : "accumulates"
    Project ||--o{ TimelineEvent : "records"
    Project ||--o{ AgentSession : "hosts"
    Project ||--o{ Conversation : "scopes"

    WorkflowColumn ||--o{ Task : "authoritative stage"
    Task ||--o{ TaskChecklistItem : "contains"
    Task ||--o{ GitLink : "links commits/branch"
    Task o|--o{ ExecutionRun : "executed by (optional for orphaned legacy runs)"

    MemoryThemeSchema ||--o{ MemoryEntry : "validates payload"
    MemoryEntry ||--o{ MemoryRevision : "version history"
    MemoryEntry ||--o{ MemoryConflict : "flagged in"
    MemoryEntry o|--o| MemoryEntry : "supersededBy"

    AgentSession ||--o{ ExecutionRun : "runs"
    AgentSession ||--o{ SessionCheckpoint : "saves"
    AgentSession ||--o{ ContextSnapshot : "receives"
    ExecutionRun o|--o| ExecutionRun : "parentRun (retry)"
    ExecutionRun ||--o{ SessionCheckpoint : "checkpoints"
    ExecutionRun ||--o{ ContextSnapshot : "captures"
    ContextSnapshot ||--o{ ContextRetrievalEvent : "tracks usage"

    Conversation ||--o{ Message : "contains"
    Conversation ||--o{ InstructionDispatch : "queues"

    Project ||--o{ EntityLink : "links entities"
```

---

## 3. Core Entities Specification

### 3.1 `Project`

- **Responsibility:** Workspace root, configuration boundary, and ID namespace owner.
- **Ownership:** `ProjectService`.
- **Attributes:** `id`, `slug`, `name`, `description`, `status` (`active | archived`), `workspacePath` (`string | null`), `keyPrefix` (`string`, 1–8 uppercase chars), `nextTaskNumber` (`int >= 1`), `nextIdeaNumber` (`int >= 1`), `settingsJson` (`defaultTokenBudget`, `governedThemes[]`, `autoVerifyOperationalThemes`), `createdAt`, `updatedAt`, `archivedAt`.
- **Invariants:**
  - Cannot delete the last remaining active project unless explicitly archived/replaced.
  - Archived projects reject mutating operations on child tasks, ideas, memory, and sessions (read-only).
- **Persistence:** `projects` table (`id` PK).

### 3.2 `WorkflowColumn` _(Customizable Per Approved `POD-03`, Option A, `2026-12-12`)_

- **Responsibility:** Defines a project's Kanban stages, normalized semantic roles, optional advisory WIP caps, and optional stage triggers.
- **Ownership:** `ProjectService`.
- **Attributes:** `id`, `projectId` (FK → `projects.id`), `title`, `role` (`backlog | active | review | done`), `color`, `sortOrder` (`int >= 0`), `wipLimit` (`int 1..99 | null`), `actionJson` (`agent_prompt | shell_command | null`).
- **Cardinality:** `Project (1) ↔ (3..N) WorkflowColumn` (default 4-column workflow; multiple columns may share any normalized `role`).
- **Mandatory Invariants (`POD-03` Rules 1–8 + §3 Invariants):**
  - **Minimum Valid Workflow (Rule 5):** Every valid project workflow must retain at least **one `backlog`**, **one `active`**, and **one `done`** column (`review` is optional), with unique column `id`s per project.
  - **Strict Role Enum & Multiplicity (Rules 3–4):** Every column maps to exactly one of the four normalized roles (`backlog | active | review | done`); arbitrary user-defined roles are forbidden, while multiple columns may share the same role.
  - **Display Name Isolation:** A column’s display `title` never determines business stage semantics; agents and backend services rely strictly on `WorkflowColumn.role`.
  - **Advisory WIP Limits (Rule 6):** `wipLimit` is optional and advisory only; exceeding it emits a warning (`wipWarning`) without blocking `task_move`.
  - **Stage Actions Governance (Rule 7):** Configured `agent_prompt` and `shell_command` stage actions follow distinct authorization/supervision contracts (`agent_prompt` eligible for autonomous/supervised execution per pending `POD-08`, unable to bypass `done`/governance; `shell_command` unconditionally subject to human authorization/approval per pending `POD-08`/`POD-09`/`TU-1` and never authorized by column entry alone).
  - **Role Change & Deletion Integrity (Rule 8 & pending `POD-02`):** Every change to a column's normalized `role` (regardless of source or destination role) requires explicit human confirmation (explaining that every task in that column acquires a new business stage) and runs inside one SQLite transaction with `TimelineEvent` audit logging; display-name edits and reordering do not require role-change confirmation. Column deletion & task reassignment mechanics preserve FK/history integrity and remain constrained by pending Product Owner decision **`POD-02`** (unapproved). Ideas and Memory never reference `columnId`.
- **Persistence:** `workflow_columns` table (`PK (project_id, id)`).

### 3.3 `Task` (+ `TaskChecklistItem`, `GitLink`)

- **Responsibility:** Concrete, executable unit of work tracked on the Board.
- **Ownership:** `TaskService` (with `GitService` writing `GitLink`s).
- **Attributes:**
  - `id` (`<PREFIX>-<N>`), `projectId` (FK), `columnId` (FK → `workflow_columns`), `sortOrder` (`int >= 0`).
  - `title` (1–200), `description`, `acceptanceCriteria`, `priority` (`low | medium | high | critical`), `tags[]`, `linkedFiles[]`, `assignee`, `dueDate`.
  - `blocked` (`boolean`), `blockerReason` (`string | null`).
  - `createdAt`, `updatedAt`, `archivedAt`.
- **Derived Properties (Not Stored):** `stageRole` = parent `WorkflowColumn.role`.
- **Child Entities:**
  - `TaskChecklistItem`: `id`, `taskId`, `projectId`, `text`, `done`, `sortOrder`.
  - `GitLink`: `id`, `projectId`, `taskId`, `runId?`, `branch`, `commitSha`, `shortSha`, `subject`, `author`, `committedAt`, `verifiedByGit` (`boolean`), `verifiedAt` (`timestamp | null`).
- **Invariants:**
  - `Task.columnId` references the task's current `WorkflowColumn`, whose `role` solely determines business stage (`Task` never stores a competing `taskStatus` field, and column display names never override `role`).
  - Agents and services determine stage behavior strictly from `WorkflowColumn.role`, while `ExecutionRun` / `AgentRun` technical states remain independent of `Task` business stage.
  - Only non-archived `Task`s may enter active `ExecutionRun`s or be moved across columns.
  - Entering a `role: "done"` column (or custom column actions) never bypasses explicit human authorization, supervision, or memory governance.
- **Persistence:** `tasks` (`PK (project_id, id)`), `task_checklist_items`, `git_links`.

### 3.4 `Idea`

- **Responsibility:** Preserves exploratory concepts and future work without polluting Board pipelines.
- **Ownership:** `IdeaService`.
- **Attributes:** `id` (`<PREFIX>-I<N>` or preserved V1 ID), `projectId` (FK), `title`, `summary`, `explorationNotes`, `status` (`captured | exploring | promoted | archived`), `priority`, `tags[]`, `pinned`, `createdAt`, `updatedAt`, `archivedAt`.
- **Invariants:**
  - Never carries `columnId` or `ExecutionRun`.
  - Promoting (`idea_promote`) creates `1..N` `Task`s + `EntityLink(task, derived_from, idea)` and sets `status = "promoted"`, **always preserving the Idea record and its history**. An Idea may be promoted multiple times to create additional tasks.
- **Persistence:** `ideas` (`PK (project_id, id)`).

### 3.5 `EntityLink`

- **Responsibility:** Typed, integrity-enforced relationship graph across `task`, `idea`, and `memory` entities (`M:N`).
- **Ownership:** Respective domain services via `LinkRepository` (inside `SqliteTransactionManager` `BEGIN IMMEDIATE` transactions).
- **Attributes:** `id`, `projectId` (FK → `projects.id`), `sourceType` (`task | idea | memory`), `sourceId`, `targetType` (`task | idea | memory`), `targetId`, `relation` (`derived_from | implements | relates_to | blocks | evidences | depends_on | refines`), `createdBy`, `createdAt`.
- **Canonical Relationship Directions (Derived Entity → Source/Authority):**
  - `Idea → MemoryEntry`: `derived_from` (when an Idea is created from a Memory insight; `relates_to` or `evidences` for lateral exploration linkage).
  - `Task → Idea`: `derived_from` (set by `idea_promote`).
  - `Task → MemoryEntry`: `implements` (authoritative standard/requirement implementation; `derived_from` or `evidences` where applicable).
  - Symmetric / intra-domain links (`Task → Task`, `MemoryEntry → MemoryEntry`): `relates_to`, `blocks`, `depends_on`, `refines`, `evidences`.
- **Polymorphic Referential Integrity Strategy (No Native Multi-Target SQL FKs):**
  Because SQLite foreign keys cannot reference multiple target tables from `(target_type, target_id)` or `(source_type, source_id)`, referential integrity is enforced through **three complementary mechanisms**:
  1. **Relational SQL Constraints:** `CHECK (source_type != target_type OR source_id != target_id)` prevents self-links; `UNIQUE(project_id, source_type, source_id, target_type, target_id, relation)` prevents duplicate edges.
  2. **Transactional Service & Trigger Validation:** Inside `BEGIN IMMEDIATE`, `LinkRepository` verifies existence of both endpoints within the same `project_id`, backed by SQLite `BEFORE INSERT` / `BEFORE UPDATE` triggers querying `tasks`, `ideas`, and `memory_entries` (`RAISE(ABORT, 'ORPHAN_ENTITY_LINK')` if missing).
     - **Staging by milestone:** M1 creates `entity_links` with triggers that validate only `task` and `idea` endpoints and reject `memory` endpoints, without querying `memory_entries` (that table does not exist until M2). The M2 migration that creates `memory_entries` replaces these triggers with the full three-table versions and then permits `memory` endpoints. M1 verification covers the task/idea links, including the `Task → Idea` link created by `idea_promote`; M2 verification covers memory links against the upgraded schema.
  3. **Cycle Prevention & Lifecycle Guarantees:**
     - **Acyclicity:** `LinkRepository` executes iterative DFS reachability checks before inserting directed causal edges (`derived_from`, `blocks`, `depends_on`), rejecting cycles with `CYCLE_DETECTED`.
     - **Archival & Restoration:** Archiving or restoring a `Task`, `Idea`, or deprecating a `MemoryEntry` **preserves all `EntityLink` rows intact**; filtered active queries simply exclude archived targets when requested.
     - **Permanent Deletion:** `MemoryEntry` cannot be hard-deleted via normal operations (only deprecated/superseded). When a human permanently deletes a `Task` (`ui_task_delete`), `TaskService` runs `DELETE FROM entity_links` in the same transaction (enforced additionally by `AFTER DELETE` cleanup triggers on `tasks`, `ideas`, and `memory_entries` so dangling edges cannot survive) and captures removed-link references in an audit `TimelineEvent`.
- **Memory–Task & Memory–Idea Preservation Rule:** One `MemoryEntry` can link to **multiple** `Task`s and `Idea`s (`M:N`), and creating an `Idea` or `Task` from a `MemoryEntry` **never converts, deletes, or drops provenance/revision history from** the `MemoryEntry`. (Distinction: creating an entity from Memory links to immutable knowledge; promoting an `Idea` transitions the `Idea`'s own lifecycle to `promoted` while still preserving its identity and history.)

### 3.6 `MemoryThemeSchema`

- **Responsibility:** Defines schema structure, validation rules, versioning, and governance policy per knowledge theme.
- **Ownership:** `MemorySchemaRegistry` / `MemoryService`.
- **Attributes:** `projectId` (`"*"` for built-in defaults or specific `projectId` override), `themeId` (e.g., `architecture`, `domain_rule`, `convention`, `requirement`, `constraint`, `reference`, `troubleshooting`), `schemaVersion` (`int >= 1`), `displayName`, `description`, `jsonSchema`, `canonicalKeyFields[]`, `contradictionCheckFields[]`, `approvalPolicy` (`approval_required | verify_with_evidence`), `isActive` (`boolean`), `createdAt`.
- **Persistence:** `memory_theme_schemas` (`PK (project_id, theme_id, schema_version)`).

### 3.7 `MemoryEntry` & `MemoryConflict`

- **Responsibility:** Durable, structured, searchable project knowledge maintained dynamically by agents and humans.
- **Ownership:** `MemoryService`.
- **Attributes (`MemoryEntry`):**
  - `id` (`mem-*` or preserved `dec-*`), `projectId` (FK), `themeId`, `schemaVersion`, `canonicalKey` (normalized deterministic key for dup/conflict matching).
  - `title`, `payloadJson` (validated against `MemoryThemeSchema`), `tags[]`.
  - `status`: `proposed | active | deprecated | superseded | rejected`.
  - `reliability`: `observed | verified | approved` (sole authoritative reliability dimension; replaces redundant V1/early `humanVerified` flag).
  - `approvedBy` (`string | null`), `approvedAt` (`timestamp | null`).
  - `supersededById` (`string | null`, FK self-ref), `currentRevision` (`int >= 1`).
  - `pinned` (`boolean`), `legacyId` (`string | null`), `createdBy`, `updatedBy`, `createdAt`, `updatedAt`.
- **Attributes (`MemoryConflict`):** `id`, `projectId`, `entryAId`, `entryBId`, `conflictType` (`duplicate_candidate | semantic_contradiction | canonical_key_collision`), `reason`, `status` (`open | resolved | dismissed`), `resolutionNote`, `resolvedBy`, `createdAt`, `resolvedAt`.
- **Invariants:**
  - **Approval Metadata Invariant:** `(reliability = 'approved') <=> (approvedBy IS NOT NULL AND approvedAt IS NOT NULL)` (enforced via SQL `CHECK` constraint and `MemoryService`).
  - Only `active` (and `verified`/`approved`, or explicitly requested `observed`) entries feed normal agent retrieval; `rejected`, `deprecated`, and `superseded` entries stay excluded from active context while remaining inspectable in history.
  - Agents can **never** overwrite an `approved` entry silently; corrections on governed/`approved` entries create a pending revision or `proposed` replacement requiring human review.
  - Superseding chains are strictly acyclic (DAG check before commit).
- **Persistence:** `memory_entries`, `memory_conflicts`, `fts_memory` (FTS5).

### 3.8 `MemoryRevision`

- **Responsibility:** Immutable audit trail and rollback history for every change to a `MemoryEntry`.
- **Ownership:** `MemoryService`.
- **Attributes:** `id`, `projectId` (FK), `entryId` (FK → `memory_entries.id`), `revisionNumber` (`int >= 1`), `schemaVersion`, `title`, `payloadJson`, `previousPayloadJson` (`null` on initial creation), `statusAtRevision`, `reliabilityAtRevision`, `changeType` (`create | enrich | correct | approve | reject | deprecate | supersede | restore`), `changeReason`, `actorType` (`human | agent | system`), `actorId`, `provenanceJson` (`sourceType`, `sourceId`, `taskId?`, `sessionId?`, `runId?`, `commitSha?`, `evidencePaths[]`, `excerpt?`), `createdAt`.
- **Invariants:** Strictly append-only; rows are never updated or deleted.

### 3.9 `TimelineEvent`

- **Responsibility:** Uncapped, append-only project history preserving significant milestones and state transitions.
- **Ownership:** `TimelineService`.
- **Attributes:** `id`, `projectId` (FK), `category` (`project | task | idea | memory | decision | session | git | shell`), `eventType`, `significance` (`milestone | normal | audit`), `actorType` (`human | agent | system`), `actorId`, `summary`, `entityType` (`project | task | idea | memory | session | run | null`), `entityId` (`string | null`), `legacyEntityId` (`string | null`), `sessionId` (`string | null`), `runId` (`string | null`), `payloadJson`, `createdAt`.
- **Invariants:** Append-only, no silent row caps/eviction; excluded from chat message duplication.

### 3.10 `AgentSession`

- **Responsibility:** Represents an AI agent's working session across one or more tasks or turns, enabling continuity across interruptions.
- **Ownership:** `SessionService`.
- **Attributes:** `id` (`sess-*`), `projectId` (FK), `agentIdentity` (`string`), `externalConversationId` (`string | null`), `status` (`active | paused | completed | abandoned`), `activeTaskId` (`string | null`, FK → `tasks`), `bootId` (`string`, server process instance ID for crash detection), `startedAt`, `lastHeartbeatAt`, `endedAt`.
- **Invariants:**
  - Technical entity; never surfaced as a primary Kanban workflow tab.
  - Supports multi-task waves within a single session: ending an active `ExecutionRun` with `keepSessionActive: true` finalizes that run (e.g., `awaiting_review`) while keeping `AgentSession.status = "active"` and clearing `activeTaskId = null` so the next `session_start({ resumeSessionId, taskId })` cleanly binds the next task and creates a fresh `ExecutionRun`.

### 3.11 `ExecutionRun`

> **Superseded (`2026-12-14`):** The orphaned V1 run rules below (`POD-10`) no longer apply. V2 starts on a clean greenfield SQLite database with no V1 → V2 import. `execution_runs.task_id` is required and there is no `legacy_task_id` column, XOR constraint, or `ORPHANED_HISTORICAL_RUN` rejection path.

- **Responsibility:** Tracks a concrete execution attempt against a `Task` inside an `AgentSession`.
- **Ownership:** `SessionService`.
- **Attributes:** `id` (`run-*`), `projectId` (FK), `sessionId` (FK → `agent_sessions`), `taskId` (required FK → `tasks`), `parentRunId` (nullable self-FK for retries/resumes), `status` (`queued | running | blocked | interrupted | awaiting_review | approved | failed`), `startedAt`, `lastActivityAt`, `completedAt`, `summary`, `result`, `error`, `blockerReason`, `touchedFilesJson`, `gitBranch`, `gitCommitSha`.
- **Invariants:**
  - **Task Reference Required:** Every `ExecutionRun` references exactly one existing V2 `Task` via `taskId` (`NOT NULL`). V2 never creates placeholder or Tombstone `Task`s.
  - Partial unique index enforces at most **one** concurrency-exclusive run (`queued | running | blocked`) per `(project_id, task_id)` (scoped to linked V2 tasks where `task_id IS NOT NULL`).
  - Startup crash recovery / lease expiry transitions any stale `running` run (whose `bootId` is dead or `lastActivityAt` exceeded lease) to `interrupted`—even when the task still exists and is active.
  - `awaiting_review → approved` requires server-verified human authorization.

### 3.12 `SessionCheckpoint`

- **Responsibility:** Structured resumability snapshot captured during or at the end/interruption of work.
- **Ownership:** `SessionService`.
- **Attributes:** `id` (`chk-*`), `projectId` (FK), `sessionId` (FK), `taskId` (FK, nullable), `runId` (FK, nullable), `objective`, `currentState`, `completedWorkJson`, `recentActionsJson`, `decisionsJson`, `assumptionsJson`, `blockersJson`, `memoryRefsJson` (`[{ entryId, revisionNumber }]`), `nextAction`, `gitBranch`, `gitHeadSha`, `staleIfPathsJson` (`[{ path, mtimeMs?, sha256? }]`), `freshness` (`valid | stale | unverified`), `createdAt`.
- **Invariants:** Append-only per session; restored checkpoints must be validated against current workspace/task/memory state before trusting. When `runId` is omitted on a task-bound session, `session_checkpoint` auto-resolves the session's active `running` `ExecutionRun` (refreshing its heartbeat/lease and populating `runId` & `taskId`); an explicit `taskId` is validated against the project and must not contradict an active run's task.

### 3.13 `ContextSnapshot` (+ `ContextRetrievalEvent`)

- **Responsibility:** Audits exactly what project context was **available**, **provided** to an agent, explicitly **retrieved** via tools, and **agent-reported referenced**.
- **Ownership:** `ContextAssembler` / `SessionService`.
- **Attributes (`ContextSnapshot`):** `id` (`ctx-*`), `projectId` (FK), `sessionId` (FK, nullable), `runId` (FK, nullable), `taskId` (nullable), `triggerType` (`session_start | context_request | resume`), `tokenBudget`, `tokenEstimate`, `truncated` (`boolean`), `availableCountsJson` (counts of active tasks, memory entries by theme, checkpoints), `providedItemsJson` (`[{ entityType, entityId, revisionNumber?, contentHash, section, tokens }]`), `createdAt`.
- **Attributes (`ContextRetrievalEvent`):** `id`, `projectId`, `sessionId?`, `runId?`, `toolName`, `queryParamsJson`, `returnedEntityIdsJson`, `agentReportedUsedIdsJson`, `attributionConfidence` (`system_observed_retrieval | agent_reported_reference`), `createdAt`.
- **Invariants:** Never equates `provided` with `used`; `ContextSnapshot` is temporary/point-in-time audit data and is never treated as authoritative `MemoryEntry`.

### 3.14 `Conversation`, `Message`, `InstructionDispatch`

- **Responsibility:** Scoped human-agent communication and reliable UI-to-agent instruction delivery.
- **Ownership:** `ConversationService`.
- **Attributes:**
  - `Conversation`: `id`, `projectId`, `scopeType` (`project | task | idea | memory | orphaned`), `scopeId`, `title`, `externalThreadId`, `createdAt`, `updatedAt`.
  - `Message`: `id`, `conversationId` (FK), `projectId`, `authorType` (`human | agent | system`), `content`, `metadataJson`, `createdAt`.
  - `InstructionDispatch`: `id`, `projectId`, `conversationId` (FK), `taskId?`, `sessionId?`, `content`, `status` (`queued | sending | delivered | delivery_unknown | acknowledged | failed`), `retryCount`, `lastAttemptAt`, `nextRetryAt`, `error`, `acknowledgedAt`, `createdAt`.
- **Invariants:** `delivery_unknown` instructions are never auto-resent without explicit human confirmation.

---

## 4. Lifecycle State Machines

```mermaid
stateDiagram-v2
    direction TB
    [*] --> queued: "Queue / Dispatch"
    queued --> running: "session_start"
    running --> interrupted: "Server crash / Lease expired"
    interrupted --> running: "session_start (resume)"
    running --> blocked: "Blocker reported"
    blocked --> queued: "Task unblocked by human"
    blocked --> interrupted: "Server restart while blocked"
    running --> awaiting_review: "session_end (work complete)"
    running --> failed: "session_end (failed)"
    interrupted --> failed: "Human cancel"
    awaiting_review --> approved: "Human approval only"
    awaiting_review --> failed: "Human rejection"
    approved --> [*]
    failed --> [*]
```
