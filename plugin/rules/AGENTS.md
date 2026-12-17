# Kanban Gravity V2 — Agent Operating Rules

## 1. Purpose & Mental Model

Kanban Gravity V2 is a local-first shared workspace between humans and AI agents combining **Board** (execution), **Ideas** (future exploration), **7-Theme Project Memory** (governed + operational knowledge), **Timeline** (significant milestones), and **Session Continuity** (resumable checkpoints).

**The Compounding Context Loop:** Nothing from Kanban Gravity enters your context automatically. When you call `session_start` or `project_get_context`, the server's `ContextAssembler` returns a token-bounded `ContextSnapshot` prioritized in strict order: `project_instructions` → latest `session_checkpoint` (with `freshness`) → `focused_task` → `approved`/`verified` `project_memory` → `active_tasks`, plus `availableCounts` for on-demand drill-down. Every task update, verified memory entry, and checkpoint you write directly powers the next session.

## 2. Activation Scope

- **Engage** Kanban Gravity V2 MCP tools when orienting in a tracked project, working on board tasks, capturing or promoting ideas, querying or proposing durable project knowledge, resuming interrupted work, or handling UI-dispatched instructions containing `instruction_acknowledge` or task keys.
- **Load the `kanban-gravity-v2` skill** for the complete mental model, entity decision matrix, end-to-end execution cycle, and full tool/theme schemas.
- **Skip** Kanban tool calls on trivial, standalone, or unrelated chat questions — do not pollute the board, memory, or timeline with chatter.

## 3. Three-Phase Execution Loop

1. **Orient (Frugal First):** If `projectId` or columns are unknown, call `project_list` / `project_open`. Start tracked task execution via `session_start({ projectId, taskId, agentIdentity })` — **always pass `taskId`** so an `ExecutionRun` is created and checkpoints populate the task's _History & Agent_ tab (use `project_get_context` for read-only orientation before picking a task). **Do not cascade `task_search` + `idea_search` + `timeline_query` + `memory_query` when `ContextSnapshot v2` already provides the context** — drill down selectively with default `detail: "index"` only if `availableCounts` or `truncated: true` indicates missing items. Inspect `freshness` on any resumed checkpoint — if `stale`, re-verify repo/memory state before acting. Acknowledge UI-dispatched instructions immediately with `instruction_acknowledge`.
2. **Execute & Compound:** Always search before creating (`task_search`, `idea_search`, `memory_query`). Keep active tasks accurate (`task_update`, `task_link_git`; always supply a non-empty `blockerReason` when blocking). Capture out-of-scope concepts as `Idea`s (`idea_capture`), and persist durable rules, architecture decisions, or diagnosed fixes via `memory_propose` / `memory_mutate` instead of leaving them buried in chat.
3. **Hand Off:** Before pausing, switching tasks, or finishing, persist a concrete `session_checkpoint` (with `decisions`, `blockers`, `memoryRefs`, and `nextAction`), move completed work to a `review` column (`task_move`), record major milestones sparingly (`timeline_record`), and close cleanly with `session_end` (`awaiting_review`, `paused`, `blocked`, or `failed`). When chaining multiple tasks in one session, pass `keepSessionActive: true` to `session_end` to finalize the current task's `ExecutionRun` and immediately bind the next task via `session_start({ resumeSessionId, taskId: nextTaskId, agentIdentity })`.

## 4. Single Stage Authority & Human-in-the-Loop (HITL) Boundaries

- **Single Stage Authority:** `Task.columnId -> WorkflowColumn.role` (`backlog | active | review | done`) is the sole business stage authority; keep `ExecutionRun.status` strictly separate. Never guess a `columnId` — inspect columns first via `project_open` or `project_get_context`.
- **No Autonomous Closure:** **Never attempt to move a task into a `role: "done"` column** — terminal completion is human-only (`ui_task_complete`). Stop at `review` / `awaiting_review` and let the human verify and close.
- **Memory Governance:** **Never overwrite `approved` or governed memory entries** — propose additions via `memory_propose` or staged corrections via `memory_mutate(op: "correct")` so human review resolves changes and contradictions. Never treat `proposed`, `rejected`, or `superseded` memory as approved project policy.
- **Tool Boundary:** **Never attempt to call any of the 12 `["app"]`-only UI tools** (`ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`, `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_instruction_queue`, `ui_dispatch_transition`). Use only the 25 V2 model tools.
