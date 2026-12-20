# Kanban Gravity V2 — Model MCP Tool Reference (25 Tools)

Authoritative calling contract for all **25 model-accessible MCP tools**. For the 13 human-only `["app"]` UI tools and 4-tab UI map, see [ui-tools.md](./ui-tools.md).

---

## 1. Fixed Conventions (Follow Identically Every Time)

- **`externalConversationId`:** Always pass the exact conversation UUID injected by `SessionStart` (`externalConversationId: "<uuid>"`) or `<user_information>` `Conversation ID`. Omit **only** when running outside a host with no conversation ID. Never invent or alter it. (The server also auto-reads `antigravity.google/conversation_id` from request `_meta` when omitted.)
- **`agentIdentity`:** Always pass `agent:<externalConversationId>` (e.g., `agent:84c63b31-0c7b-4334-bc2b-4b0b42fbccc3`). When no conversation ID exists, always pass literally **`Antigravity_AI`**. This matches the server's exact `actorId` attribution and default when `agentIdentity` is omitted on `session_start`. Never invent custom slugs or change identity mid-session.
- **`projectId` & `workspacePath`:** Always pass `projectId` directly when known (e.g., from `SessionStart`). When using `workspacePath`, pass the exact normalized project root directory (strict exact match — no parent/subdirectory fallback). Omitting both when multiple active projects exist throws `VALIDATION_ERROR` listing available projects.
- **`format`:** Optional on all 25 tools (`"toon" | "json"`, default **`"toon"`**). Keep `"toon"` unless strict JSON is required.
- **`detail`:** Defaults to **`"index"`** on `task_search`, `idea_search`, `timeline_query` (`"index" | "full"`, default limit `50`) and on `memory_query` (`"index" | "entry"`, auto-upgrades to `"entry"` when `entryId` is given).
- **`idempotencyKey`:** Optional `1..128` char string supported on `task_create`, `memory_propose`, `session_checkpoint`, and `conversation_post` to prevent duplicate writes on retries.

---

## 2. Project & Context (3 Tools)

| Tool | Required Args | Optional Args & Enums | Returns & Key Behavior |
| :--- | :--- | :--- | :--- |
| `project_open` | *(none)* | `projectId`, `workspacePath`, `format` | **Opens/focuses the MCP App UI** (`aux_pane` / `global`). Returns `{ project, columns, gitSnapshot, counts, attention }` (`blockedTasks`, `awaitingReviewRuns`, `proposedMemoryCount`, `openConflictCount`, `attentionInstructions`). Use this to discover valid `columnId` + `role` values. |
| `project_list` | *(none)* | `includeArchived` (`boolean`), `workspacePath`, `format` | Returns `{ activeProjectId, matchedProjectId?, projects }`. Skip when `SessionStart` already provided `projectId`. |
| `project_get_context` | *(none)* | `projectId`, `workspacePath`, `taskId`, `sessionId`, `runId`, `triggerType` (`"session_start" \| "context_request" \| "resume"`), `tokenBudget` (`200..128000`), `format` | Read-only bounded orientation. Assembles & persists flat `ContextSnapshot v2` (`<= 8 KB` inline) with `availableCounts` and `pendingInstructions`. Does **not** create an `AgentSession` or `ExecutionRun`. |

---

## 3. Tasks (6 Tools)

Shared enums:

- `priority`: `"low" | "medium" | "high" | "critical"`
- `stageRole` (`WorkflowColumn.role`): `"backlog" | "active" | "review" | "done"`
- `EntityLink.targetType`: `"task" | "idea" | "memory"`
- `EntityLink.relation`: `"derived_from" | "implements" | "relates_to" | "blocks" | "evidences" | "depends_on" | "refines"`

