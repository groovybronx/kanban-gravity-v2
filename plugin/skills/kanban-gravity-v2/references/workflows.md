# Kanban Gravity V2 — Complete Workflows & Domain Reference

This document contains the full domain model, context assembly semantics, checkpoint freshness rules, and step-by-step operational workflows (**Playbooks A–G**) for Kanban Gravity V2. Pair with [mcp-tools.md](./mcp-tools.md) for exact tool parameter schemas and [ui-tools.md](./ui-tools.md) for human-only UI boundaries.

---

## 1. Entity & Lifecycle Decision Matrix

Choose the exact entity for each kind of information so every surface remains structured, searchable via FTS5, and high-signal:

| Need / Information | Entity | Lifecycle, Rules & Capabilities | Tools | Do NOT Put Here |
| :------------------------------------------------------------------------------------------------------ | :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------ | :------------------------------------------------------------------ |
| **Actionable work on the Board** | `Task` (`<PREFIX>-<N>`) | Stage = `WorkflowColumn.role` (`backlog \| active \| review \| done`); transversal `blocked` + mandatory non-empty `blockerReason` (no "Blocked" column); ordered `checklist`; `acceptanceCriteria`; `linkedFiles`; polymorphic `EntityLink` (`derived_from \| implements \| relates_to \| blocks \| evidences \| depends_on \| refines`); `archivedAt` preserves history | `task_search`, `task_create`, `task_get`, `task_update`, `task_move`, `task_link_git` | Speculative brainstorms or cross-session durable rules |
| **Future / exploratory concept** | `Idea` (`<PREFIX>-I<N>`) | `captured → exploring → promoted → archived`; no internal checklists; **multi-promotion allowed** (`promoted → promoted`) creating `1..20` tasks linked via `derived_from` while preserving the Idea | `idea_search`, `idea_capture`, `idea_update`, `idea_promote` | Active sprint checklists or `ExecutionRun` tracking |
| **Canonical project policy** (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) | `Memory` (Governed) | `approval_required`: proposals start `proposed` until human approves (`approved`) via `ui_memory_review`; immutable `MemoryRevision` history; updates to `approved` entries must use `op: "correct"` | `memory_list_themes`, `memory_query`, `memory_propose`, `memory_mutate` | Ephemeral task status, raw chat logs, or unverified guesses |
| **Working engineering knowledge** (`reference`, `troubleshooting`) | `Memory` (Operational) | `verify_with_evidence`: auto-verifiable with strict provenance (`verified`); replaces standalone Notes (`POD-04`); evolve existing entries with `op: "enrich"` when new commands/paths/fixes appear | `memory_query`, `memory_propose`, `memory_mutate` | Unresolved speculation or policy overrides |
| **Short-term execution handoff** | `SessionCheckpoint` / `ExecutionRun` | Belongs to `AgentSession` + `ExecutionRun` (`queued \| running \| blocked \| interrupted \| awaiting_review \| approved \| failed`); lease heartbeats & fencing tokens; freshness-checked on resume against Git HEAD, `staleIfPaths`, task column/block/archive state, and `memoryRefs` revisions | `session_start`, `session_checkpoint`, `session_end` | Permanent architecture policy (promote durable rules to `Memory`) |
| **Significant project ledger** | `TimelineEvent` | Uncapped, append-only (`milestone \| normal \| audit`), cursor-paginated `(createdAt, id)`; categories `project \| task \| idea \| memory \| decision \| session \| git \| shell` | `timeline_query`, `timeline_record` | Chat messages, transport ticks, routine edits, read-only lookups |
| **Human–agent discussion & directives** | `Conversation` / `InstructionDispatch` | Scoped to `project \| task \| idea \| memory`; use task threads to record proposed plans, questions, blockers, and delivery summaries; UI instructions track delivery through `acknowledged` | `conversation_read`, `conversation_post`, `instruction_acknowledge` | Structured policy (`Memory`) or task stage/checklist state (`Task`) |

---

## 2. How Context Assembly & Checkpoint Freshness Work

SQLite state does **not** enter your prompt automatically. Pull bounded, traceable context on demand with `project_get_context` (read-only) or `session_start` (tracked execution).

`ContextAssembler` builds a flat **`ContextSnapshot v2`** (`<= 8 KB` inline in TOON by default; `defaultTokenBudget = 6000`) in strict priority order:

