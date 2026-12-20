# Kanban Gravity V2 — Product Requirements Document (PRD)

> **Document Status:** Authoritative Product Source of Truth (`V2.0 Shipped Baseline`, `2026-12-16`)
> **Repository:** <https://github.com/groovybronx/kanban-gravity-v2>
> **Supersedes:** [docs/archive/V2_PRODUCT_SPEC.md](./docs/archive/V2_PRODUCT_SPEC.md) (100% of functional rules absorbed without loss) and legacy V1 `docs/PRD.md` (`groovybronx/kanban-gravity`)
> **Companion Specifications:** [V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md) · [V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md) · [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) · [DESIGN.md](./DESIGN.md)
> **Governance & Roadmap:** [V2_PRODUCT_OWNER_DECISIONS.md](./docs/governance/V2_PRODUCT_OWNER_DECISIONS.md) (`POD-01`–`POD-13`) · [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-01`–`ADR-12`) · [ROADMAP.md](./ROADMAP.md)

---

## 1. Executive Summary, Problem Statement & Product Vision

### 1.1 Problem Statement

AI coding agents increasingly execute multi-step software engineering work across interrupted sessions, parallel tools, and evolving repositories. Traditional task trackers and ad-hoc markdown notes fail in four structural ways when shared between humans and AI agents:

1. **Dual-State & Status Drift:** Mixing Kanban board column placement with separate task status flags creates contradictory state between what humans see and what agents execute.
2. **Ephemeral or Unverified Memory:** Knowledge scattered across chat logs or unreviewed note files degrades into duplicates, silent contradictions, and stale rules.
3. **Lossy History:** Fixed-size event arrays (such as V1's 1,000-event cap) silently erase significant project decisions while polluting feeds with low-value chat or transport noise.
4. **Unsafe Autonomy Boundaries:** Without a strict trust boundary between model-callable tools and human-confirmed actions, agents risk prematurely closing tasks, overwriting approved architecture rules, or executing unapproved shell commands.

### 1.2 Product Vision

**Kanban Gravity V2** is a local-first, persistent project workspace shared by humans and AI agents inside Antigravity. It is neither a bare task tracker nor a passive wiki: the **Kanban Board** remains the central operational interface, backed by structured evolving memory, preserved future ideas, an uncapped auditable timeline, and reliable agent session continuity.

### 1.3 Five Non-Negotiable Capabilities

1. **Board:** Organize current work and track task progress across validated pipeline stages.
2. **Ideas:** Preserve future work, exploratory thinking, and potential directions without polluting active execution lanes.
3. **Dynamic Project Memory:** Maintain structured, evolving, provenance-backed knowledge through predefined, theme-specific schemas.
4. **Timeline:** Preserve significant project events and history without duplicating chat transcripts or noisy transport ticks.
5. **Session Continuity:** Enable AI agents to resume interrupted or multi-session work using validated checkpoints and traceable context assembly.

---

## 2. Target Users & Human-Agent Operating Contract

### 2.1 Target Personas

- **Human Supervisor / Developer (Primary Operator):** Owns product direction, architectural integrity, final task acceptance (`Done`), memory governance, and sensitive local host operations. Interacts primarily through the 4-tab React 19 MCP App UI (`Overview | Work | Project Memory | Chat`).
- **Autonomous Coding Agent (AI Collaborator):** Executes scoped engineering tasks across sessions via the model-accessible MCP tools ([V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools)). Reads structured project context, progresses work up to `review`, captures ideas, proposes/enriches memory with provenance, and saves resumable checkpoints.

### 2.2 Operating Contract Between Humans and AI Agents

- **Agent Autonomy:** Agents read project context, execute tasks, update progress and checklists, capture ideas, enrich/correct project memory, record significant timeline events, save checkpoints, identify blockers, and prepare next safe actions.
- **Human Control:** Humans retain exclusive authority over strategic priorities, scope changes, high-impact architectural/rule approvals, resolving memory contradictions, approving completed runs, closing tasks (`Done`), and executing sensitive/destructive host operations.
- **Compounding Utility:** As work accumulates, retrieval remains fast and focused because historical records stay indexed in SQLite/FTS5 and bounded by relevance rather than silently truncated or dumped wholesale.
- **Packaged Agent Cognitive Layer:** Because consuming agents never read the development repository's `PRD.md` or `docs/specs/`, the shipped plugin separates concerns cleanly across always-on rules ([plugin/rules/AGENTS.md](./plugin/rules/AGENTS.md): activation gate, hook reflexes, non-negotiable HITL & stage invariants), the progressive-disclosure operational skill ([plugin/skills/kanban-gravity-v2/SKILL.md](./plugin/skills/kanban-gravity-v2/SKILL.md): entity/lifecycle decision matrix, `ContextAssembler` priority order & `valid | stale | unverified` freshness handling, modular situation playbooks, red flags), and two on-demand references ([references/mcp-tools.md](./plugin/skills/kanban-gravity-v2/references/mcp-tools.md) for all 25 model tools, 7 strict memory schemas, and fixed identity conventions; [references/ui-tools.md](./plugin/skills/kanban-gravity-v2/references/ui-tools.md) for the 13 human-only `["app"]` UI tools and 4-tab UI map).

---

## 3. Complete Functional Requirements

### 3.1 Project & Workspace Management

#### Responsibilities

A **Project** is the top-level isolation boundary and workspace anchor. It owns:

- Project identity (`id`, `slug`, `name`, `description`) and sequential key prefix (`keyPrefix`, e.g., `KBG`).
- Optional local workspace directory binding (`workspacePath`) used for Git inspection, file linking, and shell stage actions.
- Workflow pipeline configuration (`WorkflowColumn[]`).
- Supervision policy settings (`ProjectSettings`) governing memory theme auto-activation vs. approval requirements and context token budgets.
- All scoped entities: Tasks, Ideas, Memory entries, Timeline events, Conversations, Sessions, and Runs.

#### Lifecycle

- **`active`:** Normal operational state; selectable in the workspace switcher and targeted by default/explicit MCP calls.
- **`archived`:** Read-only historical preservation. Archived projects are hidden from default lists unless requested (`includeArchived: true`), reject new task/session mutations, and remain fully searchable for historical reference. Hard deletion is reserved for explicit human administration with confirmation (`ui_project_archive` preferred over deletion).

#### Project Settings & Supervision

Each Project configures:

- **Workflow Preset / Columns (`POD-03`, Approved Option A):** Initialized from the 4-column default (`To Do` [`backlog`], `In Progress` [`active`], `Review` [`review`], `Done` [`done`]) or customized columns mapped to the 4 normalized `WorkflowColumn.role` values.
- **Supervision Profile:**
  - _Governed Memory Themes_ (default: `architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) always require human approval before gaining `approved` authority.
  - _Operational Memory Themes_ (default: `reference`, `troubleshooting`) may be marked `verified` by agents when backed by evidence, with optional human review queue visibility.
