# Kanban Gravity V2 — Target Architecture

## 1. Architectural Vision & Design Principles

Kanban Gravity V2 is designed as a **normalized, event-aware, local-first project workspace** shared by humans and AI agents. Unlike V1—which evolved around a JSON-shaped `Board` document serialized in SQLite—V2 separates bounded operational work (**Board/Tasks**), future exploration (**Ideas**), evolving structured knowledge (**Dynamic Project Memory**), durable history (**Timeline**), and agent work resumability (**Session Continuity**).

### Core Architectural Invariants

1. **Single Source of Truth per Domain Concept:** No duplicate run logs (`AgentRun` vs `ActionRun`), no unreviewed knowledge backdoors (`pinned` Notes vs `Decision`), and no polymorphic `cards` table mixing tasks, ideas, and notes.
2. **Incremental Relational Persistence:** All writes are targeted, transactional SQLite mutations (`BEGIN IMMEDIATE`) with strict SQL foreign keys and incremental FTS5 indexing—no full-board reloads or table wipes.
3. **Unbounded History, Bounded Context:** Memory, Timeline, Conversations, and Checkpoints accumulate indefinitely in SQLite without silent truncation; agents and UI retrieve paginated slices and relevance-ranked, token-budgeted context bundles.
4. **Explicit Human-in-the-Loop (HITL) Governance:** High-impact mutations (approving/deprecating canonical architectural memory, advancing tasks into `done`, running destructive deletes or local shell actions) require explicit human confirmation and server-side policy enforcement.
5. **Coherent, Minimal MCP Surface:** Organized cleanly around the 6 core domains (**Project, Tasks, Ideas, Memory, Timeline, Session**) plus scoped UI-only administrative/governance operations.

---

## 2. Domain Boundaries & Data Model

```
+-------------------------------------------------------------------+
|                           Project (1)                             |
|  id, slug, name, description, workspace_path, key_prefix, status  |
+----+-----------+-----------+-------------+-----------+------------+
     |           |           |             |           |
     v           v           v             v           v
+---------+ +--------+ +-----------+ +----------+ +-----------+
| Board/  | | Ideas  | |  Dynamic  | | Timeline | |  Session  |
| Workflow| |        | |  Memory   | |  Events  | |Continuity |
| Columns | |        | |  Entries  | |          | |           |
+----+----+ +---+----+ +-----+-----+ +----------+ +-----+-----+
     |          |            |                          |
     v          |            |                          v
+---------+     |            |                    +-----------+
|  Tasks  |<----+ (promote)  |                    |Checkpoints|
|         |<-----------------+ (provenance/links) | & Runs    |
+----+----+                                       +-----+-----+
     |                                                  |
     +-------------------+------------------------------+
                         v
               +-------------------+
               |   Conversations   |
               |   & Dispatches    |
               +-------------------+
```

### 2.1 Domain 1: Project & Workflow (`Project`, `WorkflowColumn`)

- **`Project`:** Identity and workspace binding (`id`, `name`, `description`, `workspacePath`, `keyPrefix`, `nextTaskNumber`, `nextIdeaNumber`, `status: active | archived`, `createdAt`, `updatedAt`).
- **`WorkflowColumn`:** Pipeline stages belonging strictly to a project's Task Board (`id`, `projectId`, `title`, `role: backlog | active | review | done`, `color`, `sortOrder`, `wipLimit`, `actionJson`). Ideas and Memory entries **do not** carry `columnId`.

### 2.2 Domain 2: Board & Tasks (`Task`, `ChecklistItem`, `EntityLink`, `GitLink`)