1. **`project_instructions`** — Project identity, description, `keyPrefix`, `workspacePath`.
2. **`session_checkpoint`** — Latest resumable checkpoint (`objective`, `currentState`, `completedWork`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `nextAction`) plus **`freshness`** and **`stalenessReasons`**.
3. **`focused_task`** — Active task description, `acceptanceCriteria`, `stageRole`, blockers, tags, `linkedFiles`.
4. **`project_memory`** — **Only** `active` entries with `approved` or `verified` reliability (`proposed`, `rejected`, and `superseded` entries are excluded automatically).
5. **`active_tasks`** — Summary of other active project tasks to prevent duplicate or conflicting work.

Inspect **`availableCounts`** (active tasks and memory entries per theme) and **`truncated`**. Drill down selectively with `memory_query` / `task_search` / `idea_search` (using default `detail: "index"`, then fetching specific records via `task_get` or `memory_query({ entryId })`) whenever `availableCounts` or `truncated: true` shows relevant items outside the budget.

### Handling Checkpoint `freshness` Verdicts

| Verdict | Meaning | Required Agent Action |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------- |
| **`valid`** | Git HEAD, tracked files, task column/block state, and referenced memory revisions match the checkpoint. | Resume directly from `nextAction` without repeating `completedWork`. |
| **`stale`** | One or more anchors changed (`stalenessReasons`: `git_head_changed`, `stale_path_missing`, `stale_path_modified`, `task_column_changed`, `task_blocked`, `task_archived`, `memory_revision_changed`, `workspace_inaccessible`). | Read every item in `stalenessReasons` and re-verify the affected files, task state, or memory revisions before editing. |
| **`unverified`** | Checkpoint had no freshness anchors or the workspace could not be checked. | Quickly verify current Git/file/task state before relying on `currentState`. |

---

## 3. Operational Playbooks (A–G)

Combine playbooks cleanly as work progresses — for example: **Playbook B (Frame & Validate)** → **Playbook C (Execute)** → **Playbook E (Memory)** → **Playbook F (Chat)**. For concrete JSON call payloads, see [examples/task-lifecycle.md](../examples/task-lifecycle.md).

### Playbook A — Open the Kanban UI & Orient Read-Only (No Session Needed)

Use for: _"open Kanban"_, _"what's on the board?"_, _"what is blocked?"_, _"project status"_, or discovering authoritative column IDs before creating or moving a task.

1. Call `project_open({ projectId })` (or exact root `workspacePath` if `projectId` is unknown). This **opens/focuses the MCP App UI** (`aux_pane` / `global`) and returns in one call: `project`, **`columns`** (authoritative `id` and `role`), `gitSnapshot`, `counts`, and the full **`attention`** summary (`blockedTasks`, `awaitingReviewRuns`, `proposedMemoryCount`, `openConflictCount`, `attentionInstructions`).
2. Call `project_get_context({ projectId, taskId? })` when you need `approved`/`verified` project memory and the latest checkpoint **without** starting an `ExecutionRun`.
3. Only drill down further if `availableCounts` or `truncated: true` indicates relevant records outside the snapshot (`task_search` / `idea_search` / `memory_query` with default `detail: "index"`, then `task_get` / `memory_query({ entryId })`).
4. If `attention.attentionInstructions` contains pending instructions, acknowledge and act on them immediately per **Playbook F**.

### Playbook B — Frame, Populate & Validate a New Feature Request (Plan-First Workflow)

Use for: any new user request that introduces a **new feature, component, architecture/stack choice, UX/language decision, or multi-file change** in a tracked workspace.

1. **Orient first:** Inspect columns (`project_open`) and active memory/tasks (`project_get_context`) so your plan respects existing architecture, conventions, constraints, and avoids duplicating existing tasks.
2. **Identify ambiguity or design choices:** Surface decisions worth validating before writing code — e.g., runtime/framework choice (CLI vs HTTP server vs static file), API shape/routes/ports, UI language, scope boundaries, or breaking changes.
3. **Create a complete `Task` in a `backlog` column** (`task_create`):
   - `title`: concise, imperative, action-oriented.
   - `description`: problem statement, technical approach, and key constraints.
   - `acceptanceCriteria`: concrete, testable verification conditions.
   - `priority` and `tags`: accurate classification.
   - **`checklist`**: ordered, concrete implementation + verification steps (`3..8` actionable items). Never create a bare task without a checklist.
   - **`linkedMemoryIds`**: IDs of every `approved` / `verified` memory entry that governs this task (linked atomically with `relation: "implements"`).