- **Default Context Budget:** Default token budget (e.g., `6000` tokens) for `project_get_context` and `session_start`.
- **Workspace Directory Selection (`TU-3`):** Supports native OS folder selection (`osascript` on macOS, PowerShell on Windows, `zenity`/`kdialog` on Linux) with server-side directory validation and deterministic manual path input fallback for headless/SSH/CI environments.

#### Relationships

- `Project (1) → (N) WorkflowColumn`
- `Project (1) → (N) Task`
- `Project (1) → (N) Idea`
- `Project (1) → (N) MemoryEntry`
- `Project (1) → (N) TimelineEvent`
- `Project (1) → (N) AgentSession`
- `Project (1) → (N) Conversation`

---

### 3.2 Board & Tasks

#### Authoritative Workflow & Status Rule

- **Business Stage Authority:** `Task.columnId` references the task's current `WorkflowColumn`, and that column's normalized `WorkflowColumn.role` (`backlog | active | review | done`) is the **sole authoritative representation** of the task's business stage. Displayed column names never determine business stage; agents and backend services rely strictly on normalized roles rather than column titles. Any `stageRole` shown in APIs or UI is derived directly from `WorkflowColumn.role`—never stored as a competing `Task.status` field.
- **Technical Execution Separation:** Agent execution state lives exclusively on `ExecutionRun.status` (`queued | running | blocked | interrupted | awaiting_review | approved | failed`), remaining independent of `Task` business stages.
- **Completion & Governance Gate:** Completing an `ExecutionRun` (`awaiting_review`) may advance an unblocked task into a `review` column, **never** into a `done` column. Column customization or entering a column must **never** bypass server-side authorization, supervision policies, or memory governance. A task enters `done` only through explicit human action (`ui_task_complete` / human UI move with explicit confirmation).