- **`Task`:** Concrete executable work (`id` e.g. `KBG-12`, `projectId`, `columnId`, `sortOrder`, `title`, `description`, `acceptanceCriteria`, `status: todo | preparing | in_progress | review | done`, `priority`, `blocked`, `blockerReason`, `assignee`, `dueDate`, `tags[]`, `linkedFiles[]`, `createdAt`, `updatedAt`, `archivedAt`).
- **`ChecklistItem`:** Normalized child rows (`id`, `taskId`, `text`, `done`, `sortOrder`) so individual items can be toggled/appended without full-array replacement races.
- **`EntityLink`:** Typed directional/symmetric links across entities (`sourceType: task|idea|memory`, `sourceId`, `targetType`, `targetId`, `relation: derived_from | relates_to | blocks | implements | evidences`). Replaces `card_links` and supports tracing Idea -> Tasks and Memory <-> Tasks.
- **`GitLink`:** Normalized branch/commit links (`id`, `projectId`, `taskId`, `runId?`, `branch`, `commitSha`, `shortSha`, `subject`, `author`, `committedAt`, `verifiedByGit: boolean`).

### 2.3 Domain 3: Ideas (`Idea`)

- **`Idea`:** Future concepts & explorations (`id` e.g. `KBG-I04`, `projectId`, `title`, `summary`, `explorationNotes`, `status: inbox | exploring | planned | converted | archived`, `priority`, `tags[]`, `pinned`, `createdAt`, `updatedAt`, `archivedAt`).
- **Promotion:** Promoting an Idea creates 1..N `Task` rows, creates `EntityLink(task, derived_from, idea)`, sets `idea.status = "converted"`, and emits a `TimelineEvent`—never deleting the original Idea.

### 2.4 Domain 4: Dynamic Project Memory (`MemoryThemeSchema`, `MemoryEntry`, `MemoryRevision`, `MemoryReviewQueue`)

Replaces both V1 `Decision` and V1 `Note` (`cards.type = "note"`):

- **Structured, Theme-Specific Memory (detailed in Section 5).**

### 2.5 Domain 5: Timeline (`TimelineEvent`)

- **`TimelineEvent`:** Append-only, uncapped project history (`id`, `projectId`, `category: milestone | decision | task | idea | memory | session | git | shell`, `eventType`, `significance: high | normal | audit`, `actorType: human | agent | system`, `actorId`, `summary`, `entityType?`, `entityId?`, `sessionId?`, `runId?`, `payloadJson`, `createdAt`).
- Agents can explicitly record significant project events (`timeline_record`), and core services emit domain events automatically. High-frequency transport state ticks (`sending`/`delivered`) stay out of the main project timeline (kept as `audit` or dispatch telemetry).

### 2.6 Domain 6: Session Continuity (`AgentSession`, `ExecutionRun`, `SessionCheckpoint`)

- **`AgentSession`:** Long-lived or resumable working session (`id`, `projectId`, `agentName`, `externalConversationId`, `status: active | paused | completed | abandoned`, `activeTaskId?`, `startedAt`, `lastHeartbeatAt`, `endedAt`).
- **`ExecutionRun`:** Unit of work on a Task within a Session (`id`, `projectId`, `sessionId`, `taskId`, `parentRunId?` [for retries], `status: queued | running | blocked | interrupted | awaiting_review | approved | failed`, `startedAt`, `lastActivityAt`, `completedAt`, `summary`, `result`, `error`, `blockerReason`, `touchedFiles[]`, `gitBranch`, `gitCommitSha`). Replaces both V1 `AgentRun` and V1 `ActionRun(agent_prompt)`.
- **`SessionCheckpoint`:** Immutable snapshot enabling reliable resume after crashes, context compaction, or multi-turn handoffs (detailed in Section 6).

### 2.7 Domain 7: Conversations & Dispatch (`Conversation`, `Message`, `InstructionDispatch`)

