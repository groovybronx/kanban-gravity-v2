# Kanban Gravity V2 — Consolidated Product Specification

> **ARCHIVED (`2026-12-16`):** Superseded by the canonical root [PRD.md](../../PRD.md), which absorbs 100% of this specification's functional rules without loss. Retained here as a read-only historical artifact.

> **Specification Maturity (Historical Snapshot):** Specification Complete: Yes | Product Owner Approved: Partial (`POD-03` Option A Approved `2026-12-12`; `POD-10` Superseded `2026-12-14`; `POD-01`, `POD-02`, `POD-04`–`POD-09`, `POD-11`–`POD-13` `Proposed` in [V2_PRODUCT_OWNER_DECISIONS.md](../governance/V2_PRODUCT_OWNER_DECISIONS.md)) | Technically Validated: Partial (pending `TU-1`–`TU-4` in [V2_OPEN_QUESTIONS.md](../governance/V2_OPEN_QUESTIONS.md)) | **Implementation Authorized: No**  
> **Repository:** <https://github.com/groovybronx/kanban-gravity-v2>  
> **Supersedes:** V1 functional assumptions in `docs/PRD.md` (from `groovybronx/kanban-gravity`)

---

## 1. Product Vision & Core Capabilities

**Kanban Gravity** is a persistent project workspace shared by humans and AI agents. It is neither a bare task tracker nor a passive wiki: the **Kanban Board** remains the central operational interface, backed by structured evolving memory, preserved future ideas, an auditable timeline, and reliable agent session continuity.

### Five Non-Negotiable Capabilities

1. **Board:** Organize current work and track task progress across validated pipeline stages.
2. **Ideas:** Preserve future work, exploratory thinking, and potential directions without polluting active execution lanes.
3. **Dynamic Project Memory:** Maintain structured, evolving, provenance-backed knowledge through predefined, theme-specific schemas.
4. **Timeline:** Preserve significant project events and history without duplicating chat transcripts or noisy transport ticks.
5. **Session Continuity:** Enable AI agents to resume interrupted or multi-session work using validated checkpoints and traceable context assembly.

### Operating Contract Between Humans and AI Agents

- **Agent Autonomy:** Agents read project context, execute tasks, update progress and checklists, capture ideas, enrich/correct project memory, record significant timeline events, save checkpoints, identify blockers, and prepare next safe actions.
- **Human Control:** Humans retain authority over strategic priorities, scope changes, high-impact architectural/rule approvals, resolving memory contradictions, approving completed runs, closing tasks (`Done`), and executing sensitive/destructive host operations.
- **Compounding Utility:** As work accumulates, retrieval remains fast and focused because historical records stay indexed and bounded by relevance rather than silently truncated or dumped wholesale.

---

## 2. Project

### 2.1 Responsibilities

A **Project** is the top-level isolation boundary and workspace anchor. It owns:

- Project identity (`id`, `slug`, `name`, `description`) and sequential key prefix (`keyPrefix`, e.g., `KBG`).
- Optional local workspace directory binding (`workspacePath`) used for Git inspection, file linking, and shell stage actions.
- Workflow pipeline configuration (`WorkflowColumn[]`).
- Supervision policy settings (`ProjectSettings`) governing memory theme auto-activation vs. approval requirements and context token budgets.
- All scoped entities: Tasks, Ideas, Memory entries, Timeline events, Conversations, Sessions, and Runs.

### 2.2 Lifecycle

- **`active`:** Normal operational state; selectable in the workspace switcher and targeted by default/explicit MCP calls.
- **`archived`:** Read-only historical preservation. Archived projects are hidden from default lists unless requested (`includeArchived: true`), reject new task/session mutations, and remain fully searchable for historical reference. Hard deletion is reserved for explicit human administration with confirmation (`ui_project_archive` preferred over deletion).

### 2.3 Project Settings & Supervision

Each Project configures:

- **Workflow Preset / Columns (`POD-03` Approved Option A, `2026-12-12`):** Initialized from the 4-column default (`To Do` [`backlog`], `In Progress` [`active`], `Review` [`review`], `Done` [`done`]) or customized columns mapped to the 4 normalized `WorkflowColumn.role` values.
- **Supervision Profile:**
  - _Governed Memory Themes_ (default: `architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) always require human approval before gaining `approved` authority.
  - _Operational Memory Themes_ (default: `reference`, `troubleshooting`) may be marked `verified` by agents when backed by evidence, with optional human review queue visibility.
- **Default Context Budget:** Default token budget (e.g., `6000` tokens) for `project_get_context` and `session_start`.

### 2.4 Relationships

- `Project (1) → (N) WorkflowColumn`
- `Project (1) → (N) Task`
- `Project (1) → (N) Idea`
- `Project (1) → (N) MemoryEntry`
- `Project (1) → (N) TimelineEvent`
- `Project (1) → (N) AgentSession`
- `Project (1) → (N) Conversation`

---

## 3. Board & Tasks

### 3.1 Authoritative Workflow & Status Rule

**Non-negotiable V2 Rule:** Kanban Gravity V2 eliminates the V1 dual-state conflict (`card.columnId` vs. `card.taskStatus`).

- **Business Stage Authority:** `Task.columnId` references the task's current `WorkflowColumn`, and that column's normalized `WorkflowColumn.role` (`backlog | active | review | done`) is the **sole authoritative representation** of the task's business stage. Displayed column names never determine business stage; agents and backend services rely strictly on normalized roles rather than column titles. Any `stageRole` shown in APIs or UI is derived directly from `WorkflowColumn.role`—never stored as a competing `Task.status` field.
- **Technical Execution Separation:** Agent execution state lives exclusively on `ExecutionRun.status` (`queued | running | blocked | interrupted | awaiting_review | approved | failed`), remaining independent of `Task` business stages.
- **Completion & Governance Gate:** Completing an `ExecutionRun` (`awaiting_review`) may advance an unblocked task into a `review` column, **never** into a `done` column. Column customization or entering a column must **never** bypass server-side authorization, supervision policies, or memory governance. A task enters `done` only through explicit human action (`task_move` from human UI or `ui_task_complete` / explicit `moveToDone` confirmation).

### 3.2 Initial & Custom Workflow Columns _(Approved `POD-03`, Option A, `2026-12-12`)_

- **Rule 1 — Default Workflow:**
  1. `To Do` (`role: "backlog"`)
  2. `In Progress` (`role: "active"`)
  3. `Review` (`role: "review"`)
  4. `Done` (`role: "done"`)
- **Rules 2–5 — Customizable Columns, Strict Roles & Minimum Valid Workflow:**
  - Users may add, rename, reorder, and delete workflow columns (deletion/reassignment UX remains subject to pending Product Owner decision **`POD-02`**, not yet approved).
  - Every `WorkflowColumn` must declare exactly one normalized `role` from `{ backlog, active, review, done }`; users cannot create arbitrary roles.
  - Multiple columns may share the same normalized `role` (e.g., `Development`, `Testing`, `Integration` all mapped to `active`).
  - Every valid workflow must retain at least **one `backlog`**, **one `active`**, and **one `done`** column; `review` columns are optional.
- **Rule 6 — WIP Limits:** WIP limits (`1..99 | null`) are optional and advisory; exceeding a WIP limit produces a visible warning (`wipWarning`) without automatically preventing a task from being moved.
- **Rule 7 — Stage Actions:** Columns may configure `agent_prompt` or `shell_command` stage actions (`WorkflowColumn.actionJson`) with distinct semantics:
  - _`agent_prompt`:_ May be eligible for `Autonomous` or `Supervised` execution depending on project supervision policy (remaining compatible with pending **`POD-08`**) and configured trigger conditions; cannot advance a task to `done` or bypass governance.
  - _`shell_command`:_ Must remain subject to server-side authorization and human approval (`Approval Required`, compatible with pending **`POD-08`**, **`POD-09`**, and **`TU-1`**); a column transition **never** by itself authorizes or triggers a shell command.
  - Entering a column never bypasses authorization, supervision policies, or approval requirements; full trigger, principal, idempotency, retry, and audit contracts are defined in [V2_TARGET_ARCHITECTURE.md](./V2_TARGET_ARCHITECTURE.md#column-stage-action-contracts-pod-03-rule-7--specification-required-before-implementation) (pending implementation).
- **Rule 8 — Changing a Column’s Role:** Every change to a column's normalized `role` (regardless of source or destination role) requires explicit human confirmation explaining that every task in that column will acquire a different business stage. Display-name-only changes and column reordering do **not** require role-change confirmation. Approved role changes execute transactionally inside SQLite and record `TimelineEvent` (`WorkflowColumnRoleChanged`) audit history without weakening authorization or supervision rules.
- **Column Deletion & Reassignment Rules _(Target behavior — pending explicit PO approval of `POD-02`)_:**
  - _Column with active tasks (`archivedAt === null`):_ Deletion is rejected by default (`COLUMN_NOT_EMPTY`) unless the user explicitly selects a destination `reassignToColumnId` in the UI; all active tasks are atomically moved to that destination in one transaction with `TimelineEvent` records (`TaskMoved` / `WorkflowColumnRemoved`).
  - _Column with only archived tasks (`archivedAt !== null`):_ Deletion does not trap the user; archived tasks are safely reassigned to a fallback column (`reassignArchivedToColumnId`, defaulting after confirmation to the nearest column sharing the same `role`, or `backlog`), preserving each archived task's `legacyColumnTitle` and `legacyColumnRole` metadata.

### 3.3 Task Lifecycle & Blockers

- **Creation:** Created in a non-terminal column (`role !== "done"`, defaulting to the first `backlog` column).
- **Progression:** Moves across columns via human drag/action or authorized agent transitions (`task_move`, or `session_start` / `session_end` forward stage progression up to `review`).
- **Blocked Indicator (Transversal):** `blocked: boolean` + `blockerReason: string | null` overlays any column without requiring a "Blocked" column. Blocking a task pauses active `ExecutionRun` progression; unblocking clears `blockerReason` and makes paused/blocked runs resumable.
- **Archival:** `archivedAt: timestamp | null`. Archived tasks leave active Board lanes, keep all links/runs/history intact, and can be restored (`archived: false`).

### 3.4 Task Data Model (Functional View)

- Identity & Placement: `id` (`<PREFIX>-<N>`), `projectId`, `columnId`, `sortOrder`.
- Specification: `title`, `description`, `acceptanceCriteria`, `priority` (`low | medium | high | critical`), `tags[]`, `assignee`, `dueDate`.
- Progress & Evidence: `checklistItems[]` (individually addressable `{ id, text, done, sortOrder }`), `linkedFiles[]`, `gitLinks[]` (branch + verified commit SHAs).
- Transversal & Relations: `blocked`, `blockerReason`, `entityLinks[]` (links to parent `Idea`, related `Task`s, and supporting/implemented `MemoryEntry` items), `archivedAt`, `createdAt`, `updatedAt`.

### 3.5 Task History & Agent Activity Within a Task

- **Task History:** Filtered view of `TimelineEvent` (`entityType = "task"`, `entityId = task.id`) showing creation, stage moves, blocker changes, Git links, and run milestones.
- **Agent Activity Inside a Task:** Displayed as a compact, secondary **Execution & Continuity** section in the Task Detail drawer (latest run badge, active/interrupted checkpoint summary, touched files, approve/request-changes controls)—never competing with the task's business checklist, acceptance criteria, and comments.

---

## 4. Ideas

### 4.1 Purpose & Separation from the Board

Ideas preserve future work, exploratory notes, and architectural hypotheses **outside** the Kanban execution pipeline. Ideas never carry a `columnId` or `ExecutionRun` and never clutter Board WIP limits.

### 4.2 Idea Lifecycle

The Idea lifecycle uses exactly four clear states: `captured`, `exploring`, `promoted`, and `archived`.

```mermaid
stateDiagram-v2
    [*] --> captured: "idea_capture"
    captured --> exploring: "idea_update (explorationNotes)"
    exploring --> promoted: "idea_promote (1..N Tasks)"
    captured --> promoted: "idea_promote (1..N Tasks)"
    promoted --> promoted: "idea_promote again (additional Tasks)"
    captured --> archived: "idea_update (archived: true)"
    exploring --> archived: "idea_update (archived: true)"
    promoted --> archived: "idea_update (archived: true)"
    archived --> captured: "Restore (if no promoted tasks)"
    archived --> promoted: "Restore (if promoted tasks exist)"
```

### 4.3 Idea Data Model & Promotion Rules

- **Fields:** `id` (`<PREFIX>-I<N>` or preserved V1 ID), `projectId`, `title`, `summary`, `explorationNotes`, `status` (`captured | exploring | promoted | archived`), `priority`, `tags[]`, `pinned`, `archivedAt`, `createdAt`, `updatedAt`.
- **No Internal Idea Subtasks:** Ideas do **not** carry internal checklists or subtask hierarchies (`TaskChecklistItem` belongs strictly to `Task`). When an Idea expands into structured actionable steps, it promotes into 1..N `Task` records.
- **Promotion (`idea_promote`, pending `POD-05`):**
  - Can generate **1 to N** `Task` records in a chosen non-terminal column (`role !== "done"`).
  - An Idea **can be promoted more than once** (e.g., phased breakdown into follow-up tasks); subsequent promotions append new `EntityLink` relationships while keeping `status = "promoted"`.
  - Creates explicit `EntityLink(task, "derived_from", idea)` relationships.
  - Preserves the original Idea's identity (`id`), `explorationNotes`, `TimelineEvent`s, and `Conversation` history intact (never converted into or replaced by a Task).
- **Restoration:** Archived Ideas can be restored anytime (`idea_update(archived: false)`), returning to `promoted` if linked `derived_from` tasks exist, or `captured` (or `exploring` if `explorationNotes` is non-empty).
- **Relationships with Memory:** Ideas created from or linked to `MemoryEntry` items use explicit typed links (`EntityLink(idea, "derived_from", memory)` when derived from memory, or `EntityLink(idea, "relates_to" | "evidences", memory)` during exploration), keeping the `MemoryEntry`, its provenance, and its revisions intact across Idea promotion and archival.

---

## 5. Timeline

### 5.1 What Belongs in the Timeline

The Timeline is an **append-only, uncapped** ledger of **significant project events**:

- **Project events:** Project created, workspace linked, workflow columns updated, project archived.
- **Task events:** Task created, moved across workflow stages, blocked/unblocked, Git branch/commits linked, archived/restored.
- **Idea events:** Idea captured, promoted to tasks, archived.
- **Memory & Decision events:** Memory proposed, verified, human-approved, rejected, enriched, corrected, deprecated/superseded, contradiction detected/resolved.
- **Agent & Checkpoint events:** Session started/resumed, execution run started/completed/failed/interrupted/approved, milestone checkpoint saved, explicit agent-recorded milestone (`timeline_record`), shell stage action result (summary + exit status).

### 5.2 What Does NOT Belong in the Timeline

- Individual `Chat` / `Conversation` messages (`MessageAdded` noise removed from main timeline).
- Low-level instruction bridge transport state changes (`sending`, `delivered`, backoff retry ticks).
- Read-only queries or context inspections.

### 5.3 Provenance & Contextual Visibility

Every `TimelineEvent` records `actorType` (`human | agent | system`), `actorId`, `significance` (`milestone | normal | audit`), `entityType`/`entityId`, optional `sessionId`/`runId`, and structured `payloadJson`. In the UI, Timeline appears **in context** (Project Overview feed, Task/Idea/Memory detail history) rather than as a competing primary workflow tab.

### 5.4 Retention, Pagination & Archival Strategy

- **No Silent History Deletion:** Significant project events (`milestone` and `normal` `TimelineEvent` records) and `MemoryRevision` history are **never** truncated or deleted by fixed array caps (eliminating V1's 1,000-event truncation).
- **Cursor Pagination & Indexed Queries:** Both UI feeds and `timeline_query` retrieve bounded pages (keyset cursor `(createdAt, id)` or `(limit, offset)`, max 100 items/page) backed by SQLite indexes and `fts_timeline`.
- **Five-Tier Retention Separation (pending `POD-12`):**
  1. **Permanent Meaningful Project Events (`TimelineEvent` `milestone`/`normal`):** Retained indefinitely in active SQLite tables (or optionally cold-archived with intact index headers for multi-year projects).
  2. **Permanent Knowledge History (`MemoryRevision` & source provenance):** Retained indefinitely alongside every `MemoryEntry`.
  3. **Operational Execution Records (`ExecutionRun`, `SessionCheckpoint`):** Retained across active/completed tasks for execution continuity and debugging; never mixed into permanent decision deletion.
  4. **Temporary / Bulky Snapshots (`ContextSnapshot`, `ContextRetrievalEvent`, `idempotency_keys`):** Governed by an explicit Product-Owner-configured operational cleanup policy (`POD-12`; default is **non-destructive / disabled archival pruning** until PO selects an explicit retention count/age/size rule).
  5. **Shell Outputs & Technical Artifacts:** `audit` stdout/stderr blobs are size-capped inline at capture time (`64 KiB` in `actionRunner.ts`, optionally offloaded to `<dataDir>/archives/...`); cold `.jsonl.gz` archival of aged `audit` logs retains SQLite index headers so archived events remain discoverable and restorable on demand without deleting meaningful project history.

---

## 6. User Experience & Screen Architecture

### 6.1 Top-Level Navigation (4 Primary Spaces)

```mermaid
flowchart TD
    Root["Kanban Gravity V2 Shell"] --> Nav1["Overview"]
    Root --> Nav2["Work"]
    Root --> Nav3["Project Memory"]
    Root --> Nav4["Chat"]

    Nav1 --> O1["Project Health & Progress"]
    Nav1 --> O2["Attention Queue (Approvals, Blockers, Conflicts)"]
    Nav1 --> O3["Contextual Project Timeline"]

    Nav2 --> W1["Board (Lanes / List)"]
    Nav2 --> W2["Ideas Library (Captured / Exploring / Promoted / Archived)"]
    Nav2 --> W3["Task & Idea Detail Drawers (incl. Entity Timeline & Secondary Agent Drawer)"]

    Nav3 --> M1["Theme Explorer (Architecture, Rules, Conventions, etc.)"]
    Nav3 --> M2["Memory Entry Inspector & Revision Diffs"]
    Nav3 --> M3["Review & Contradiction Resolution Queue"]

    Nav4 --> C1["Project General Thread & Scoped Task/Idea Threads"]
    Nav4 --> C2["Pending Instruction Queue & Recovery Controls"]

    classDef nav fill:#1e293b,stroke:#38bdf8,color:#f8fafc
    classDef sub fill:#0f172a,stroke:#64748b,color:#e2e8f0
    class Root,Nav1,Nav2,Nav3,Nav4 nav
    class O1,O2,O3,W1,W2,W3,M1,M2,M3,C1,C2 sub
```

### 6.2 Screen Responsibilities

1. **Overview:** Concise project landing view. Displays project summary, workspace/Git status, progress across workflow roles, **Attention Queue** (awaiting-review runs, blocked tasks, proposed memory/decisions, open memory contradictions, failed/uncertain instructions), and the **Project Timeline** (filterable by significance/category/actor).
2. **Work (Central Operational Interface):** Houses two sub-views under one workspace:
   - **Board (`Lanes` / `List`):** The primary Kanban interface for active `Task` management, drag-and-drop or `← / →` progression, WIP telemetry, blocker badges, and stage actions.
   - **Ideas:** Dedicated triage and exploration list (`Captured`, `Exploring`, `Promoted`, `Archived`) with one-click idea promotion into linked Tasks (`idea_promote`).
   - **Task / Idea Detail Drawer:** Tabbed inspector (`Details`, `Links & Git`, `History & Agent` where entity Timeline and secondary `ExecutionRun`/`SessionCheckpoint` controls reside).
3. **Project Memory:** First-class structured knowledge explorer grouped by **Theme**, showing reliability badges (`Observed`, `Verified`, `Approved`), canonical keys, provenance links, full revision history diffs, and the **Approval & Contradiction Queue**.
4. **Chat:** Unified project-wide (`Project General`) and entity-scoped (`Task` / `Idea`) conversation threads paired with durable `InstructionDispatch` status and explicit human recovery (`Resend` / `Mark Acknowledged` for `delivery_unknown`).
5. **Secondary Utility Modals (Accessible from Header):** Global FTS5 Search (`Cmd/Ctrl+K`), Quick Capture (`+ New Task / Idea / Memory`), and Project & Workflow Settings (including column roles and stage actions).