#### Initial & Custom Workflow Columns (`POD-03`, Approved Option A)

- **Rule 1 — Default Workflow:**
  1. `To Do` (`role: "backlog"`)
  2. `In Progress` (`role: "active"`)
  3. `Review` (`role: "review"`)
  4. `Done` (`role: "done"`)
- **Rules 2–5 — Customizable Columns, Strict Roles & Minimum Valid Workflow:**
  - Users may add, rename, reorder, and delete workflow columns (deletion/reassignment governed by `POD-02`).
  - Every `WorkflowColumn` must declare exactly one normalized `role` from `{ backlog, active, review, done }`; users cannot create arbitrary roles.
  - Multiple columns may share the same normalized `role` (e.g., `Development`, `Testing`, `Integration` all mapped to `active`).
  - Every valid workflow must retain at least **one `backlog`**, **one `active`**, and **one `done`** column; `review` columns are optional.
- **Rule 6 — WIP Limits:** WIP limits (`1..99 | null`) are optional and advisory; exceeding a WIP limit produces a visible warning (`wipWarning`) without automatically preventing a task from being moved.
- **Rule 7 — Stage Actions:** Columns may configure `agent_prompt` or `shell_command` stage actions (`WorkflowColumn.actionJson`) with distinct semantics:
  - _`agent_prompt`:_ May be eligible for `Autonomous` or `Supervised` execution depending on project supervision policy (`POD-08`) and configured trigger conditions; cannot advance a task to `done` or bypass governance.
  - _`shell_command`:_ Must remain subject to server-side authorization and human approval (`Approval Required`, `POD-08`, `POD-09`, `TU-1`); a column transition **never** by itself authorizes or triggers a shell command.
  - Entering a column never bypasses authorization, supervision policies, or approval requirements; full trigger, principal, idempotency, retry, and audit contracts are defined in [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md).
- **Rule 8 — Changing a Column's Role:** Every change to a column's normalized `role` (regardless of source or destination role) requires explicit human confirmation explaining that every task in that column will acquire a different business stage. Display-name-only changes and column reordering do **not** require role-change confirmation. Approved role changes execute transactionally inside SQLite and record `TimelineEvent` (`WorkflowColumnRoleChanged`) audit history without weakening authorization or supervision rules.

#### Column Deletion & Reassignment Rules (`POD-02`, Approved Option A)

- _Column with active tasks (`archivedAt === null`):_ Deletion is rejected by default (`COLUMN_NOT_EMPTY`) unless the user explicitly selects a destination `reassignToColumnId` in the UI; all active tasks are atomically moved to that destination in one transaction with `TimelineEvent` records (`TaskMoved` / `WorkflowColumnRemoved`).
- _Column with only archived tasks (`archivedAt !== null`):_ Deletion does not trap the user; archived tasks are safely reassigned to a fallback column (`reassignArchivedToColumnId`, defaulting after confirmation to the nearest column sharing the same `role`, or `backlog`), preserving each archived task's `legacyColumnTitle` and `legacyColumnRole` metadata.

#### Task Lifecycle & Blockers