| Tool | Required Args | Optional Args & Enums | Returns & Key Behavior |
| :--- | :--- | :--- | :--- |
| `task_create` | **`title`** | `projectId`, `columnId` (non-`done`, defaults to first `backlog` column), `description`, `acceptanceCriteria`, `priority`, `tags` (`string[]`), `linkedFiles` (`string[]`), `linkedMemoryIds` (`string[]`), `checklist` (`string[]`), `assignee` (`string \| null`), `dueDate` (ISO-8601 with offset \| `null`), `idempotencyKey`, `format` | Creates task in a non-`done` column and atomically links `linkedMemoryIds`. Returns `{ task }`. |
| `task_get` | **`taskId`** | `projectId`, `format` | Returns full task, `checklistItems`, `entityLinks`, `runs`, and `latestCheckpoint`. |
| `task_update` | **`taskId`** | `projectId`, `title`, `description`, `acceptanceCriteria`, `priority`, `assignee`, `dueDate`, `addTags`, `removeTags`, `addLinkedFiles`, `removeLinkedFiles`, `addChecklistItems` (`string[]`), `toggleChecklistItemIds` (`string[]`), `removeChecklistItemIds` (`string[]`), `addLinks` (`TaskLinkInput[]`), `removeLinks` (`string[]` of **link IDs**), `blocked` (`boolean`), `blockerReason` (`string \| null`, **required non-empty when `blocked: true`**), `archived` (`boolean`), `format` | Atomically patches fields, checklists, links, block state, or archival. Returns `{ task, stageRole }`. There is **no separate `task_link` tool**. |
| `task_move` | **`taskId`**, **`targetColumnId`** | `projectId`, `targetOrder` (`int >= 0`), `format` | Moves/reorders across non-`done` columns. **Rejects moving into OR out of a `done`-role column** (`FORBIDDEN`). Returns `{ task, fromColumnId, toColumnId, stageRole }`. |
| `task_search` | *(none)* | `projectId`, `query`, `columnId`, `stageRole`, `blocked`, `priority`, `tag`, `assignee`, `includeArchived`, `detail` (`"index"` default \| `"full"`), `limit` (`1..200`), `offset`, `format` | FTS5 + facet search. Compact index by default (`{ detail, total, tasks }`). |
| `task_link_git` | **`taskId`** | `projectId`, `files` (`string[]`), `format` | Read-only Git inspection on `project.workspacePath`; appends `files` to `linkedFiles` and records a `git` timeline event. Returns `{ task, gitSnapshot, addedFiles }`. |

**`addLinks` / `removeLinks` canonical example:**

```json
{
  "projectId": "prj_...",
  "taskId": "KBG-42",
  "toggleChecklistItemIds": ["chk_1"],
  "addLinks": [
    { "targetType": "memory", "targetId": "mem_abc", "relation": "implements" },
    { "targetType": "task", "targetId": "KBG-40", "relation": "depends_on" }
  ],
  "removeLinks": ["lnk_old_id"]
}
```

---

## 4. Ideas (4 Tools)

Shared enum: `status`: `"captured" | "exploring" | "promoted" | "archived"`.

| Tool | Required Args | Optional Args & Enums | Returns & Key Behavior |
| :--- | :--- | :--- | :--- |
| `idea_capture` | **`title`** | `projectId`, `summary`, `explorationNotes`, `tags` (`string[]`), `priority`, `pinned` (`boolean`), `format` | Captures an Idea outside Board lanes (`status: "captured"`). Returns `{ idea }`. |
| `idea_update` | **`ideaId`** | `projectId`, `title`, `summary`, `explorationNotes`, `status`, `priority`, `tags`, `pinned`, `archived` (`boolean`), `format` | Refines notes/status or archives/restores (restoring returns `promoted` if linked tasks exist, else `captured`/`exploring`). Returns `{ idea }`. |
| `idea_search` | *(none)* | `projectId`, `query`, `status`, `tag`, `pinnedOnly`, `includeArchived`, `detail` (`"index"` default \| `"full"`), `limit` (`1..200`), `offset`, `format` | FTS5 + facet search across ideas. `detail: "full"` also includes `entityLinks`. |
| `idea_promote` | **`ideaId`**, **`tasks`** (`1..20` drafts) | `projectId`, `targetColumnId` (non-`done`), `format` | Creates `1..20` linked tasks with `derived_from` links while preserving the Idea (`status: "promoted"`). Can be called multiple times for phased breakdowns. Each draft: `{ title, description?, columnId?, priority?, tags?, acceptanceCriteria? }` (do not mix conflicting `targetColumnId` and per-task `columnId`). |

**`idea_promote` canonical example:**

```json
{
  "projectId": "prj_...",
  "ideaId": "KBG-I3",
  "targetColumnId": "col_backlog",
  "tasks": [
    {
      "title": "Add cursor pagination to timeline export",
      "acceptanceCriteria": "Supports (createdAt, id) keyset pagination with limit <= 100",
      "priority": "high",
      "tags": ["timeline", "api"]
    }
  ]
}
```