4. **Record the plan in Kanban Chat & align with the user:**
   - Call `conversation_post({ projectId, scopeType: "task", scopeId: task.id, content: "..." })` with the concise proposed plan, key design choices, and open questions.
   - Present the same concise plan and questions in your reply to the user and **wait for confirmation** before calling `session_start` / `task_move(active)` or editing project files.
   - _(Exception)_: Skip waiting for confirmation only when the user's request is already unambiguous, narrowly specified, or explicitly pre-approved (e.g., _"go ahead"_, or a concrete bug fix with exact target behavior). Still create the complete task with `checklist` and `linkedMemoryIds`.

### Playbook C — Execute a Tracked Task (and Multi-Task Wave)

Use for: executing an approved board task (from Playbook B or existing backlog) or running a sequential multi-task wave.

1. **Inspect columns once** (`project_open`) if authoritative `active` and `review` `columnId` values are not yet in context.
2. **Start tracked execution with `taskId`:** Call `session_start({ projectId, taskId, agentIdentity, externalConversationId })` using the exact identity conventions in [mcp-tools.md](./mcp-tools.md) (or exact values injected by `SessionStart`). Always pass `taskId` so an `ExecutionRun` is created and checkpoints appear in _Task → History & Agent_.
3. **Inspect returned context:**
   - Confirm `run` is non-null.
   - Read `ContextSnapshot v2`, `freshness`, and `stalenessReasons` (re-verify stale anchors before editing).
   - Acknowledge any returned `pendingInstructions` immediately via `instruction_acknowledge`.
4. **Move to `active` and verify task completeness:**
   - Call `task_move({ projectId, taskId, targetColumnId: activeColumnId })` and confirm `stageRole: "active"`.
   - If an existing task lacks a `checklist`, `acceptanceCriteria`, or governing memory links, populate them immediately via `task_update` (`addChecklistItems`, `acceptanceCriteria`, `addLinks`).
5. **Execute & update Kanban incrementally (do not wait until the end):**
   - Check off completed steps using `task_update({ toggleChecklistItemIds: [...] })`.
   - Attach new entity links (`task` / `idea` / `memory`) using `task_update({ addLinks: [...] })` (remove obsolete ones by link ID via `removeLinks`).
   - If blocked at any point, set `task_update({ blocked: true, blockerReason: "<concrete cause and what unblocks it>" })` and post a short explanation in the task chat thread.
   - Capture out-of-scope follow-ups as `Idea`s (`idea_capture`) rather than expanding scope silently.
6. **Verify & link Git state:**
   - Run the task's tests/checks and confirm all acceptance criteria.
   - Call `task_link_git({ projectId, taskId, files: [...] })` to record verified modified/created files and current Git snapshot. Confirm `addedFiles` matches expected files.
7. **Update project memory (Playbook E):**
   - If the work introduced a new durable decision, convention, constraint, or diagnosed bug/fix, call `memory_propose`.
   - If the work added a new command, endpoint, script, or verified operational fact, call `memory_mutate(op: "enrich")` on the relevant `reference` entry.
8. **Handoff cleanly to human review:**
   - Confirm every completed `checklist` item is toggled checked.
   - Persist a concrete `session_checkpoint` containing: `objective`, `currentState`, `completedWork`, `decisions` (with `memoryEntryId` where applicable), `assumptions`, `blockers`, `memoryRefs` (`{ entryId, revisionNumber }`), `touchedFiles`, `staleIfPaths`, and `nextAction`.
   - Post a concise delivery summary (files changed, verification results, commands to test, remaining caveats) via `conversation_post({ projectId, scopeType: "task", scopeId: taskId, content: "..." })`.
   - Call `task_move({ projectId, taskId, targetColumnId: reviewColumnId })` explicitly (**`session_end` never moves board columns**) and verify `stageRole: "review"`.
   - Call `session_end({ projectId, sessionId, runId, outcome: "awaiting_review" | "paused" | "blocked" | "failed", summary, nextAction, touchedFiles })`.
   - Direct the human to **Overview → Attention Queue** or **Work → Task Detail → History & Agent** to approve the run and mark the task Done.
9. **Chaining a multi-task wave in one session:** Pass `keepSessionActive: true` to `session_end` to finalize task A's `ExecutionRun` while keeping the `AgentSession` open, then immediately bind task B via `session_start({ projectId, resumeSessionId: sessionId, taskId: nextTaskId, agentIdentity, externalConversationId })`. Omit `keepSessionActive` on the final task.

### Playbook D — Capture, Explore & Promote Ideas

Use for: out-of-scope discoveries mid-task, future feature concepts, or breaking a large idea into phased board tasks.