- **Creation:** Created in a non-terminal column (`role !== "done"`, defaulting to the first `backlog` column).
- **Progression:** Moves across columns via human drag/action or authorized agent transitions (`task_move`, or `session_start` / `session_end` forward stage progression up to `review`).
- **Blocked Indicator (Transversal):** `blocked: boolean` + `blockerReason: string | null` overlays any column without requiring a "Blocked" column. Blocking a task pauses active `ExecutionRun` progression; unblocking clears `blockerReason` and makes paused/blocked runs resumable.
- **Archival:** `archivedAt: timestamp | null`. Archived tasks leave active Board lanes, keep all links/runs/history intact, and can be restored (`archived: false`).

#### Task Data Model (Functional View)

- Identity & Placement: `id` (`<PREFIX>-<N>`), `projectId`, `columnId`, `sortOrder`.
- Specification: `title`, `description`, `acceptanceCriteria`, `priority` (`low | medium | high | critical`), `tags[]`, `assignee`, `dueDate`.
- Progress & Evidence: `checklistItems[]` (individually addressable `{ id, text, done, sortOrder }`), `linkedFiles[]`, `gitLinks[]` (branch + verified commit SHAs).
- Transversal & Relations: `blocked`, `blockerReason`, `entityLinks[]` (links to parent `Idea`, related `Task`s, and supporting/implemented `MemoryEntry` items), `archivedAt`, `createdAt`, `updatedAt`.

#### Task History & Agent Activity Within a Task

- **Task History:** Filtered view of `TimelineEvent` (`entityType = "task"`, `entityId = task.id`) showing creation, stage moves, blocker changes, Git links, and run milestones.
- **Agent Activity Inside a Task:** Displayed as a compact, secondary **Execution & Continuity** section in the Task Detail drawer (latest run badge, active/interrupted checkpoint summary, touched files, approve/request-changes controls)—never competing with the task's business checklist, acceptance criteria, and comments.

---

### 3.3 Ideas

#### Purpose & Separation from the Board

Ideas preserve future work, exploratory notes, and architectural hypotheses **outside** the Kanban execution pipeline. Ideas never carry a `columnId` or `ExecutionRun` and never clutter Board WIP limits.

#### Idea Lifecycle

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

#### Idea Data Model & Promotion Rules (`POD-05` & `POD-13`, Approved Option A)

- **Fields:** `id` (`<PREFIX>-I<N>`), `projectId`, `title`, `summary`, `explorationNotes`, `status` (`captured | exploring | promoted | archived`), `priority`, `tags[]`, `pinned`, `archivedAt`, `createdAt`, `updatedAt`.
- **No Internal Idea Subtasks:** Ideas do **not** carry internal checklists or subtask hierarchies (`TaskChecklistItem` belongs strictly to `Task`). When an Idea expands into structured actionable steps, it promotes into 1..N `Task` records.
- **Promotion (`idea_promote`):**
  - Can generate **1 to N** `Task` records in a chosen non-terminal column (`role !== "done"`).
  - An Idea **can be promoted more than once** (e.g., phased breakdown into follow-up tasks); subsequent promotions append new `EntityLink` relationships while keeping `status = "promoted"`.
  - Creates explicit `EntityLink(task, "derived_from", idea)` relationships.
  - Preserves the original Idea's identity (`id`), `explorationNotes`, `TimelineEvent`s, and `Conversation` history intact (never converted into or replaced by a Task).
- **Restoration:** Archived Ideas can be restored anytime (`idea_update(archived: false)`), returning to `promoted` if linked `derived_from` tasks exist, or `captured` (or `exploring` if `explorationNotes` is non-empty).
- **Relationships with Memory (`POD-13`):** Ideas created from or linked to `MemoryEntry` items use explicit typed links (`EntityLink(idea, "derived_from", memory)` when derived from memory, or `EntityLink(idea, "relates_to" | "evidences", memory)` during exploration), keeping the `MemoryEntry`, its provenance, and its revisions intact across Idea promotion and archival.

---

### 3.4 Dynamic Project Memory

Detailed schema, deduplication, and FTS5 ranking mechanics are specified in [V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md). At the product level:

- **7 Built-In Typed Themes (`POD-07`):**
  - _5 Governed Themes (human approval required for `approved` authority):_ `architecture`, `domain_rule`, `convention`, `requirement`, `constraint`.
  - _2 Operational Themes (agent-verifiable with evidence):_ `reference`, `troubleshooting`.
  - _V2.0 UI Boundary:_ V2.0 ships the 7 built-in themes in the UI while keeping `memory_theme_schemas` extensible in SQLite for V2.1 runtime UI editing.
- **No Separate Notes Library (`POD-04`, Approved Option A):** Unstructured notes are modeled as `MemoryEntry` items (e.g., `reference` or `proposed` entries) rather than a separate V1 Notes silo.
- **Reliability & Governance (`POD-06`, Approved Option A):**
  - Entries progress through explicit reliability tiers (`proposed`, `observed`, `verified`, `approved`, `deprecated`).
  - Agents **never** silently overwrite `approved` memory; they submit corrections via `memory_mutate(op: "correct")` or surface conflicts (`MemoryConflict`) for human resolution in the Approval & Contradiction Queue.
  - Every mutation records an immutable `MemoryRevision` with full provenance (`actorType`, `actorId`, `sourceRef`, `reason`).
- **4-Layer Deduplication & Layered FTS5 Retrieval (`ADR-05`):** Prevents duplicate memory bloat via canonical key matching, normalized title/body similarity, FTS5 candidate lookup, and explicit conflict detection.

---

### 3.5 Timeline

#### What Belongs in the Timeline

The Timeline is an **append-only, uncapped** ledger of **significant project events**:

- **Project events:** Project created, workspace linked, workflow columns updated, project archived.
- **Task events:** Task created, moved across workflow stages, blocked/unblocked, Git branch/commits linked, archived/restored.
- **Idea events:** Idea captured, promoted to tasks, archived.
- **Memory & Decision events:** Memory proposed, verified, human-approved, rejected, enriched, corrected, deprecated/superseded, contradiction detected/resolved.
- **Agent & Checkpoint events:** Session started/resumed, execution run started/completed/failed/interrupted/approved, milestone checkpoint saved, explicit agent-recorded milestone (`timeline_record`), shell stage action result (summary + exit status).

#### What Does NOT Belong in the Timeline

- Individual `Chat` / `Conversation` messages (`MessageAdded` noise removed from main timeline).
- Low-level instruction bridge transport state changes (`sending`, `delivered`, backoff retry ticks).
- Read-only queries or context inspections.

#### Provenance & Contextual Visibility

Every `TimelineEvent` records `actorType` (`human | agent | system`), `actorId`, `significance` (`milestone | normal | audit`), `entityType`/`entityId`, optional `sessionId`/`runId`, and structured `payloadJson`. In the UI, Timeline appears **in context** (Project Overview feed, Task/Idea/Memory detail history) rather than as a competing primary workflow tab.

#### Retention, Pagination & Archival Strategy (`POD-12`, Approved Option A)