---

## 5. Project Memory (4 Tools + 7 Strict Theme Schemas)

Shared enums:

- `statuses`: `"proposed" | "active" | "deprecated" | "superseded" | "rejected"`
- `reliabilities`: `"observed" | "verified" | "approved"`
- `memory_mutate.op`: `"enrich" | "correct" | "deprecate" | "restore"`

| Tool | Required Args | Optional Args & Enums | Returns & Key Behavior |
| :--- | :--- | :--- | :--- |
| `memory_list_themes` | *(none)* | `projectId`, `includeInactive` (`boolean`), `format` | Lists registered memory themes, schema versions, and approval policies. Not needed for the 7 built-in themes below. |
| `memory_query` | *(none)* | `projectId`, `entryId`, `query`, `themes` (`string[]`), `statuses`, `reliabilities`, `includeObserved` (`boolean`), `taskId`, `affectedPaths` (`string[]`), `tags`, `detail` (`"index"` default \| `"entry"`), `includeRevisions`, `includeConflicts`, `includeAllOpenConflicts`, `limit` (`1..50`), `offset`, `tokenBudget` (`200..50000`), `sessionId`, `runId`, `snapshotId`, `format` | Layered FTS5 + facet search. Passing `entryId` auto-upgrades `detail` to `"entry"`. Passing `sessionId` or `runId` logs system retrieval attribution automatically. |
| `memory_propose` | **`themeId`**, **`title`**, **`payload`**, **`provenance`** | `projectId`, `tags`, `replacesEntryId`, `forceCreate` (`boolean`), `idempotencyKey`, `format` | Validates `payload` strictly against theme schema and runs 4-layer duplicate/conflict detection. Governed themes create `proposed` entries for human review; operational themes can verify with evidence. |
| `memory_mutate` | **`entryId`**, **`op`**, **`changeReason`**, **`provenance`** | `projectId`, `payloadPatch`, `title`, `tags`, `targetRevision` (for `restore`), `expectedRevision` (optimistic concurrency), `supersededById`, `format` | `enrich` adds non-contradictory detail; `correct` stages a governed proposal when targeting `approved` memory; `deprecate` works on **`active`** entries only (never `proposed`); `restore` restores deprecated entries. |

### Strict `MemoryProvenance` Schema (Required on `memory_propose` & `memory_mutate`)

Validated with `.strict()` — unknown keys are rejected:

- **`sourceType`** (required): `"task" | "idea" | "session" | "run" | "git_commit" | "manual" | "conflict_resolution" | "system"`
- **`sourceId`** (required): Non-empty identifier of the source (e.g., task ID `"KBG-42"`, session ID, commit SHA, or `"Antigravity_AI"`).
- Optional fields: `taskId`, `sessionId`, `runId`, `commitSha`, `evidencePaths` (`string[]`, default `[]`), `excerpt` (`string`, max 500 chars).

### Built-In Memory Themes (7) & Strict `payload` Schemas

All 7 built-in schemas use `z.object(...).strict()` — **unknown keys are rejected**:

| `themeId` | Policy | Required `payload` Fields | Optional `payload` Fields (Defaults) |
| :--- | :--- | :--- | :--- |
| `architecture` | `approval_required` | **`component`**, **`decision`** | `alternativesConsidered: string[]`, `tradeoffs: string[]`, `constraints: string[]`, `affectedPaths: string[]` |
| `domain_rule` | `approval_required` | **`domain`**, **`ruleName`**, **`ruleStatement`** | `invariants: string[]`, `exceptions: string[]`, `examples: string[]` |
| `convention` | `approval_required` | **`area`**, **`topic`**, **`standard`**, **`rationale`** | `enforcementHint?: string` |
| `requirement` | `approval_required` | **`capability`**, **`scope`**, **`goal`**, **`priority`** (`"low" \| "medium" \| "high" \| "critical"`) | `acceptanceCriteria: string[]`, `nonGoals: string[]` |
| `constraint` | `approval_required` | **`kind`** (`"technical" \| "security" \| "compliance" \| "runtime"`), **`subject`**, **`statement`**, **`impact`** | `workaround?: string` |
| `reference` | `verify_with_evidence` | **`topic`**, **`summary`** | `system?: string`, `keyFacts: string[]`, `references: string[]` |
| `troubleshooting` | `verify_with_evidence` | **`symptomKey`**, **`component`**, **`symptom`**, **`rootCause`**, **`resolution`**, **`prevention`** | `affectedPaths: string[]` |

