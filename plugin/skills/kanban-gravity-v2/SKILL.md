---
name: kanban-gravity-v2
description: >-
  Operating guide for Kanban Gravity V2 across all 25 model MCP tools.
  Use whenever working in a tracked workspace or when the user asks to open the
  Kanban board/UI, inspect project status or blockers, frame/plan/create/update/move/link
  tasks with checklists, capture or promote ideas, query/propose/enrich/correct 7-theme
  project memory, start/checkpoint/resume/end tracked coding sessions, audit or record
  timeline milestones, or read/reply to scoped Kanban Chat threads and UI instructions.
---

# Kanban Gravity V2 — Skill Router & Verification Guide

Kanban Gravity V2 is a local-first workspace backed by SQLite + FTS5 search, bounded `ContextAssembler` snapshots, fail-closed `AuthorizationService`, and a 4-tab MCP App UI (`Overview | Work | Project Memory | Chat`). It integrates six coordinated subsystems: **Kanban Board (`Task`)**, **Ideas Inbox (`Idea`)**, **7-Theme Project Memory (`Memory`)**, **Resumable Sessions (`AgentSession` / `ExecutionRun` / `SessionCheckpoint`)**, **Auditable Timeline (`TimelineEvent`)**, and **Scoped Chat & Instructions (`Conversation` / `InstructionDispatch`)**.

## Progressive Disclosure — Read On Demand

| Document | When to Read | What It Contains |
| :--------------------------------------------------------- | :---------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| [references/workflows.md](./references/workflows.md) | Before executing any non-trivial Kanban workflow | Full entity & lifecycle matrix, `ContextSnapshot v2` priority order, `freshness` verdict handling, and complete **Playbooks A–G** |
| [references/mcp-tools.md](./references/mcp-tools.md) | Before calling tools whose parameters are not in context | Identity conventions, all **25 model tools** (args, enums, return shapes), all **7 strict memory theme schemas**, provenance rules, error codes |
| [references/ui-tools.md](./references/ui-tools.md) | When guiding the human in the UI or hitting HITL boundaries | 4-tab UI map, all **13 human-only `ui_*` tools** (never call them), exact UI handoff instructions |
| [examples/task-lifecycle.md](./examples/task-lifecycle.md) | When framing or executing a full task end-to-end | Complete JSON payload walkthrough from `project_open` and `task_create` through `session_end` |

---

## Quick Playbook Selector

Pick the matching playbook(s) in [references/workflows.md](./references/workflows.md):

| Situation | Playbook | Primary Tools |
| :--------------------------------------------------------------- | :--------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| Open UI, check board/blockers, discover `columnId`s | **Playbook A** — Orient Read-Only | `project_open`, `project_get_context` |
| New feature, component, UX/stack choice, or ambiguous request | **Playbook B** — Frame & Validate (Plan-First) | `task_create`, `conversation_post` |
| Execute approved task or sequential multi-task wave | **Playbook C** — Tracked Execution | `session_start`, `task_move`, `task_update`, `task_link_git`, `session_checkpoint`, `session_end` |
| Out-of-scope follow-up or future concept breakdown | **Playbook D** — Ideas & Multi-Promotion | `idea_search`, `idea_capture`, `idea_update`, `idea_promote` |
| Check, record, enrich, correct, or retire durable knowledge | **Playbook E** — 7-Theme Project Memory | `memory_query`, `memory_propose`, `memory_mutate` |
| Acknowledge UI directives, align plans, report blockers/handoffs | **Playbook F** — Scoped Chat & Instructions | `instruction_acknowledge`, `conversation_read`, `conversation_post` |
| Audit project history or mark a major milestone | **Playbook G** — Timeline Ledger | `timeline_query`, `timeline_record` |

---

## Step Verification Gates

Confirm each tool response explicitly before advancing to the next step:

| Step | What to Verify in Response | Failure Signal |
| :------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------- |
| `project_open` | Capture authoritative `columns[].id` & `role`; inspect `attention` queue | Never guess `columnId`; handle pending `attentionInstructions` first |
| `task_create` | Task includes `description`, `acceptanceCriteria`, `checklist`, `tags`, `linkedMemoryIds` | Bare task with `checklist: []` — fix immediately via `task_update` |
| `session_start` | `run` is non-null; inspect `freshness` (`valid \| stale \| unverified`) and `pendingInstructions` | `run: null` means `taskId` was omitted — re-bind with `resumeSessionId` + `taskId` |
| `task_move` | Returned `stageRole` matches expected column (`active` or `review`) | `FORBIDDEN` if targeting/leaving a `done` column |
| `task_link_git` | `addedFiles` lists all verified changed files and `gitSnapshot` shows expected branch/HEAD | Missing files or `workspaceAccessible: false` |
| Pre-`review` handoff | All completed `checklist` items checked; `session_checkpoint` saved with `memoryRefs` & `staleIfPaths`; `conversation_post` delivery summary posted | Unchecked items, missing checkpoint, or empty task chat thread |
| `session_end` | Run finalized with `awaiting_review \| paused \| blocked \| failed` **after** `task_move(review)` | Ending run while task is still in `active` |

---

## Critical Red Flags

- Creating a task without `checklist`, `acceptanceCriteria`, or governing `linkedMemoryIds`.
- Jumping into code on an ambiguous/multi-choice request without running **Playbook B** (plan + task thread + confirmation).
- Calling `session_start` without `taskId`, or assuming `session_end` moves the task to `review`.
- Forgetting to enrich `reference` memory (`memory_mutate(op: "enrich")`) when adding commands, endpoints, or scripts.
- Looking for a `task_link` tool (none exists — use `task_create(linkedMemoryIds)` or `task_update(addLinks / removeLinks)`).
- Blocking a task without a non-empty `blockerReason`, or calling `memory_mutate(op: "deprecate")` on a `proposed` entry.
- Running a blind 4-tool search cascade (`task_search` + `idea_search` + `timeline_query` + `memory_query`) on startup when `project_open` / `project_get_context` already provided bounded context.
