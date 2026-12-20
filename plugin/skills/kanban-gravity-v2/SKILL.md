---
name: kanban-gravity-v2
description: >-
  Autonomous operating guide for Kanban Gravity V2 across all 25 model MCP tools.
  Use whenever working in a tracked workspace or when the user asks to open the
  Kanban board/UI, inspect project status or blockers, create/update/move/link
  tasks, capture or promote ideas, query/propose/correct 7-theme project memory,
  start/checkpoint/resume/end tracked coding sessions, audit or record timeline
  milestones, or read/reply to scoped Kanban Chat threads and UI instructions.
---

# Kanban Gravity V2 — Autonomous Agent Playbook

Kanban Gravity V2 is a local-first shared workspace between a **Human Supervisor** and **Autonomous Coding Agents**: Kanban **Board** (execution), **Ideas** (pre-board exploration), **7-Theme Project Memory** (governed + operational knowledge), **Timeline** (uncapped audit ledger), **Scoped Chat**, and **Resumable Sessions**.

## Reference Documentation (Read On Demand)

- **[references/mcp-tools.md](./references/mcp-tools.md)** — **Read once before calling tools** whose parameters you do not already hold in context. Contains fixed identity conventions (`agent:<conversationId>` / `Antigravity_AI`, `externalConversationId`), all **25 model tools** (required/optional args, enums, nested schemas, return shapes), all **7 strict memory theme `payload` schemas**, inline canonical call examples, and error codes.
- **[references/ui-tools.md](./references/ui-tools.md)** — **Read only when guiding the human in the UI** or handling human-only actions. Documents the 4-tab MCP App UI (`Overview | Work | Project Memory | Chat`) and all **13 `["app"]`-only `ui_*` tools** (knowledge base only — never call them).

---

## 1. Entity & Lifecycle Decision Matrix

Choose the exact entity for each kind of information so every surface stays high-signal:

| Need / Information | Entity | Lifecycle / Rules | Tools | Do NOT Put Here |
| :--- | :--- | :--- | :--- | :--- |
| **Actionable work on the Board** | `Task` (`<PREFIX>-<N>`) | Stage = `WorkflowColumn.role` (`backlog \| active \| review \| done`); transversal `blocked` + `blockerReason` (no "Blocked" column); `archivedAt` keeps history | `task_search`, `task_create`, `task_get`, `task_update`, `task_move`, `task_link_git` | Speculative brainstorms or cross-session durable rules |
| **Future / exploratory concept** | `Idea` (`<PREFIX>-I<N>`) | `captured → exploring → promoted → archived`; no internal checklists; **multi-promotion allowed** (`promoted → promoted`) with `derived_from` links intact | `idea_search`, `idea_capture`, `idea_update`, `idea_promote` | Active sprint checklists or `ExecutionRun` tracking |
| **Canonical project policy** (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) | `Memory` (Governed) | `approval_required`: proposals start `proposed` until human approves (`approved`); immutable `MemoryRevision` history | `memory_list_themes`, `memory_query`, `memory_propose`, `memory_mutate` | Ephemeral task status, raw chat logs, or unverified guesses |
| **Working engineering knowledge** (`reference`, `troubleshooting`) | `Memory` (Operational) | `verify_with_evidence`: auto-verifiable with provenance (`verified`); replaces standalone Notes (`POD-04`) | `memory_query`, `memory_propose`, `memory_mutate` | Unresolved speculation or policy overrides |
| **Short-term execution handoff** | `SessionCheckpoint` | Belongs to `AgentSession` / `ExecutionRun` (`queued \| running \| blocked \| interrupted \| awaiting_review \| approved \| failed`); freshness-checked on resume | `session_start`, `session_checkpoint`, `session_end` | Permanent architecture policy (promote durable rules to `Memory`) |
| **Significant project ledger** | `TimelineEvent` | Uncapped, append-only (`milestone \| normal \| audit`), cursor-paginated `(createdAt, id)` | `timeline_query`, `timeline_record` | Chat messages, transport ticks, routine edits, read-only lookups |
| **Human–agent discussion** | `Conversation` / `InstructionDispatch` | Scoped to `project \| task \| idea \| memory`; instructions track delivery through `acknowledged` | `conversation_read`, `conversation_post`, `instruction_acknowledge` | Structured policy (`Memory`) or task state (`Task`) |

---

## 2. How Context Assembly & Checkpoint Freshness Work

SQLite state does **not** enter your prompt automatically. Pull bounded, traceable context on demand with `project_get_context` (read-only) or `session_start` (tracked execution).