**`memory_propose` canonical example:**

```json
{
  "projectId": "prj_...",
  "themeId": "troubleshooting",
  "title": "Exact workspacePath required for multi-project resolution",
  "payload": {
    "symptomKey": "workspace-path-not-found-subdir",
    "component": "workspaceMatcher",
    "symptom": "project_open returns NOT_FOUND when passed a subdirectory path",
    "rootCause": "Workspace matching enforces strict exact normalized root equality",
    "resolution": "Pass projectId from SessionStart or exact project root workspacePath",
    "prevention": "Never pass nested subdirectories as workspacePath",
    "affectedPaths": ["src/server/services/workspaceMatcher.ts"]
  },
  "tags": ["mcp", "workspace"],
  "provenance": {
    "sourceType": "task",
    "sourceId": "KBG-35",
    "taskId": "KBG-35",
    "evidencePaths": ["src/server/services/workspaceMatcher.ts"]
  }
}
```

---

## 6. Timeline (2 Tools)

Shared enums:

- `category`: `"project" | "task" | "idea" | "memory" | "decision" | "session" | "git" | "shell"`
- `significance`: `"milestone" | "normal" | "audit"` (default `"normal"`)
- `actorType`: `"human" | "agent" | "system"`
- `entityType`: `"project" | "task" | "idea" | "memory" | "session" | "run"`

| Tool | Required Args | Optional Args & Enums | Returns & Key Behavior |
| :--- | :--- | :--- | :--- |
| `timeline_query` | *(none)* | `projectId`, `category`, `significance`, `actorType`, `entityType`, `entityId`, `search`, `detail` (`"index"` default \| `"full"`), `limit` (`1..100`), `offset`, `cursor` (`{ createdAt, id }`), `format` | Queries uncapped append-only history. Returns `{ detail, items, nextCursor }`. Pass `nextCursor` back as `cursor` for keyset pagination. |
| `timeline_record` | **`category`**, **`summary`** | `projectId`, `eventType` (default `"agent_observation"`), `significance` (default `"normal"`), `entityType`, `entityId`, `sessionId`, `runId`, `payload` (JSON object), `format` | Appends a milestone or high-signal observation. Never use for chat chatter or routine edits. Returns `{ event }`. |

---

## 7. Sessions & Communication (6 Tools)

Shared enums:

- `session_end.outcome`: `"awaiting_review" | "paused" | "blocked" | "failed"`
- `scopeType`: `"project" | "task" | "idea" | "memory"`
- `instructionStates`: `"queued" | "sending" | "delivered" | "delivery_unknown" | "acknowledged" | "failed"`

| Tool | Required Args | Optional Args & Enums | Returns & Key Behavior |
| :--- | :--- | :--- | :--- |
| `session_start` | *(none)* | `projectId`, `workspacePath`, `taskId` (**always pass for tracked task work**), `resumeSessionId`, `agentIdentity` (pass `agent:<conversationId>` or `Antigravity_AI`; defaults identically on server), `externalConversationId`, `gitBranch`, `gitCommitSha`, `tokenBudget`, `format` | Starts/resumes `AgentSession` + `ExecutionRun` (returns `run: null` + `warning` if `taskId` omitted), checks checkpoint freshness (`"valid" \| "stale" \| "unverified"` + `stalenessReasons`), and returns `{ session, run, checkpoint, freshness, stalenessReasons, contextSnapshotId, context, pendingInstructions, alreadyActive }`. |
| `session_checkpoint` | **`sessionId`**, **`nextAction`** | `projectId`, `runId` (auto-resolved if omitted), `taskId`, `objective`, `currentState`, `completedWork` (`string[]`), `recentActions` (`{ action, outcome, timestamp }[]`), `decisions` (`{ summary, memoryEntryId? }[]`), `assumptions` (`string[]`), `blockers` (`string[]`), `memoryRefs` (`{ entryId, revisionNumber }[]`), `gitBranch`, `gitHeadSha`, `staleIfPaths` (`{ path, mtimeMs?, sha256? }[]`), `touchedFiles` (`string[]`), `idempotencyKey`, `format` | Persists resumable checkpoint, refreshes run lease heartbeat, and records agent-reported memory attribution. |
| `session_end` | **`sessionId`**, **`outcome`**, **`summary`** | `projectId`, `runId`, `keepSessionActive` (`boolean`, set `true` to chain next task on same session), `result`, `error`, `blockerReason`, `nextAction`, `touchedFiles` (`string[]`), `format` | Finalizes `ExecutionRun` (+ final checkpoint) and closes session (unless `keepSessionActive: true`). **Does NOT move the task's board column** — call `task_move` explicitly. |
| `conversation_post` | **`scopeType`**, **`content`** | `projectId`, `scopeId` (required for `task \| idea \| memory`; `null`/omitted for `project`), `metadata` (JSON object), `idempotencyKey`, `format` | Appends an agent message to the scoped Kanban Chat thread. |
| `conversation_read` | *(none)* | `projectId`, `scopeType`, `scopeId`, `conversationId`, `listThreads` (`boolean`), `includeInstructions` (`boolean`), `instructionStates`, `limit` (`1..200`), `offset`, `format` | Reads paginated thread messages, thread list (`listThreads: true`), and/or `InstructionDispatch` items (`includeInstructions: true`). |
| `instruction_acknowledge` | **`instructionId`** | `projectId`, `sessionId`, `format` | Marks a human UI `InstructionDispatch` as `acknowledged`. Returns `{ instruction }`. |

