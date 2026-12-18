# Kanban Gravity V2 — MCP Tool & Theme Reference

## 1. Model-Accessible Tools (25)

> **Output Format & Progressive Detail Defaults:**
>
> - All 25 model-accessible tools accept optional `format?: "toon" | "json"` and default to **`"toon"`** (compact Token-Oriented Object Notation) to keep responses inline (`<= 8 KB`) and minimize token usage. Pass `format: "json"` only when strict JSON is required.
> - Search tools (`task_search`, `idea_search`, `timeline_query`, `memory_query`) default to compact **`detail: "index"`** (pass `detail: "full"` or `detail: "entry"` / `entryId` only for targeted drill-down).

### Project & Context (3)

| Tool | Key Arguments | Purpose |
| :-------------------- | :------------------------------------------------------------------------------ | :------------------------------------------------------------------- |
| `project_open` | `projectId?`, `workspacePath?` | Open/focus the MCP App UI (`aux_pane` / `global`) & return overview. |
| `project_list` | `includeArchived?`, `workspacePath?` | List projects with summary counts, metadata, and exact `matchedProjectId` when `workspacePath` is supplied. |
| `project_get_context` | `projectId?`, `workspacePath?`, `taskId?`, `sessionId?`, `runId?`, `triggerType?`, `tokenBudget?` | Assemble bounded, traceable project context and store a snapshot. |

### Tasks (6)

| Tool | Key Arguments | Purpose |
| :-------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------- |
| `task_create` | `projectId?`, `columnId?`, `title`, `description?`, `acceptanceCriteria?`, `priority?`, `tags?`, `linkedFiles?`, `linkedMemoryIds?`, `checklist?`, `assignee?`, `dueDate?` | Create a task in a non-`done` workflow column (atomically links `linkedMemoryIds`). |
| `task_get` | `projectId?`, `taskId` | Fetch full task, checklist, entity links, runs, and latest checkpoint. |
| `task_update` | `projectId?`, `taskId`, `title?`, `description?`, `acceptanceCriteria?`, `priority?`, `assignee?`, `dueDate?`, `addTags?`, `removeTags?`, `addLinkedFiles?`, `removeLinkedFiles?`, `addChecklistItems?`, `toggleChecklistItemIds?`, `removeChecklistItemIds?`, `addLinks?`, `removeLinks?`, `blocked?`, `blockerReason?`, `archived?` | Atomically patch task fields, arrays, checklist items, polymorphic entity links (`{ targetType, targetId, relation? }`), or block state. |
| `task_move` | `projectId?`, `taskId`, `targetColumnId`, `targetOrder?` | Move/reorder across columns (`done` columns rejected for agents). |
| `task_search` | `projectId?`, `query?`, `columnId?`, `stageRole?`, `blocked?`, `priority?`, `tag?`, `assignee?`, `includeArchived?`, `detail?` (`"index"` default \| `"full"`), `limit?`, `offset?`, `format?` | FTS5 + facet search across tasks (compact index by default). |
| `task_link_git` | `projectId?`, `taskId`, `files?` | Read-only Git inspection linking branch/files to a task. |

### Ideas (4)

| Tool | Key Arguments | Purpose |
| :------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------- |
| `idea_capture` | `projectId?`, `title`, `summary?`, `explorationNotes?`, `tags?`, `priority?`, `pinned?` | Capture a new Idea outside Kanban board lanes. |
| `idea_update` | `projectId?`, `ideaId`, `title?`, `summary?`, `explorationNotes?`, `status?`, `priority?`, `tags?`, `pinned?`, `archived?` | Refine idea status/notes or archive/restore. |
| `idea_search` | `projectId?`, `query?`, `status?`, `tag?`, `pinnedOnly?`, `includeArchived?`, `detail?` (`"index"` default \| `"full"`), `limit?`, `offset?`, `format?` | Search ideas by text, status, tags, or pinned flag (compact index by default). |
| `idea_promote` | `projectId?`, `ideaId`, `targetColumnId?`, `tasks` | Promote an Idea into `1..N` linked tasks with `derived_from` links. |

### Project Memory (4)

| Tool | Key Arguments | Purpose |
| :------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------- |
| `memory_list_themes` | `projectId?`, `includeInactive?` | List active memory themes, schemas, versions, and approval policies. |
| `memory_query` | `projectId?`, `entryId?`, `query?`, `themes?`, `statuses?`, `reliabilities?`, `includeObserved?`, `taskId?`, `affectedPaths?`, `tags?`, `detail?`, `includeRevisions?`, `includeConflicts?`, `limit?`, `offset?`, `tokenBudget?`, `sessionId?`, `runId?`, `snapshotId?` | Layered FTS5 + facet query across project memory. |
| `memory_propose` | `projectId?`, `themeId`, `title`, `payload`, `tags?`, `provenance?`, `replacesEntryId?`, `forceCreate?`, `idempotencyKey?` | Propose structured memory with 4-layer duplicate/conflict detection. |
| `memory_mutate` | `projectId?`, `entryId`, `op`, `payloadPatch?`, `title?`, `tags?`, `targetRevision?`, `expectedRevision?`, `supersededById?`, `changeReason?`, `provenance?` | Enrich, correct, deprecate, or restore memory (stages governed edits). |