- **`Conversation`:** Explicit entity (`id`, `projectId`, `scopeType: project | task | idea | memory`, `scopeId?`, `title`, `externalThreadId?`, `createdAt`, `updatedAt`). Eliminates V1's `"general"` vs `"project:general"` and `cardId` vs `"card:<id>"` mismatch.
- **`Message`:** Unbounded append-only messages (`id`, `conversationId`, `projectId`, `authorType: human | agent | system`, `content`, `metadataJson`, `createdAt`).
- **`InstructionDispatch`:** Durable delivery queue (`id`, `projectId`, `conversationId`, `taskId?`, `sessionId?`, `content`, `status: queued | sending | delivered | delivery_unknown | acknowledged | failed`, `retryCount`, `lastAttemptAt`, `nextRetryAt`, `error`, `acknowledgedAt`). Preserves V1's proven `delivery_unknown` non-auto-resend invariant.

---

## 3. Core Services & Storage Responsibilities

### 3.1 Clean Layered Architecture

```
[ MCP Transport / Tool Handlers ]  <-- Zod input validation + Policy Guard (role/visibility)
               |
               v
[      Application Services     ]  <-- ProjectService, TaskService, IdeaService,
               |                       MemoryService, TimelineService, SessionService,
               |                       ConversationService, GitService, ContextAssembler
               v
[     Repository / DAO Layer    ]  <-- Normalized SQLite DAOs + FTS5 SearchService
               |                       (TransactionManager with BEGIN IMMEDIATE + WAL)
               v
[         SQLite (kanban.db)    ]  <-- Normalized tables, FKs, FTS5, schema_migrations
```

### 3.2 Storage Responsibilities (`SqliteStorage` V2)

1. **Versioned SQL Migrations (`schema_migrations` table):** Numbered forward migrations (`0001_initial.sql`, etc.) instead of `ensureColumn()` ad-hoc patches.
2. **Scoped DAOs inside `tx.runInTransaction()`:** Each service reads/writes only the rows it touches. No `readStoreFromDb()` / `deleteBoardFromDb()` full-rewrite pattern.
3. **Active Incremental FTS5 (`fts_memory`, `fts_work`):** Updated inside the same SQLite transaction whenever a `Task`, `Idea`, `MemoryEntry`, `TimelineEvent`, or `Message` is created, edited, or archived. Queries use `bm25()` ranking combined with SQL filters (`project_id`, `theme`, `status`, `archived_at IS NULL`).
4. **Pagination & Projection:** Every list/search endpoint uses cursor or `(limit, offset)` pagination and returns lightweight DTOs instead of `KanbanViewPayload` full-database dumps.

---

## 4. Agent Interaction Model & Security Guardrails

1. **Server-Side Authorization Policy:**
   - Do **not** rely solely on MCP `_meta.ui.visibility: ["app"]` to protect human-only actions.
   - Separate tool registration or attach explicit capability/actor checks:
     - Model-callable tools cannot approve/reject/deprecate high-impact memory, cannot move tasks to `role: "done"` (unless an explicit `humanConfirmed` flag/UI-only path is invoked), cannot run arbitrary shell commands, and cannot hard-delete entities.
     - If Antigravity or another MCP client supports separate client metadata or UI session tokens, verify caller context in a `ToolPolicyGuard`; otherwise split privileged UI-only tools or require a signed/ephemeral UI-host confirmation token generated at resource load time (`ui://kanban-gravity/app.html`). _(Flagged in `V2_OPEN_QUESTIONS.md` for host capability confirmation.)_
2. **Idempotency Keys:** Mutating create/record/checkpoint tools accept an optional `idempotencyKey` stored in a bounded `idempotency_keys` table (or unique column) so retried MCP calls return the original created entity instead of creating duplicates.
3. **Incremental Operations:** Array-mutating operations (`task_checklist_toggle`, `task_link_files`, `memory_enrich`) are patch/append semantics, never destructive full-array overwrites.

---

## 5. Dynamic Project Memory Architecture

### 5.1 Theme-Specific Schemas & Versioning

V2 replaces flat `Decision` + ad-hoc `Note` with **`MemoryThemeSchema`** + **`MemoryEntry`**:

- **Built-in Themes (extensible per project via schema registry):**
  1. `architecture` — `{ component, decision, alternativesConsidered[], tradeoffs[], constraints[], affectedPaths[] }`
  2. `domain_rule` — `{ ruleStatement, scope, invariants[], exceptions[], examples[] }`
  3. `convention` — `{ area, standard, rationale, lintOrCheckRule? }`
  4. `requirement` — `{ goal, userNeed, acceptanceCriteria[], nonGoals[], priority }`
  5. `constraint` — `{ kind: technical|security|compliance|runtime, statement, impact, workaround? }`
  6. `reference` (replaces V1 `Note`) — `{ topic, summary, keyFacts[], references[] }`
  7. `troubleshooting` (or `incident_lesson`) — `{ symptom, rootCause, resolution, prevention, affectedFiles[] }`
- **Schema Registry & Versioning:**
  - Each `MemoryThemeSchema` has `(themeId, schemaVersion, jsonSchema / zodValidator, approvalPolicy, contradictionKeys[])`.
  - Every `MemoryEntry` stores `(id, projectId, themeId, schemaVersion, canonicalKey, title, payloadJson, tags[], status, confidence, createdBy, approvedBy?, currentRevision, createdAt, updatedAt)`.
  - If a theme schema evolves (`v1 -> v2`), existing entries retain their `schemaVersion` until upgraded on write or migrated cleanly.

### 5.2 Memory Lifecycle & Operations