**Tracked task + multi-task wave canonical sequence:**

```json
// 1) Start task A
{ "projectId": "prj_...", "taskId": "KBG-41", "agentIdentity": "agent:<uuid>", "externalConversationId": "<uuid>" }

// 2) Save checkpoint before finishing task A
{
  "projectId": "prj_...",
  "sessionId": "ses_...",
  "objective": "Implement cursor pagination",
  "currentState": "Implementation and unit tests passing",
  "completedWork": ["Added keyset cursor query", "Added unit tests"],
  "decisions": [{ "summary": "Keyset (createdAt, id) over OFFSET", "memoryEntryId": "mem_123" }],
  "memoryRefs": [{ "entryId": "mem_123", "revisionNumber": 2 }],
  "touchedFiles": ["src/server/services/TimelineService.ts"],
  "staleIfPaths": [{ "path": "src/server/services/TimelineService.ts" }],
  "nextAction": "Move KBG-41 to review and start KBG-42"
}

// 3) Move KBG-41 to review column explicitly via task_move, then finalize run & keep session open:
{ "projectId": "prj_...", "sessionId": "ses_...", "outcome": "awaiting_review", "keepSessionActive": true, "summary": "KBG-41 ready for human review", "touchedFiles": ["src/server/services/TimelineService.ts"] }

// 4) Bind task B on the same session:
{ "projectId": "prj_...", "resumeSessionId": "ses_...", "taskId": "KBG-42", "agentIdentity": "agent:<uuid>", "externalConversationId": "<uuid>" }
```

---

## 8. Common Error Codes & Recovery

| Error Code | Typical Cause | Immediate Fix |
| :--- | :--- | :--- |
| `VALIDATION_ERROR` | Missing required field, unknown key in strict schema (`payload` / `provenance`), `blocked: true` without `blockerReason`, ambiguous multi-project call without `projectId`/`workspacePath` | Inspect error `details`; pass exact required fields/enums and explicit `projectId`. |
| `INVALID_MEMORY_SCHEMA` | `memory_propose` / `memory_mutate` payload violates one of the 7 strict theme schemas | Match exact required/optional keys from Section 5. |
| `FORBIDDEN` | Agent attempted a human-only action (e.g., moving into/out of a `done` column) | Stop at `review` / `awaiting_review` and direct the human to the UI action in [ui-tools.md](./ui-tools.md). |
| `NOT_FOUND` | Unknown entity ID or non-exact `workspacePath` (e.g., subdirectory) | Pass exact `projectId` or normalized project root; verify entity ID via search. |
| `CONFLICT` | Optimistic `expectedRevision` mismatch, duplicate canonical key, or conflicting `memory_propose` | Re-read entry (`memory_query({ entryId })`) and use `memory_mutate(op: "enrich" \| "correct")`. |
| `ORPHAN_ENTITY_LINK` / `CYCLE_DETECTED` | `addLinks` targets a missing/cross-project entity or introduces a `blocks`/`depends_on` cycle | Verify target entity exists in the same project and remove cyclic dependency. |