1. Search first (`idea_search`) to avoid duplicates.
2. Capture via `idea_capture({ projectId, title, summary, explorationNotes, tags, priority, pinned })` (`status: "captured"`).
3. Refine notes, priority, tags, pin, or archival via `idea_update` (`status: "exploring"`, `archived: true | false`).
4. When ready for execution, promote into `1..20` linked board tasks via `idea_promote({ projectId, ideaId, targetColumnId?, tasks })`. Each promoted task inherits a `derived_from` link to the Idea, and the Idea stays intact (`status: "promoted"`) for future phased promotions. Populate checklists and governing memory links on the resulting tasks before executing them.

### Playbook E — Query, Propose, Enrich, Correct & Govern 7-Theme Project Memory

Use for: checking existing decisions/conventions before coding, recording verified knowledge, enriching operational docs, or fixing outdated memory.

1. **Query first:** Call `memory_query` (default `detail: "index"`; pass `entryId` to auto-upgrade to full `entry`). During tracked execution, pass `sessionId` and `runId` so the server records retrieval attribution automatically.
2. **Propose autonomously with strict schema & provenance:** Whenever you discover a durable rule, architecture decision, convention, requirement, constraint, operational map (`reference`), or diagnosed fix (`troubleshooting`), call `memory_propose` with exact `provenance` and strict theme `payload` from [mcp-tools.md](./mcp-tools.md).
   - Governed themes (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) start as `proposed` until the human approves them in **Project Memory → Review Queue**.
   - Operational themes (`reference`, `troubleshooting`) support `verify_with_evidence` and can be auto-verified with evidence paths.
3. **Evolve existing entries cleanly (respect 4-layer deduplication):**
   - Adding non-contradictory facts (e.g., a new npm script, HTTP endpoint, file path, or CLI flag) → **`memory_mutate(op: "enrich")`**.
   - Changing or fixing an `approved` entry → **`memory_mutate(op: "correct")`** (stages a governed proposal for human review; never silently overwrites `approved` policy).
   - Retiring an obsolete **`active`** entry → **`memory_mutate(op: "deprecate")`** (fails on `proposed` entries — direct the human to reject in **Project Memory → Review Queue**).
   - Restoring a deprecated entry → **`memory_mutate(op: "restore")`** with `targetRevision`.

### Playbook F — Scoped Chat & Human UI Instructions

Use for: acknowledging UI directives, inspecting task/idea/project threads, aligning on plans, reporting blockers, or leaving review summaries inside Kanban Chat.

1. **Acknowledge pending UI instructions immediately:** Call `instruction_acknowledge({ projectId, instructionId, sessionId? })` for any instruction injected by `SessionStart`/`PreInvocation` or returned by `session_start` / `project_open`.
2. **Read threads or instruction queue:** Call `conversation_read({ projectId, listThreads: true })` to discover active threads, or `conversation_read({ projectId, scopeType, scopeId, includeInstructions: true })` to inspect messages and pending directives.
3. **Post concise, high-signal updates:** Call `conversation_post({ projectId, scopeType: "project" | "task" | "idea" | "memory", scopeId?, content })` at the three moments where humans rely on the thread:
   - **Plan alignment** (proposed approach & open questions before moving a new feature task to `active`).
   - **Blockers / scope changes** (concise cause and options when blocked or discovering a tradeoff).
   - **Delivery / review handoff** (summary of changes, tests run, how to verify, and caveats).

### Playbook G — Audit & Record High-Signal Timeline Milestones

Use for: investigating project/entity history or marking a major milestone.

1. Query history via `timeline_query` (filter by `category`, `significance`, `actorType`, `entityType`, `entityId`, `search`; paginate via `nextCursor` passed back as `cursor`).
2. Call `timeline_record` **sparingly** — only for major milestones (`significance: "milestone"`) or rare high-signal observations. Never mirror chat chatter, transport ticks, or routine edits.

---

## 4. Error Recovery & Human Handoff Pointers

- For MCP error codes (`VALIDATION_ERROR`, `INVALID_MEMORY_SCHEMA`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `ORPHAN_ENTITY_LINK`, `CYCLE_DETECTED`), follow the exact recovery table in [mcp-tools.md](./mcp-tools.md) Section 8.
- When reaching a human-only boundary (approving a run, completing/reopening a `done` task, reviewing governed memory proposals/conflicts, editing workflow columns, or triggering shell stage actions), direct the human to the exact UI tab documented in [ui-tools.md](./ui-tools.md) Section 3.
