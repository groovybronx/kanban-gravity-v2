---
name: kanban-gravity-v2
description: >-
  Operational and cognitive guide for Kanban Gravity V2. Use when managing
  structured project work (Board tasks, Ideas, Timeline), querying or
  compounding dynamic 7-theme project memory, resuming tracked agent sessions
  with ContextSnapshot assembly, or handling UI-dispatched instructions.
---

# Kanban Gravity V2 — Agent Cognitive & Operational Guide

Kanban Gravity V2 is **not** a bare task tracker or a passive wiki. It is a local-first, persistent workspace shared between a **Human Supervisor** and **Autonomous Coding Agents** so multi-session engineering work compounds in quality instead of drifting or losing context.

For the full parameter reference of all **25 V2 model-accessible MCP tools**, the **7 built-in memory themes**, and the **12 forbidden `["app"]`-only UI tools**, read [references/mcp-tools.md](./references/mcp-tools.md).

---

## 1. Mental Model: The Compounding Context Loop

### Human–Agent Operating Contract

- **Your Autonomy:** Orient via structured context, execute scoped tasks up to `review`, update checklists and Git evidence, capture future ideas, query/propose/enrich project memory with provenance, save resumable checkpoints, and surface blockers clearly.
- **Human Control:** Strategic priorities, final task acceptance (`done`), approval of governed memory (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`), contradiction resolution, run approval, and sensitive host/shell actions.

### How Context Is Actually Built & Used (`ContextAssembler`)

SQLite state does **not** enter your prompt automatically. You pull bounded, traceable context on demand by calling `session_start` (for tracked execution) or `project_get_context` (for read-only orientation).

When called, `ContextAssembler` packs a flat **`ContextSnapshot v2`** within `tokenBudget` (default `project.settings.defaultTokenBudget` = `6000` tokens, strictly bounded `<= 8 KB` inline in compact TOON format by default) using a **strict deterministic priority order**:

1. **`project_instructions`** — Project identity, description, key prefix, and `workspacePath`.
2. **`session_checkpoint`** — Latest resumable `SessionCheckpoint` (`objective`, `currentState`, `completedWork`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, `nextAction`) **plus its `freshness` verdict and `stalenessReasons`**.
3. **`focused_task`** — The active task's description, `acceptanceCriteria`, `stageRole`, blockers, tags, and `linkedFiles`.
4. **`project_memory`** — **Only** `active` memory entries with `approved` or `verified` reliability (`proposed`, `rejected`, and `superseded` entries are excluded automatically so unapproved guesses never masquerade as policy).
5. **`active_tasks`** — Summary of other active project tasks to prevent duplicate or conflicting work.

The snapshot also returns **`availableCounts`** (total active tasks and active memory entries per theme). If `availableCounts` shows relevant knowledge outside the token budget, drill down selectively with `memory_query` or `task_search` instead of guessing.

**Why this matters:** Every clean `SessionCheckpoint`, verified `MemoryEntry`, and updated `Task` you write today is the exact structured input `ContextAssembler` will feed into your next session.

---

## 2. Entity Decision Matrix ("Where Does This Belong?")

Use the right entity for the right kind of information so the Board, Memory, and Timeline stay high-signal:

| Entity | Role | Put Here | Do NOT Put Here | Primary Tools |
| :------------------------- | :-------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ |
| **`Idea`** | Future / exploratory space outside the Board | Rough concepts, future enhancements, architectural hypotheses, phased exploration notes | Active sprint work, checklists, or `ExecutionRun` tracking | `idea_search`, `idea_capture`, `idea_update`, `idea_promote` |
| **`Task`** | Actionable unit of execution on the Board | Concrete deliverable with `acceptanceCriteria`, checklist items, blockers, linked files, and Git branch/commits | Speculative brainstorms or durable cross-project rules | `task_search`, `task_create`, `task_get`, `task_update`, `task_move`, `task_link_git` |
| **`Memory` (Governed)** | Canonical project policy (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) | Durable decisions, invariants, coding standards, constraints backed by `provenance` (requires human approval to become `approved`) | Ephemeral task status, raw chat logs, or unverified guesses treated as fact | `memory_list_themes`, `memory_query`, `memory_propose`, `memory_mutate` |
| **`Memory` (Operational)** | Working engineering knowledge (`reference`, `troubleshooting`) | Verified doc/file/command maps, diagnosed root causes and fixes (`auto_verify` with evidence) | Unresolved speculation or policy overrides | `memory_query`, `memory_propose`, `memory_mutate` |
| **`SessionCheckpoint`** | Short-term execution handoff state | Exact `currentState`, `completedWork`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, and `nextAction` to resume cleanly | Permanent architecture policy (promote durable rules to `Memory` instead) | `session_start`, `session_checkpoint`, `session_end` |
| **`TimelineEvent`** | Uncapped append-only project audit ledger | Major project milestones or rare high-signal observations (`timeline_record`) | Chat chatter, minor tool calls, or read-only lookups | `timeline_query`, `timeline_record` |
| **`Conversation`** | Scoped human–agent communication thread | Concise status updates, questions, or clarifications tied to Project, Task, or Idea threads | Structured policy (use `Memory`) or task state (use `Task`) | `conversation_read`, `conversation_post`, `instruction_acknowledge` |

---

## 3. End-to-End Autonomous Execution Cycle

### Phase 1: Orient & Triage Freshness (Frugal-First Rule)

1. If the `SessionStart` hook already injected `projectId` for the active workspace, use it directly (skip `project_list`). Otherwise pass `workspacePath` to `project_open` / `project_get_context` / `session_start` (strict exact normalized match) or call `project_list` when multiple projects exist. Always inspect active workflow columns via `project_open` before moving tasks — **never guess a `columnId`**.
2. For tracked task work, call `session_start({ projectId, taskId, agentIdentity, externalConversationId })` — **always pass `taskId`** so an `ExecutionRun` is attached to the task and checkpoints appear in _Task → History & Agent_, and pass `externalConversationId` (or rely on host `_meta`) so the `Stop` hook can correlate active runs cleanly. (If you first orient at project level with `project_get_context` or a task-less `session_start`, bind the task before editing via `session_start({ resumeSessionId, taskId, agentIdentity })`.)
3. **Frugal Orientation Rule (`<= 2` calls on resume):** Do **not** launch a blind cascade of `task_search` + `idea_search` + `timeline_query` + `memory_query` on session start when `ContextSnapshot v2` already covers the active checkpoint, focused task, approved memory, and active tasks. Only drill down selectively when `availableCounts` or `truncated: true` shows specific missing context — and keep default `detail: "index"` before fetching single full records via `task_get` or `memory_query({ entryId })`.
4. If acting on a prompt dispatched from the Kanban Chat UI, call `instruction_acknowledge({ projectId, instructionId, sessionId })` immediately.
5. **Inspect the returned `ContextSnapshot v2`:**
   - Read `memory` (`approved`/`verified`) as binding project context before writing code.
   - Check `availableCounts`: if relevant themes or tasks exist beyond the snapshot budget, run targeted `memory_query` / `task_search` (`detail: "index"` by default).
   - **Handle checkpoint `freshness`:**
     - `fresh` → resume directly from `nextAction` without repeating `completedWork`.
     - `stale` → read `stalenessReasons` (e.g., Git HEAD moved or referenced memory changed) and re-verify the affected files/rules before continuing.

### Phase 2: Execute & Link Evidence

1. Before creating a task or idea, search first (`task_search` / `idea_search`) to prevent duplicates.
2. Move the task you are actively working on into an `active` column (`task_move`), respecting `WorkflowColumn.role` as the sole business stage authority.
3. Update progress incrementally via `task_update` using atomic array helpers (`addChecklistItems`, `toggleChecklistItemIds`, `addLinkedFiles`, `addTags`, `removeTags`, `addLinks`, `removeLinks`). **Polymorphic entity links (no separate `task_link` tool):** link other tasks, ideas, or project memory on `task_create` (`linkedMemoryIds` for memory) or anytime via `task_update({ taskId, addLinks: [{ targetType: "task" | "idea" | "memory", targetId, relation }] })` (relations: `derived_from`, `implements`, `relates_to`, `blocks`, `evidences`, `depends_on`, `refines`), and unlink with `removeLinks`.
4. If blocked, set `blocked: true` with a concrete, non-empty `blockerReason` — never leave a task silently stalled.
5. Link verified Git branch and modified files with `task_link_git`.
6. If a new out-of-scope idea emerges mid-task, capture it with `idea_capture` rather than cluttering active Board lanes (an Idea can later be promoted into `1..N` linked tasks via `idea_promote` while keeping `derived_from` lineage intact).

### Phase 3: Compound Project Memory

1. Query existing knowledge first with `memory_query` (start compact, then inspect `entryId` or revisions as needed).
2. When you discover a durable rule, architectural invariant, convention, operational map (`reference`), diagnosed root cause (`troubleshooting`), verified bug, or ergonomics gap, **call `memory_propose` immediately and autonomously — do NOT ask the user for permission first**. Proposal creates a `proposed` entry for human review; the HITL gate is Approve/Reject in the Memory UI. Always attach concrete `provenance` (file paths, commit/task/session references, rationale).
3. Respect the built-in 4-layer deduplication and conflict detection:
   - If an entry already exists and needs extra detail, use `memory_mutate(op: "enrich")`.
   - If an `approved` entry is outdated or contradicted, submit `memory_mutate(op: "correct")` so human review resolves it cleanly — **never overwrite or ignore `approved` policy**.
   - `memory_mutate(op: "deprecate")` only works on **`active`** entries (`proposed` entries cannot be deprecated by the agent; ask the human to reject them in the UI).
   - Never treat `proposed`, `rejected`, or `superseded` entries as approved project rules.

### Phase 4: Clean Handoff

Before concluding, pausing, or switching tasks:

1. Call `session_checkpoint` with concrete `objective`, `currentState`, `completedWork`, `decisions`, `assumptions`, `blockers`, `memoryRefs`, and `nextAction` so the next session can resume with zero guesswork.
2. If the task meets its `acceptanceCriteria`, move it to a `review` column (`task_move`). **Never attempt to move a task into a `done` column.**
3. Record major project milestones sparingly with `timeline_record` (skip routine edits).
4. Close the task's execution cleanly via `session_end` (`outcome: "awaiting_review" | "paused" | "blocked" | "failed"`) and optionally post a concise summary in the scoped thread via `conversation_post`. Note that `session_end` does **not** move the task's board column — always call `task_move` explicitly (step 2) to advance the task to `review`.
   - **Multi-task waves in one session:** pass `keepSessionActive: true` to `session_end` to finalize the current task's `ExecutionRun` + final `SessionCheckpoint` while keeping the `AgentSession` active (`activeTaskId = null`), then bind the next task via `session_start({ resumeSessionId, taskId: nextTaskId, agentIdentity })`. Omit `keepSessionActive` on the final task to close the session.

---

## 4. Anti-Patterns (Never Do These)

- **Do not treat Kanban Gravity as passive bookkeeping at the end of a turn** — orient _before_ coding so `approved` memory and `acceptanceCriteria` guide your implementation.
- **Do not dump raw chat chatter into `TimelineEvent`** — keep the timeline strictly for significant milestones.
- **Do not create tasks for vague future ideas** — use `Idea` until the scope is ready for `idea_promote`.
- **Do not guess `columnId` values or invent a competing task status** — always inspect columns and rely strictly on `WorkflowColumn.role`.
- **Do not attempt terminal human-only actions** — never move tasks to `done`, never overwrite `approved` memory, and never call any of the 12 `["app"]`-only `ui_*` tools.
- **Do not run blind orientation cascades** — never call `task_search`, `idea_search`, `timeline_query`, and `memory_query` all at once when `session_start` / `project_get_context` already covers your context. Keep `detail: "index"` and default TOON output unless full bodies are specifically needed.
- **Do not run tracked task work in a task-less session** — omitting `taskId` on `session_start` leaves `run = null`, so no `ExecutionRun` or run-linked checkpoints are created. Always bind `taskId` on `session_start` for tracked task work (and use `keepSessionActive: true` on `session_end` when chaining tasks). Passing `taskId` directly to `session_checkpoint` on an unbound session makes that individual checkpoint task-visible without creating an `ExecutionRun`.
- **Do not touch Kanban tools on trivial unrelated questions** — keep project data clean and high-signal.

---

## 5. Scenario Playbooks

### Tracked Workspace Startup (Hook-Assisted)

1. Read the `SessionStart` system notice (`projectId`, board summary, latest checkpoint, pending UI instructions).
2. If pending UI instructions are listed, call `instruction_acknowledge` immediately and inspect the target task via `task_get`.
3. Call `session_start({ projectId, taskId, agentIdentity, externalConversationId })` to bind the run and pull `ContextSnapshot v2` (`<= 2` calls total).

### Mid-Session Human UI Updates (`PreInvocation` Notice)

1. When `PreInvocation` notifies you of a new UI Chat instruction, call `instruction_acknowledge` and incorporate the human's direction.
2. When notified of a memory `approved` or `rejected` decision, query that entry (`memory_query({ entryId })`) if it affects your active work; never treat a `rejected` entry as policy.

### Out-of-Scope Discovery Mid-Task

1. Do **not** expand the current task's scope or clutter active Board lanes.
2. Search existing ideas (`idea_search`), then call `idea_capture` with concise `summary` and `explorationNotes`, and return immediately to the active task.

### Clean Stop & Handoff

1. Save a concrete `session_checkpoint` (with `decisions`, `memoryRefs`, `nextAction`), move completed tasks to `review` via `task_move`, and call `session_end`.
2. If the `Stop` hook fires with a handoff reminder, persist the missing `session_checkpoint` before concluding the turn.
