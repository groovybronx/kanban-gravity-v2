---
name: kanban-gravity-v2
description: >-
  Structured work management (Board, Ideas, Timeline), dynamic 7-theme project
  memory, and resumable session continuity via Kanban Gravity V2 MCP tools.
---

# Kanban Gravity V2 — Agent Workflow

Use the **25 model-accessible V2 tools** cleanly (zero V1 legacy aliases):

- **Project & Context:** `project_open`, `project_list`, `project_get_context`
- **Tasks:** `task_create`, `task_get`, `task_update`, `task_move` (up to `review`; `done` is human-only), `task_search`, `task_link_git`
- **Ideas:** `idea_capture`, `idea_update`, `idea_search`, `idea_promote`
- **Project Memory:** `memory_list_themes`, `memory_query`, `memory_propose`, `memory_mutate`
- **Timeline:** `timeline_query`, `timeline_record`
- **Session & Communication:** `session_start`, `session_checkpoint`, `session_end`, `conversation_post`, `conversation_read`, `instruction_acknowledge`

## Mandatory Guardrails

1. **Always start work via `session_start`** (or `project_get_context`) and save progress via `session_checkpoint` before pausing or handing over.
2. **Never attempt to mark tasks `done`, approve governed memory, approve runs, or execute shell actions** — those 12 `ui_*` operations are isolated for human UI confirmation only.
3. **Never overwrite `approved` memory entries** — propose corrections via `memory_mutate(op: "correct")` so human review can resolve them.