- **Statuses:** `proposed` -> `active` (human-approved or policy-auto-approved for low-risk themes) -> `deprecated` (or `superseded` with `supersededById`) / `rejected`.
- **Operations:**
  1. **Create (`memory_propose` / `memory_upsert`):** Validates `payload` against the theme's active Zod schema; runs duplicate & contradiction checks before persisting.
  2. **Enrich (`memory_enrich`):** Appends facts, examples, affected files, or provenance links to an existing entry without losing existing fields; creates a new `MemoryRevision`.
  3. **Correct (`memory_correct`):** Updates inaccurate fields with an explicit `correctionReason`, bumps `currentRevision`, and stores a full before/after diff in `MemoryRevision`.
  4. **Deprecate / Supersede (`memory_deprecate`):** Marks an entry `deprecated` or `superseded` (using V1's cycle-safe lineage check) with `deprecationReason` and optional `supersededById`.

### 5.3 Duplicate & Contradiction Detection

- **Duplicate Detection (on Create / Enrich):**
  - **Exact/Canonical Key Check:** `canonicalKey` (e.g., normalized `themeId + ":" + slug(subject/component)`).
  - **FTS5 + Token Similarity Check:** Query `fts_memory` on `title + payload` within the same `projectId` and `themeId`; if similarity exceeds threshold, return `{ duplicateCandidates: [...] }` (blocking silent duplicate creation unless `forceCreate: true` or prompting agent to use `memory_enrich` instead).
- **Contradiction Detection:**
  - **Structural Conflict Check:** When an incoming `MemoryEntry` shares `themeId` and `canonicalKey` (or overlapping `affectedPaths` / `component` / `area`) with an existing `active` entry whose assertions differ, flag `conflictStatus: "potential_conflict"` and link `MemoryConflict(entryAId, entryBId, reason, status: open | resolved)`.
  - **Human Resolution:** Surface open conflicts in the UI Memory Review Queue so humans can approve+supersede the older entry, merge them, or dismiss the conflict.

### 5.4 Provenance, Version History & Approval Policy

- **Provenance (`MemoryProvenance`):** Every entry and revision records `sourceType: agent_run | session | conversation | git_commit | human_edit`, `sourceId`, `taskId?`, `sessionId?`, `runId?`, `commitSha?`, `evidencePaths[]`, `excerpt?`.
- **Version History (`MemoryRevision`):** Immutable table `(id, entryId, revisionNumber, payloadJson, changeType: create|enrich|correct|approve|deprecate, reason, actorType, actorId, provenanceJson, createdAt)`.
- **Configurable Approval Policy per Theme:**
  - High-impact themes (`architecture`, `domain_rule`, `constraint`, `requirement`) **always** require human approval (`proposed -> active`) before becoming authoritative context—and **unlike V1 Notes, agents cannot bypass this by pinning a free-text note**.
  - Low-risk enrichment or `reference`/`troubleshooting` entries can optionally be `auto_active` (if configured by project policy) while remaining flagged as `unverified_by_human` until reviewed.

### 5.5 Targeted Retrieval (`ContextAssembler`)

- `memory_query` supports filtering by `themeId`, `status`, `tags`, `canonicalKey`, `affectedPath`, and FTS5 `bm25` query.
- `ContextAssembler` (used by `session_context` / `project_context`) matches active task tags, `linkedFiles`, `themeId`, and `EntityLink`s, strictly enforcing `tokenBudget` across **every** section (fixing V1's overflow bug) and returning provenance + `revisionNumber`.

---

## 6. Session Continuity Architecture

### 6.1 Session, Run, and Checkpoint Model

1. **Session Start (`session_start`):**
   - Registers or resumes an `AgentSession` (`agentName`, `externalConversationId`, `activeTaskId?`).
   - Automatically detects if the previous session for that task/project was interrupted (server restart or expired heartbeat lease).
   - Returns a compact **Resume Bundle**: active task state, latest `SessionCheckpoint` (with staleness check!), pending `InstructionDispatch`es, relevant `MemoryEntry` items, and recent `TimelineEvent`s.
2. **Execution Lifecycle (`ExecutionRun`):**
   - States: `queued -> running -> awaiting_review | blocked | interrupted | failed -> approved` (using declarative transition validator adapted from `src/shared/agentRunState.ts`).
   - **Startup & Lease Recovery:** On server startup (and periodically or on `session_start`), **all** `running` runs whose `lastActivityAt` exceeded `RUN_LEASE_MS` (or whose server process died, tracked via server `bootId`!) transition to `interrupted` (NOT left permanently `running` as in V1!). An `interrupted` run keeps its task unblocked-for-resume and can be cleanly resumed by `session_start` / `task_run_resume`.
3. **Structured Checkpoints (`session_checkpoint`):**
   - Agents save checkpoints at milestones, before context compaction, or on pause/block:
     - `summary`: What was accomplished.
     - `completedSteps[]` & `remainingSteps[]` (or linked checklist items).
     - `verifiedChecks[]`: `{ command, exitCode, summary, ranAt }`.
     - `touchedFiles[]`, `gitBranch`, `gitHeadSha`.
     - `staleIfPaths[]` + file content hashes/mtimes (optional) so the next session knows immediately if workspace files changed since the checkpoint.
     - `nextSafeAction`: Concrete instruction for the resuming session.
     - `openQuestions[]` / `blockerReason?`.
4. **Handoff & Resume Verification:**
   - When `session_start` or `session_get_context` loads the latest checkpoint, `GitService` / `fs` checks `gitHeadSha` and `staleIfPaths` against current workspace state and marks `checkpoint.freshness: "valid" | "stale"`. If `stale`, the resuming agent is explicitly warned which files/commits diverged so it re-verifies before continuing.

---

## 7. Simplified V2 MCP Contract

**Total V2 Model Surface: 18 core model tools** (down from 26 model + 16 app-only = 42 in V1), organized into 6 domain namespaces:

### 7.1 Project (`project_*`)

1. `project_open` _(MCP App UI entrypoint `aux_pane` + `global`)_ — Opens/focuses UI and returns lightweight project overview + workspace status (`board` summary, column topology, attention counts).
2. `project_list` — List active/archived projects.
3. `project_get_context` — Assembles targeted, strictly token-budgeted context for a project/task (active task, latest checkpoint, linked ideas, relevant active memory entries, pending instructions, recent timeline).

### 7.2 Tasks (`task_*`)

1. `task_create` — Create a task in a non-terminal column (validates column `role !== "done"`, supports `dueDate`, `assignee`, `acceptanceCriteria`, `tags`, `idempotencyKey`).
2. `task_get` — Get full task details, checklist items, links, Git refs, and run history.
3. `task_update` — Safe partial update + incremental patch operations (`addTags`, `removeTags`, `addLinkedFiles`, `toggleChecklistItem`, `setBlocked`, `restore`).
4. `task_move` — Move/reorder task across workflow columns (`allowDone` blocked unless human-confirmed).
5. `task_search` — FTS5 + faceted query (`columnId`, `status`, `blocked`, `priority`, `tags`, `assignee`, `includeArchived`, pagination).
6. `task_link_git` — Link verified Git branch/commits/modified files (`GitService`).
7. `task_archive` — Soft-archive a task (preserving links, runs, and history).

### 7.3 Ideas (`idea_*`)

 1. `idea_capture` — Capture an idea (`title`, `summary`, `tags`, `priority`, `idempotencyKey`).
 2. `idea_update` — Refine `explorationNotes`, `status` (`inbox | exploring | planned`), `tags`, `pinned`, or `archive`.
 3. `idea_search` — FTS5 + status/tag search across ideas.
 4. `idea_promote` — Convert an idea into 1..N linked tasks (`EntityLink`), keeping the idea intact with `status = "converted"`.

### 7.4 Memory (`memory_*`)

 1. `memory_list_schemas` — Return available theme schemas (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`, `reference`, `troubleshooting`) and their field definitions/approval policies.
 2. `memory_query` — Targeted FTS5 + theme/status/canonicalKey/path/tag search across structured memory entries (with optional revision history & provenance).
 3. `memory_propose` — Propose a new structured memory entry (validated against theme schema; runs duplicate & contradiction checks; starts `proposed` for governed themes).
 4. `memory_mutate` — Enrich (`enrich`), correct (`correct`), or request deprecation (`deprecate`) on an existing memory entry, creating a `MemoryRevision` with provenance (subject to theme approval rules).

### 7.5 Timeline (`timeline_*`)

 1. `timeline_query` — Paginated query over `TimelineEvent` (`category`, `significance`, `entityType`, `entityId`, `actorType`, `since`, `until`, FTS query).
 2. `timeline_record` — Allow agents/humans to record a significant milestone, architectural observation, or external event with provenance.

### 7.6 Session & Continuity (`session_*` & `instruction_*` / `conversation_*`)

 1. `session_start` — Start or resume a session (returns resume bundle + staleness check on latest checkpoint + pending instructions).
 2. `session_checkpoint` — Persist a structured `SessionCheckpoint` (and optionally update `ExecutionRun` progress/touched files).
 3. `session_end` — Complete (`awaiting_review` or `paused` or `failed`) or block an `ExecutionRun`/session, optionally advancing task stage (`role: "review"`).
 4. `conversation_post` & `conversation_read` — Post/read messages on unified `Conversation` threads (`project`, `task:<id>`, `idea:<id>`).
 5. `instruction_acknowledge` — Acknowledge pending instructions (`instruction_get_pending` folded into `session_start` / `project_get_context` or kept as lightweight read filter).

### 7.7 Scoped UI / Human-Only Operations (Protected by Policy Guard)

Instead of polluting the model tool list with 16 internal plumbing tools, V2 keeps UI-only admin & human governance behind a strict UI-channel/policy boundary:

- Project/Workflow Admin: `ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`.
- Human Governance Gates: `ui_memory_review` (approve/reject/resolve contradiction/deprecate), `ui_run_approve` (approves `awaiting_review -> approved`; does **not** silently jump into `done` without explicit `moveToDone: true`), `ui_task_delete` (explicit hard delete if ever needed, defaulting to archive).
- Internal Dispatch Telemetry: Handled by a dedicated UI-transport handler (`ui_dispatch_transition`), not exposed as model tools.
