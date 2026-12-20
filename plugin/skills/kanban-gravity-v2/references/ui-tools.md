# Kanban Gravity V2 — Human-Only UI Tools & UI Surface Reference (13 Tools)

> **Knowledge Base Only — Never Call From Model:**
> All **13 `ui_*` tools** below are isolated to `visibility: ["app"]` and protected server-side by `AuthorizationService` (fail-closed). An agent **cannot** and **must never** invoke them. Use this reference solely to understand what the Human Supervisor can do and to direct them to the exact UI location when human approval or administration is required.

---

## 1. The 4-Tab MCP App UI Map

Calling `project_open` opens or focuses the Kanban Gravity UI (`aux_pane` / `global`) with 4 primary tabs plus header utility modals:

| UI Surface | What the Human Sees & Controls |
| :--- | :--- |
| **Overview** | Project health & Git status, **Attention Queue** (awaiting-review runs, blocked tasks, proposed memory, open memory contradictions, failed/unknown instructions), and filterable **Project Timeline**. |
| **Work → Board** | Primary Kanban board (`Lanes` / `List`), drag-and-drop across columns, WIP telemetry, blocker badges, stage actions (`shell_command` / `agent_prompt`), and **Task Detail Drawer** (`Details`, `Links & Git`, `History & Agent` with run approval & task completion controls). |
| **Work → Ideas** | Ideas inbox (`Captured`, `Exploring`, `Promoted`, `Archived`) with one-click promotion into `1..N` linked tasks. |
| **Project Memory** | 7-theme structured knowledge explorer, reliability badges (`Observed`, `Verified`, `Approved`), full `MemoryRevision` diffs, and the **Approval & Contradiction Queue**. |
| **Chat** | `Project General` thread and entity-scoped (`Task` / `Idea`) threads paired with durable `InstructionDispatch` tracking (`Resend` / `Mark Acknowledged` recovery controls). |
| **Header Modals** | Global FTS5 Search (`Cmd/Ctrl+K`), Quick Capture (`+ New Task / Idea / Memory`), and **Project & Workflow Settings** (project metadata, workspace picker, workflow columns, Danger Zone project archival/deletion). |

---

## 2. The 13 Privileged Human-Only UI Tools (`visibility: ["app"]`)

### Project & Workflow Administration (6)

| Tool | Purpose & Key Capabilities | Guardrails & Where Human Triggers It |
| :--- | :--- | :--- |
| `ui_project_create` | Create a new project (`name`, `slug?`, `description?`, `workspacePath?`, `keyPrefix?`) with default 4 workflow columns. | **Header → Project Switcher → New Project**. |
| `ui_project_update` | Update project `name`, `description`, `workspacePath`, or `settings` (supervision policies, default token budget). | **Header → Project Settings**. |
| `ui_project_archive` | Archive (`archived: true`, read-only preservation) or restore (`archived: false`) a project. | **Header → Project Settings → Danger Zone**. |
| `ui_project_delete` | Permanently delete a project and all dependent records bottom-up. | Refuses deleting the last remaining active project; requires typing the project name in **Header → Project Settings → Danger Zone**. |
| `ui_workflow_save_columns` | Add, rename, reorder, configure `wipLimit`/`action`, change normalized `role`, or delete workflow columns (`deleteColumnIds`, `reassignToColumnId`, `reassignArchivedToColumnId`). | Enforces `POD-02` (non-empty column reassignment) and `POD-03` (minimum `backlog` + `active` + `done`, explicit `confirmRoleChange`). **Header → Project Settings → Workflow Columns**. |
| `ui_pick_workspace` | Open native OS directory picker (`osascript` / PowerShell / `zenity`/`kdialog`) with deterministic manual fallback (`TU-3`). | **Header → Project Settings → Workspace Path**. |

### Governance, Approvals & Sensitive Execution (5)

| Tool | Purpose & Key Capabilities | Guardrails & Where Human Triggers It |
| :--- | :--- | :--- |
| `ui_memory_review` | Human review of project memory: `action: "approve" \| "reject" \| "deprecate" \| "resolve_conflict"` (with `resolution: "supersede_a" \| "supersede_b" \| "merge" \| "dismiss_false_positive"` and optional `mergedPayload`). | Sole path to grant `approved` authority or resolve `MemoryConflict`s. **Overview → Attention Queue** or **Project Memory → Review Queue**. |
| `ui_run_approve` | Approve an `awaiting_review` `ExecutionRun` (`runId`) and optionally move the linked task straight to `done` (`allowDone: true`). | **Overview → Attention Queue** or **Work → Task Detail Drawer → History & Agent**. |
| `ui_task_complete` | Explicitly complete a task into a `done` column (`action: "complete"`, default) or reopen a `done` task into a non-`done` column (`action: "reopen"`). | Sole path into or out of `done`-role columns (`task_move` blocks both for agents). **Work → Board** or **Task Detail Drawer**. |
| `ui_task_delete` | Hard-delete a task permanently (`taskId`). | Prefer `task_update({ archived: true })` from agents; hard deletion is human-only in **Work → Task Detail Drawer**. |
| `ui_run_shell_action` | Execute a column's configured `shell_command` stage action for a task (`taskId`, optional `timeoutMs`). | Never triggered automatically by column moves (`POD-08` / `POD-09` / `TU-1`); captures bounded stdout/stderr in `audit` timeline. **Work → Board / Task Detail Drawer**. |

### Chat Dispatch Transport (2)

| Tool | Purpose & Key Capabilities | Guardrails & Where Human Triggers It |
| :--- | :--- | :--- |
| `ui_instruction_queue` | Queue a human `InstructionDispatch` to the agent and/or post a human message (`queueDispatch: false` posts message only). | **Chat** tab composer. |
| `ui_dispatch_transition` | Transition `InstructionDispatch` bridge state (`sending`, `delivered`, `delivery_unknown`, `acknowledged`, `failed`, `allowResendUnknown`). | Host transport + manual human recovery (**Chat → Pending Instructions → Resend / Mark Acknowledged**). |

---

## 3. How to Guide the Human When a Boundary Is Reached

- **Task ready to close:** Move task to a `review` column via `task_move`, end run with `outcome: "awaiting_review"`, and tell the human: *"Task `<ID>` is in Review — approve the run or mark it Done in **Overview → Attention Queue** or **Work → Task Detail → History & Agent**."*
- **Task in `done` needs reopening:** Tell the human to reopen it from **Work → Board / Task Detail** (`ui_task_complete(action: "reopen")`).
- **Governed memory proposal / correction / conflict / rejection of a `proposed` entry:** Direct the human to **Project Memory → Review Queue** (or **Overview → Attention Queue**).
- **Need a new project, workspace binding, column edit, or shell stage action:** Direct the human to **Header → Project & Workflow Settings** (or the task's stage action button on **Work → Board**).