- **No Silent History Deletion:** Significant project events (`milestone` and `normal` `TimelineEvent` records) and `MemoryRevision` history are **never** truncated or deleted by fixed array caps (eliminating V1's 1,000-event truncation).
- **Cursor Pagination & Indexed Queries:** Both UI feeds and `timeline_query` retrieve bounded pages (keyset cursor `(createdAt, id)` or `(limit, offset)`, max 100 items/page) backed by SQLite indexes and `fts_timeline`.
- **Five-Tier Retention Separation:**
  1. **Permanent Meaningful Project Events (`TimelineEvent` `milestone`/`normal`):** Retained indefinitely in active SQLite tables (or optionally cold-archived with intact index headers for multi-year projects).
  2. **Permanent Knowledge History (`MemoryRevision` & source provenance):** Retained indefinitely alongside every `MemoryEntry`.
  3. **Operational Execution Records (`ExecutionRun`, `SessionCheckpoint`):** Retained across active/completed tasks for execution continuity and debugging; never mixed into permanent decision deletion.
  4. **Temporary / Bulky Snapshots (`ContextSnapshot`, `ContextRetrievalEvent`, `idempotency_keys`):** Governed by an explicit Product-Owner-configured operational cleanup policy (`POD-12`; default is **non-destructive / disabled archival pruning** until concrete thresholds are validated under `TU-4`).
  5. **Shell Outputs & Technical Artifacts:** `audit` stdout/stderr blobs are size-capped inline at capture time (`64 KiB` in `actionRunner.ts`, optionally offloaded to `<dataDir>/archives/...`); cold `.jsonl.gz` archival of aged `audit` logs retains SQLite index headers so archived events remain discoverable and restorable on demand without deleting meaningful project history.

---

### 3.6 Session Continuity, Chat & Privileged Human Channel

- **Resumable Sessions & Checkpoints:** Agents open work via `session_start` (creating/resuming an `AgentSession` + `ExecutionRun` + bounded `ContextSnapshot`), persist structured progress via `session_checkpoint`, and close via `session_end`. Interrupted or crashed runs remain inspectable and resumable with traceable context provenance.
- **Scoped Chat & Durable Instruction Dispatch:** Supports a `Project General` thread and entity-scoped `Task` / `Idea` threads. Human instructions sent to agents track explicit `InstructionDispatch` states (`queued | sent | acknowledged | failed | delivery_unknown`), with human recovery actions (`Resend`, `Mark Acknowledged`) when host delivery confirmation is uncertain.
- **Fail-Closed Privileged Human Channel (`POD-08`, `POD-09`, `TU-1`):** All privileged UI operations (`ui_*`: task completion to `done`, governed memory approval/rejection, conflict resolution, run approval, column role/deletion mutations, shell stage actions, project archive) are isolated via `visibility: ["app"]` host-router enforcement and server-side `AuthorizationService` checks. Model callers cannot invoke or forge them.

---

## 4. User Experience & Information Architecture

### 4.1 Top-Level Navigation (4 Primary Spaces — `POD-01`, Approved Option A)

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

### 4.2 Screen Responsibilities

1. **Overview:** Concise project landing view. Displays project summary, workspace/Git status, progress across workflow roles, **Attention Queue** (awaiting-review runs, blocked tasks, proposed memory/decisions, open memory contradictions, failed/uncertain instructions), and the **Project Timeline** (filterable by significance/category/actor).
2. **Work (Central Operational Interface):** Houses two sub-views under one workspace:
   - **Board (`Lanes` / `List`):** The primary Kanban interface for active `Task` management, drag-and-drop or `← / →` progression, WIP telemetry, blocker badges, and stage actions.
   - **Ideas:** Dedicated triage and exploration list (`Captured`, `Exploring`, `Promoted`, `Archived`) with one-click idea promotion into linked Tasks (`idea_promote`).
   - **Task / Idea Detail Drawer:** Tabbed inspector (`Details`, `Links & Git`, `History & Agent` where entity Timeline and secondary `ExecutionRun`/`SessionCheckpoint` controls reside).
3. **Project Memory:** First-class structured knowledge explorer grouped by **Theme**, showing reliability badges (`Observed`, `Verified`, `Approved`), canonical keys, provenance links, full revision history diffs, and the **Approval & Contradiction Queue**.
4. **Chat:** Unified project-wide (`Project General`) and entity-scoped (`Task` / `Idea`) conversation threads paired with durable `InstructionDispatch` status and explicit human recovery (`Resend` / `Mark Acknowledged` for `delivery_unknown`).
5. **Secondary Utility Modals (Accessible from Header):** Global FTS5 Search (`Cmd/Ctrl+K`), Quick Capture (`+ New Task / Idea / Memory`), and Project & Workflow Settings (including column roles, deletion reassignment, workspace picker, and stage actions).

### 4.3 Visual Design Contract

All UI surfaces, atmospheric tokens, typography, status semantics, and signature component patterns must strictly conform to [DESIGN.md](./DESIGN.md).

---

## 5. End-to-End User Journeys

1. **Daily Board Execution & Human Acceptance:** Human or agent creates a task in `To Do` (`backlog`). Agent starts a session (`session_start`), moves task to `In Progress` (`active`), checks off checklist items, links Git commits (`task_link_git`), saves a checkpoint, and completes the run into `Review` (`review`, `awaiting_review`). Human inspects evidence in **Overview → Attention Queue** or the **Task Detail Drawer**, approves the run, and explicitly moves the task to `Done`.
2. **Idea Capture, Exploration & Phased Promotion:** User or agent captures a rough concept via `idea_capture` (`captured`), refines `explorationNotes` (`exploring`), and promotes it into 1..N linked tasks (`idea_promote`). The Idea remains intact (`promoted`) with `derived_from` links and can be promoted again in later phases without losing history.
3. **Agent Memory Governance & Contradiction Resolution:** Agent proposes an architectural decision (`memory_propose`) or suggests a correction to an existing approved rule (`memory_mutate(op: "correct")`). If a conflict is detected, a `MemoryConflict` surfaces in **Overview** and **Project Memory → Review Queue**. Human inspects the revision diff and approves, rejects, or resolves the contradiction.
4. **Interrupted Agent Session Recovery:** An agent session terminates mid-task. A subsequent agent calls `session_start` / `project_get_context`, receives the latest `SessionCheckpoint`, active blockers, and bounded FTS5-ranked project memory (`ContextSnapshot`), and resumes cleanly without repeating completed work.
5. **Scoped Chat Dispatch & Recovery:** Human posts an instruction in a task-scoped Chat thread. If host delivery confirmation times out (`delivery_unknown`), the UI surfaces explicit `Resend` and `Mark Acknowledged` controls so no instruction is silently dropped or duplicated.

---

## 6. Non-Functional Requirements (NFRs)

- **Local-First Concurrency & Crash Safety (`TU-2`):** SQLite runs in `WAL` mode with `BEGIN IMMEDIATE` transactions, bounded `SQLITE_BUSY` retries, `PRAGMA foreign_keys = ON`, and `SIGKILL` recovery across multiple Antigravity windows.
- **Search & Context Performance (`ADR-05`):** FTS5 lexical search across Tasks, Ideas, Memory, and Timeline remains fast and bounded by token budgets (`default 6000` tokens) without silent truncation of permanent history.
- **Security & Trust Boundary (`TU-1`, `POD-08`, `POD-09`):** Strict `visibility: ["app"]` isolation for privileged UI tools; fail-closed server-side authorization; zero shell execution triggered automatically by column moves.
- **Clean MCP Surface (`POD-11`, Approved Strict Clean Break):** Strict split between model-accessible and `["app"]`-only UI tools (authoritative inventory & counts in [V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools)) with zero V1 `--legacy-aliases` or compatibility shims.
- **Token-Efficient MCP v2 Wire Contract (`V2.0.1 Lot 2`):** Model-accessible tools default to compact **TOON** serialization (`@toon-format/toon`, with opt-in `format: "json"`), while `["app"]`-only UI tools and React UI calls (`ExtAppsMcpClient`) remain pure JSON. `project_get_context` and `session_start` emit flat **`ContextSnapshot v2`** payloads strictly bounded to `<= 8,192` UTF-8 bytes inline (preventing host `output.txt` spills while preserving SQLite audit rows and `availableCounts`), and search tools (`task_search`, `idea_search`, `timeline_query`, `memory_query`) default to compact `detail: "index"` with safe pagination limits (`50`) before on-demand drill-down.
- **Self-Contained Plugin Packaging (`ADR-12`):** The distributable Antigravity plugin lives in an isolated `plugin/` directory passing `agy plugin validate --strict ./plugin`, shipping `plugin/dist/kanban-mcp.mjs` (Node `>= 22.13.0` pre-flight launcher), `plugin/dist/kanban-server.mjs`, and `plugin/dist/ui/index.html` (single-file React 19 bundle) with zero runtime `node_modules` or external CDN dependencies, plus `aux_pane` `hideFloatingComposer: true` to protect the Chat tab composer.
- **Cross-Platform Workspace Picker (`TU-3`):** Verified native picker on macOS (`darwin`), contract-verified on Linux/Windows, with deterministic manual fallback on headless/SSH/CI environments.

---

## 7. Release Scope & Roadmap Boundaries

### 7.1 V2.0 Shipped Baseline (`M1`–`M3`, `M5`, `M6`)

- Complete SQLite schema & migrations (`0001`–`0006`), Core Work Domain, Dynamic 7-Theme Memory + 4-Layer Dedup + FTS5, Session Continuity & `AuthorizationService`, MCP Server ([V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools)), React 19 4-tab Glassmorphism UI, `TU-3` Workspace Picker UI + fallback, and automated test suite (see `ROADMAP.md` for latest counts).

### 7.2 V2.0 Maintenance / Hardening (Open Technical Items)

Tracked in [ROADMAP.md](./ROADMAP.md) and [V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md):

1. **`TU-2` `D5` (`G0-C`):** Genuine OS PID reuse verification (synthetic `D5-2S` passes; genuine OS-level PID reuse remains `NOT_TESTED`).
2. **`TU-4`:** Operational `ContextSnapshot` retention & cold-archival threshold validation (`POD-12` remains non-destructive by default until ratified).
3. **`ADR-05`:** Formal numerical latency threshold ratification on the 7-theme FTS5 benchmark baseline.

### 7.3 Cap V2.1+ Backlog

- **`POD-07` Custom Memory Theme UI Editor:** Runtime UI creation/editing of custom `memory_theme_schemas` (storage registry already extensible in V2.0; UI editor explicitly deferred to V2.1).
- Future product enhancements approved via the PRD-First Alignment workflow in [AGENTS.md](./AGENTS.md).

### 7.4 Explicit Non-Goals (Out of Scope)

- **V1 → V2 Data Migration Importer (`M4` Descoped, `2026-12-14`):** V2 starts on a clean greenfield SQLite database; `POD-10`, `ADR-10`, and Acceptance `#14` are retired.
- **V1 MCP Legacy Aliases (`POD-11`):** No `--legacy-aliases` flag and no V1 compatibility shims.
- **Passive Wiki / Standalone Notes App (`POD-04`):** No separate unstructured Notes silo outside Dynamic Project Memory.
- **Chat Transcript Dumping in Timeline:** Individual messages and transport ticks never enter `TimelineEvent`.
- **Autonomous Task Closure or Unapproved Shell Execution:** Agents never move tasks to `done` or run shell commands without explicit human approval.

---

## 8. Acceptance Criteria & Product Guardrails

### 8.1 Active Acceptance Criteria (`#1`–`#13`)

All 13 active acceptance criteria defined in [V2_TARGET_ARCHITECTURE.md §7](./docs/specs/V2_TARGET_ARCHITECTURE.md) (`#1` Work CRUD/checklist/tags, `#2`–`#7` Memory themes/governance/dedup/conflicts/FTS5, `#8`–`#9` Continuity/checkpoints, `#10` Chat dispatch recovery, `#11`–`#12` Privileged channel isolation & authorization, `#13` Transactional rollback) are verified in V2.0 (`#14` V1 migration retired).

### 8.2 PRD-First Product Guardrails (Line-of-Dev Checklist)

Every future feature, UX change, or MCP tool proposal must pass these five checks before implementation:

1. **Single-Authority Integrity:** Does it preserve `Task.columnId → WorkflowColumn.role` as the sole business stage and keep `ExecutionRun.status` strictly separate?
2. **Human-Agent Trust Boundary:** Does it respect the model vs. privileged UI (`["app"]`) split defined in [V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools), never allowing agents to auto-close tasks, overwrite `approved` memory, or trigger shell actions without human approval?
3. **Board + Memory Clarity:** Does it strengthen one of the 5 core capabilities without adding competing top-level tabs (`POD-01`) or polluting Board/Timeline with noise?
4. **History & Provenance Honesty:** Does it preserve append-only significant events and revision lineage without silent truncation or silent fallbacks?
5. **Spec & PRD Synchronization:** If approved behavior changes, are `PRD.md`, affected `docs/specs/`, and `DESIGN.md` updated in the same PR?
