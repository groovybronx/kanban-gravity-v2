# Kanban Gravity V2 — Agent Rules

## 1. Activation Scope

- Engage Kanban Gravity V2 MCP tools when orienting in a tracked project, working on board tasks, capturing or promoting ideas, querying or proposing project memory, resuming interrupted work, or handling UI-dispatched instructions containing `instruction_acknowledge` or task keys.
- Load the `kanban-gravity-v2` skill for multi-step workflows and detailed tool schemas.
- Skip Kanban tool calls on trivial or unrelated chat questions.

## 2. Session Continuity & Bounded Context

- Always orient via `session_start` (for tracked execution on a task/project) or `project_get_context` (for read-only orientation).
- Persist meaningful progress, decisions, blockers, and memory references with `session_checkpoint` before pausing, handing over, or switching tasks.
- Finish tracked sessions cleanly via `session_end` using outcome `awaiting_review`, `paused`, `blocked`, or `failed`.
- When acting on a user instruction dispatched from the Kanban Chat UI, acknowledge it via `instruction_acknowledge` once accepted.

## 3. Single Workflow Stage Authority

- `Task.columnId -> WorkflowColumn.role` (`backlog | active | review | done`) is the sole business stage authority; keep execution run state strictly separate.
- Boards may customize column names and counts. Never guess a `columnId`: inspect columns first via `project_open` or `project_get_context`.
- Search existing items (`task_search`, `idea_search`, `memory_query`) before creating new tasks, ideas, or memory entries to avoid duplicates.
- When blocking a task via `task_update`, always supply a non-empty `blockerReason`.

## 4. Human-in-the-Loop (HITL) & Governance Boundaries

- **Never attempt to move a task into a `role: "done"` column** — terminal completion is human-only (`ui_task_complete`). Stop at `review` / `awaiting_review` and let the human verify and close.
- **Never overwrite `approved` or governed memory entries** — propose updates via `memory_propose` or `memory_mutate(op: "correct")` so human review resolves changes and contradictions. Never treat `proposed`, `rejected`, or `superseded` memory entries as approved project policy.
- **Never attempt to call any of the 12 `["app"]`-only UI tools** (`ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`, `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_instruction_queue`, `ui_dispatch_transition`).
- Use only the 25 V2 model tools — never reference legacy V1 tool names.