`ContextAssembler` builds a flat **`ContextSnapshot v2`** (`<= 8 KB` inline in TOON by default; `defaultTokenBudget = 6000`) in strict priority order:

1. **`project_instructions`** — Project identity, description, `keyPrefix`, `workspacePath`.
2. **`session_checkpoint`** — Latest resumable checkpoint (`objective`, `currentState`, `completedWork`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `nextAction`) plus **`freshness`** and **`stalenessReasons`**.
3. **`focused_task`** — Active task description, `acceptanceCriteria`, `stageRole`, blockers, tags, `linkedFiles`.
4. **`project_memory`** — **Only** `active` entries with `approved` or `verified` reliability (`proposed`, `rejected`, and `superseded` entries are excluded automatically).
5. **`active_tasks`** — Summary of other active project tasks to prevent duplicate or conflicting work.

Inspect **`availableCounts`** (active tasks and memory entries per theme). Only drill down with targeted `memory_query` / `task_search` (`detail: "index"` default) when `availableCounts` or `truncated: true` shows relevant items outside the budget.

### Handling Checkpoint `freshness` Verdicts

| Verdict | Meaning | Required Agent Action |
| :--- | :--- | :--- |
| **`valid`** | Git HEAD, tracked files, task column/block state, and referenced memory revisions match the checkpoint. | Resume directly from `nextAction` without repeating `completedWork`. |
| **`stale`** | One or more anchors changed (`stalenessReasons`: `git_head_changed`, `stale_path_missing`, `stale_path_modified`, `task_column_changed`, `task_blocked`, `task_archived`, `memory_revision_changed`, `workspace_inaccessible`). | Read `stalenessReasons` and re-verify the affected files, task state, or memory revisions before editing. |
| **`unverified`** | Checkpoint had no freshness anchors or the workspace could not be checked. | Quickly verify current Git/file/task state before relying on `currentState`. |

---

## 3. Modular Playbooks by Situation

Pick **only** the playbook(s) that match the user's request. Combine them freely — do not force unrelated steps.

### Playbook A — Open the Kanban UI or Orient Read-Only (No Session Needed)

Use for: *"open Kanban"*, *"what's on the board?"*, *"what is blocked?"*, *"project status"*, or checking column IDs before moving a task.

1. Call `project_open({ projectId })` (or `workspacePath` if `projectId` is unknown). This **opens/focuses the MCP App UI** (`aux_pane` / `global`) and returns in one call: `project`, **`columns`** (with authoritative `id` and `role`), `gitSnapshot`, `counts`, and the full **`attention`** summary (`blockedTasks`, `awaitingReviewRuns`, `proposedMemoryCount`, `openConflictCount`, `attentionInstructions`).
2. If you need `approved`/`verified` project memory and the latest checkpoint without starting an `ExecutionRun`, call `project_get_context({ projectId, taskId? })`.
3. Drill down selectively only if needed (`task_search`, `idea_search`, `memory_query` with default `detail: "index"`, then `task_get` / `memory_query({ entryId })` for specific records).

### Playbook B — Execute a Tracked Task (or Multi-Task Wave)

Use for: implementing a board task, fixing a tracked bug, or executing multiple tasks sequentially.

1. **Inspect columns once** if you do not yet have the `active` and `review` `columnId` values (`project_open`).
2. **Start tracked execution with `taskId`:** Call `session_start({ projectId, taskId, agentIdentity, externalConversationId })` using the exact identity convention from [references/mcp-tools.md](./references/mcp-tools.md) (or copy the exact values injected by `SessionStart`). Always pass `taskId` so an `ExecutionRun` is created and checkpoints appear in *Task → History & Agent*.
3. **Inspect `ContextSnapshot v2` & `freshness`** (`valid` / `stale` / `unverified`) and acknowledge any returned `pendingInstructions` via `instruction_acknowledge`.
4. **Advance & update incrementally:**
   - Move task to an `active` column via `task_move`.
   - Update checklists, linked files, tags, and polymorphic links (`task` / `idea` / `memory`) atomically via `task_update`.
   - If blocked, set `blocked: true` with a concrete non-empty `blockerReason`.
   - Record verified Git branch/files via `task_link_git`.
5. **Handoff cleanly:**
   - Persist a concrete `session_checkpoint` (`objective`, `currentState`, `completedWork`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `nextAction`, `touchedFiles`, `staleIfPaths`).
   - If `acceptanceCriteria` are met, call `task_move` explicitly to move the task to a `review` column (**`session_end` does not move board columns**).
   - Call `session_end({ projectId, sessionId, runId, outcome: "awaiting_review" | "paused" | "blocked" | "failed", summary, nextAction, touchedFiles })`.
