---
name: kanban-gravity-v2
description: >-
  Use when managing structured project work (Kanban tasks, Ideas, Timeline),
  querying or proposing dynamic 7-theme project memory, resuming tracked agent
  sessions, or responding to Kanban Gravity V2 UI-dispatched instructions.
---

# Kanban Gravity V2 — Agent Playbooks

Use the **25 V2 model-accessible MCP tools** cleanly (zero V1 legacy aliases).
For the full parameter reference of all 25 tools and the 7 built-in memory themes, read [references/mcp-tools.md](./references/mcp-tools.md).

## Playbook 1: Start or Resume Tracked Work

1. Call `project_list` (if `projectId` is unknown) or `project_open` to inspect active projects and workflow columns.
2. Call `session_start` with `projectId` (and `taskId` or `resumeSessionId` when applicable) to receive a bounded `ContextSnapshot`, active blockers, latest `SessionCheckpoint`, and relevant FTS5-ranked project memory.
3. If the prompt came from the Chat UI with an instruction ID, call `instruction_acknowledge({ projectId, instructionId, sessionId })` immediately.
4. Confirm you have the exact `columnId` values before mutating tasks (`WorkflowColumn.role` is the sole stage authority).

## Playbook 2: Execute Tasks & Link Evidence

1. Before creating a task, run `task_search` to prevent duplicates.
2. Move an active task into an `active` column with `task_move` (never guess `columnId`).
3. Update progress incrementally with `task_update` using atomic array helpers (`addTags`, `removeTags`, `addLinkedFiles`, `addChecklistItems`, `toggleChecklistItemIds`). If blocked, pass `blocked: true` with a non-empty `blockerReason`.
4. Link verified branch and changed file state via `task_link_git`.
5. Move finished work to a `review` column (`task_move`), persist a final `session_checkpoint`, and call `session_end` with `outcome: "awaiting_review"`. **Never attempt to move a task into a `done` column.**

## Playbook 3: Capture & Promote Ideas

1. Capture rough concepts outside the Kanban lanes with `idea_capture` (after checking `idea_search`).
2. Refine scope and notes using `idea_update` (`status: "exploring"`).
3. Promote an idea into `1..N` linked tasks with `idea_promote` — the original Idea stays preserved with `derived_from` links for phased delivery.

## Playbook 4: Dynamic 7-Theme Project Memory

1. Inspect active schemas with `memory_list_themes` if unsure which theme fits (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint` are governed; `reference`, `troubleshooting` are operational).
2. Always query existing knowledge first with `memory_query` (start with compact index results, then drill into `entryId` or revisions as needed).
3. Propose new structured entries via `memory_propose` with concrete `provenance`. Built-in 4-layer deduplication detects exact duplicates and contradictions automatically.
4. To refine or correct existing entries, use `memory_mutate` (`op: "enrich" | "correct" | "deprecate" | "restore"`). Corrections against `approved` entries stage a proposal for human review rather than overwriting canonical policy.

## Playbook 5: Handoff & Verification

Before concluding or pausing a tracked session:

1. Call `session_checkpoint` with `objective`, `currentState`, `completedWork`, `decisions`, `assumptions`, `blockers`, and `memoryRefs`.
2. Record major project milestones sparingly with `timeline_record` (do not dump raw chat chatter into the timeline).
3. Call `session_end` (`awaiting_review`, `paused`, `blocked`, or `failed`) and post a concise summary in the scoped thread via `conversation_post` when relevant.