### Timeline (2)

| Tool | Key Arguments | Purpose |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------ |
| `timeline_query` | `projectId?`, `category?`, `significance?`, `actorType?`, `entityType?`, `entityId?`, `search?`, `detail?` (`"index"` default \| `"full"`), `limit?`, `offset?`, `cursor?`, `format?` | Query append-only project or entity timeline events (compact index by default). |
| `timeline_record` | `projectId?`, `category`, `eventType`, `significance?`, `summary`, `entityType?`, `entityId?`, `sessionId?`, `runId?`, `payload?` | Record a milestone or structured observation on the timeline. |

### Session & Communication (6)

| Tool | Key Arguments | Purpose |
| :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session_start` | `projectId?`, `workspacePath?`, `taskId?`, `resumeSessionId?`, `agentIdentity`, `externalConversationId?`, `gitBranch?`, `gitCommitSha?`, `tokenBudget?` | Start/resume a tracked session & `ExecutionRun` (pass `taskId` to bind; returns `warning` if omitted), check freshness, and load context. |
| `session_checkpoint` | `projectId?`, `sessionId`, `runId?`, `taskId?`, `objective?`, `currentState?`, `completedWork?`, `recentActions?`, `decisions?`, `assumptions?`, `blockers?`, `memoryRefs?`, `nextAction`, `touchedFiles?`, `idempotencyKey?` | Persist resumable progress, auto-resolve active run if `runId` omitted, and refresh run lease heartbeat. |
| `session_end` | `projectId?`, `sessionId`, `runId?`, `keepSessionActive?`, `outcome`, `summary`, `result?`, `error?`, `blockerReason?`, `nextAction?`, `touchedFiles?` | Close a run/session (`awaiting_review \| paused \| blocked \| failed`); set `keepSessionActive: true` to chain the next task on the same session. |
| `conversation_post` | `projectId?`, `scopeType`, `scopeId?`, `content`, `metadata?`, `idempotencyKey?` | Append a message to a project/task/idea/memory thread. |
| `conversation_read` | `projectId?`, `scopeType?`, `scopeId?`, `conversationId?`, `listThreads?`, `includeInstructions?`, `instructionStates?`, `limit?`, `offset?` | Read messages, thread list, and pending instructions. |
| `instruction_acknowledge` | `projectId?`, `instructionId`, `sessionId?` | Acknowledge receipt of a UI-dispatched instruction. |

---

## 2. Built-In Memory Themes (7) & Strict `payload` Schemas

All 7 built-in schemas are validated strictly (`z.object(...).strict()` — unknown keys are rejected). Supplying exact fields below lets you call `memory_propose` directly without an extra `memory_list_themes` round-trip.

| Theme ID | Policy | Required `payload` Fields | Optional `payload` Fields (Defaults) |
| :---------------- | :--------------------- | :----------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------- |
| `architecture` | `approval_required` | `component`, `decision` | `alternativesConsidered: string[]`, `tradeoffs: string[]`, `constraints: string[]`, `affectedPaths: string[]` |
| `domain_rule` | `approval_required` | `domain`, `ruleName`, `ruleStatement` | `invariants: string[]`, `exceptions: string[]`, `examples: string[]` |
| `convention` | `approval_required` | `area`, `topic`, `standard`, `rationale` | `enforcementHint?: string` |
| `requirement` | `approval_required` | `capability`, `scope`, `goal`, `priority` (`"low" \| "medium" \| "high" \| "critical"`) | `acceptanceCriteria: string[]`, `nonGoals: string[]` |
| `constraint` | `approval_required` | `kind` (`"technical" \| "security" \| "compliance" \| "runtime"`), `subject`, `statement`, `impact` | `workaround?: string` |
| `reference` | `verify_with_evidence` | `topic`, `summary` | `system?: string`, `keyFacts: string[]`, `references: string[]` |
| `troubleshooting` | `verify_with_evidence` | `symptomKey`, `component`, `symptom`, `rootCause`, `resolution`, `prevention` | `affectedPaths: string[]` |

> **Identity & Correlation Conventions:**
>
> - **`agentIdentity`**: Use a stable caller identifier such as `agent:<conversationId>` (or a consistent agent slug) across `session_start` / `session_checkpoint` / `session_end`.
> - **`externalConversationId`**: Pass the host Antigravity `conversationId` when known (the MCP server also auto-reads `antigravity.google/conversation_id` from request `_meta`). This allows the bundled `Stop` hook to detect uncheckpointed active runs for the current conversation only.
> - **Workspace Resolution**: Passing `workspacePath` performs a **strict exact normalized path match** against active projects (no parent/ancestor fallback). Omitting both `projectId` and `workspacePath` when multiple active projects exist raises an explicit `ValidationError` listing available projects.

---

## 3. Privileged Human-Only UI Tools (12 — Never Call From Model)

These tools are isolated to `visibility: ["app"]` and enforced server-side:

- Project & Workflow Admin: `ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`
- Governance & Approvals: `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_run_shell_action`
- Chat Dispatch Transport: `ui_instruction_queue`, `ui_dispatch_transition`