6. **Chaining a multi-task wave in one session:** Pass `keepSessionActive: true` to `session_end` to finalize task A's `ExecutionRun` while keeping the `AgentSession` open, then immediately bind task B via `session_start({ projectId, resumeSessionId: sessionId, taskId: nextTaskId, agentIdentity, externalConversationId })`. Omit `keepSessionActive` on the final task.

### Playbook C — Capture, Explore & Promote Ideas

Use for: out-of-scope discoveries mid-task, future feature concepts, or breaking an idea into board tasks.

1. Search first (`idea_search`) to avoid duplicates.
2. Capture via `idea_capture` (`captured`) or refine notes/priority/pin via `idea_update` (`exploring`, `archived: true/false`).
3. When ready for execution, promote into `1..20` linked board tasks via `idea_promote({ projectId, ideaId, targetColumnId?, tasks })`. The Idea stays intact (`promoted`) with `derived_from` links and can be promoted again in later phases.

### Playbook D — Query, Propose & Evolve 7-Theme Project Memory

Use for: checking existing project conventions/decisions before coding, recording a verified decision/rule/bug/fix, or correcting stale memory.

1. Query first (`memory_query`, default `detail: "index"`; pass `entryId` to auto-upgrade to full `entry`; pass `sessionId`/`runId` during tracked work to log retrieval attribution).
2. Whenever you identify a durable rule, architecture decision, convention, requirement, constraint, operational map (`reference`), or diagnosed fix (`troubleshooting`), **call `memory_propose` autonomously with strict `provenance` and the exact theme `payload`** from [references/mcp-tools.md](./references/mcp-tools.md).
3. Respect 4-layer deduplication and governance:
   - Adding detail to an existing entry → `memory_mutate(op: "enrich")`.
   - Updating or fixing an `approved` entry → `memory_mutate(op: "correct")` (stages a governed proposal for human review; never silently overwrites `approved` policy).
   - Retiring an obsolete **`active`** entry → `memory_mutate(op: "deprecate")` (cannot be called on `proposed` entries — direct the human to reject in **Project Memory → Review Queue**).
   - Restoring a deprecated entry → `memory_mutate(op: "restore")`.

### Playbook E — Scoped Chat & Human UI Instructions

Use for: responding to `SessionStart`/`PreInvocation` UI notices, checking task/idea discussion threads, or leaving concise summaries in Kanban Chat.

1. Acknowledge pending instructions immediately via `instruction_acknowledge({ projectId, instructionId, sessionId? })`.
2. Inspect threads or pending instructions via `conversation_read` (`listThreads: true` to discover threads; `includeInstructions: true` to inspect queue).
3. Post concise updates or questions via `conversation_post({ projectId, scopeType: "project" | "task" | "idea" | "memory", scopeId?, content })`.

### Playbook F — Audit or Mark Milestones on the Timeline

Use for: investigating project/entity history or marking a major milestone.

1. Query history via `timeline_query` (filter by `category`, `significance`, `actorType`, `entityType`, `entityId`, `search`; paginate via `nextCursor`).
2. Call `timeline_record` **sparingly** — only for major milestones (`significance: "milestone"`) or rare high-signal observations. Never mirror chat messages or routine edits.

---

## 4. Red Flags (Stop & Correct Immediately)

- **Calling `session_start` without `taskId` for tracked task work:** Creates `run: null` and leaves *Task → History & Agent* empty. Bind `taskId` up front (or re-bind via `session_start({ resumeSessionId, taskId })`).
- **Assuming `session_end` moves the task to `review`:** It never moves columns. Always call `task_move` explicitly.
- **Searching for a `task_link` tool:** None exists. Manage polymorphic links via `task_create(linkedMemoryIds)` and `task_update(addLinks / removeLinks)`.
- **Blocking a task without a reason:** `task_update({ blocked: true })` without a non-empty `blockerReason` fails with `VALIDATION_ERROR`.
- **Trying to close or reopen a `done` task:** `task_move` rejects both moves *into* and *out of* `done`-role columns for agents. Direct the human to the Board UI (`ui_task_complete` — see [references/ui-tools.md](./references/ui-tools.md)).
- **Calling `memory_mutate(op: "deprecate")` on a `proposed` entry:** Fails — only `active` entries can be deprecated by agents; human review handles rejecting `proposed` entries.
- **Passing a subdirectory or parent folder as `workspacePath`:** Workspace resolution is a strict exact normalized path match (no ancestor fallback).
- **Running a 4-tool search cascade on startup:** Never blindly call `task_search` + `idea_search` + `timeline_query` + `memory_query` when `project_open` / `project_get_context` / `session_start` already gave you bounded context and `availableCounts`.
