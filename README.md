# Kanban Gravity V2

**Kanban Gravity V2** is a local-first, persistent project workspace shared by humans and AI agents inside **Antigravity**. Built as a self-contained MCP App plugin (SQLite + FTS5 backend, 37-tool MCP server, React 19 UI, and packaged agent rules/skills), it keeps the **Kanban Board** as the central operational interface while backing it with structured project memory, preserved ideas, an uncapped timeline, and resumable agent session continuity.

---

## Five Core Capabilities

1. **Board & Tasks (`Work → Board`)**
   - **Single Stage Authority:** `Task.columnId → WorkflowColumn.role` (`backlog | active | review | done`) is the sole source of truth for business stage — eliminating dual-state drift between board columns and separate status flags.
   - Customizable workflow columns (rename, reorder, add, safe delete with atomic task reassignment), advisory WIP limits, drag-and-drop & keyboard progression, transversal blockers (`blocked` + `blockerReason` across any column), individually addressable checklist items (with an incomplete-checklist confirmation guard before `Done`), copyable key badges (`KBG-12`), Git branch/commit linking, and typed `EntityLink` relationships.
2. **Ideas (`Work → Ideas`)**
   - Dedicated exploration inbox (`captured | exploring | promoted | archived`) kept strictly outside active Kanban lanes and WIP limits.
   - Server-side filtering by status, `#tag`, and pinned state.
   - Phased promotion (`idea_promote`) into `1..N` linked tasks (`derived_from`) while preserving the original Idea, its exploration notes, timeline, and conversation history.
3. **Dynamic Project Memory (`Project Memory`)**
   - Structured, evolving knowledge across **7 built-in themes**:
     - *5 Governed themes* (human approval required for `approved` authority): `architecture`, `domain_rule`, `convention`, `requirement`, `constraint`.
     - *2 Operational themes* (agent-verifiable with evidence): `reference`, `troubleshooting`.
   - 4-layer deduplication & conflict detection, immutable `MemoryRevision` history with provenance diffs, human Approval & Contradiction Queue, and layered SQLite FTS5 retrieval.
4. **Uncapped Contextual Timeline (`Overview` & Entity Drawers)**
   - Append-only ledger of significant project events (tasks, ideas, memory governance, sessions/runs, milestones) with cursor pagination — free of chat transcript noise or fixed array caps.
5. **Resumable Session Continuity & Scoped Chat (`Chat` & `History & Agent`)**
   - Tracked `AgentSession`, `ExecutionRun`, and `SessionCheckpoint` records with Git/file staleness validation so interrupted or multi-session agent work resumes without repeating completed steps.
   - **Token-efficient MCP v2 wire contract:** compact **TOON** serialization by default for the 25 agent tools (pure **JSON** for the UI), flat `ContextSnapshot v2` bounded to `<= 8 KB` inline, and `detail: "index"` search defaults.
   - Project-wide and entity-scoped (`Task` / `Idea`) Chat threads with tracked `InstructionDispatch` states and explicit `Resend` / `Mark Acknowledged` recovery.

---

## Interface & Human-Agent Trust Boundary

- **4-Tab React 19 MCP App (`aux_pane` & `global`):**
  - **Overview:** Project health, workspace/Git status, **Attention Queue** (awaiting-review runs, blockers, proposed memory, open conflicts, pending instructions), and filterable Project Timeline.
  - **Work:** Board (`Lanes` / `List`), Ideas inbox, and tabbed Task/Idea detail drawers (`Details`, `Links & Git`, `History & Agent`).
  - **Project Memory:** Theme explorer, entry inspector with revision diffs, and Review & Contradiction Queue.
  - **Chat:** `Project General` and entity-scoped threads with instruction delivery tracking.
  - Header utilities: Global FTS5 Search (`Cmd/Ctrl+K`), Quick Capture (`Task / Idea / Memory`), and Project & Workflow Settings (with native OS workspace picker + manual fallback).
- **Strict 37-Tool Split (Fail-Closed):**
  - **25 model-accessible tools** (`project_*`, `task_*`, `idea_*`, `memory_*`, `timeline_*`, `session_*`, `conversation_*`, `instruction_acknowledge`) paired with packaged runtime rules ([plugin/rules/AGENTS.md](./plugin/rules/AGENTS.md)) and workflow skills ([plugin/skills/kanban-gravity-v2/SKILL.md](./plugin/skills/kanban-gravity-v2/SKILL.md)).
  - **12 `["app"]`-only privileged UI tools (`ui_*`):** reserved strictly for human actions in the UI — closing tasks to `Done`, reopening tasks from `Done`, approving/rejecting governed memory, resolving conflicts, approving runs, mutating/deleting workflow columns, archiving projects, and running `shell_command` stage actions.

---

## Installation (Antigravity Plugin from GitHub)

### Requirements

- **Node.js `>= 22.13.0`** (uses built-in `node:sqlite` with `WAL` mode and `FTS5` — zero runtime `node_modules`).
- **Antigravity** (`agy` CLI).

### Install from This Repository

```bash
git clone https://github.com/groovybronx/kanban-gravity-v2.git
cd kanban-gravity-v2
npm ci
npm run build
```

Then install the built `plugin/` bundle into Antigravity (choose one):

- **Via Antigravity CLI** (`agy plugin install` takes a local plugin directory):

  ```bash
  agy plugin install ./plugin
  agy plugin enable kanban-gravity-v2
  ```

- **Via the included installer script** (clean self-contained copy into `~/.gemini/config/plugins/kanban-gravity-v2` with automatic strict validation):

  ```bash
  npm run install:plugin
  ```

- **Live development symlink** (`~/.gemini/config/plugins/kanban-gravity-v2 -> ./plugin`):

  ```bash
  npm run install:plugin -- --link
  ```

- **From a GitHub Release `.zip`:** Download and extract the release archive, then run `agy plugin install <extracted-plugin-dir>`.

All local data is stored in Antigravity's `${PLUGIN_DATA}` directory (`SQLite WAL`, `PRAGMA foreign_keys = ON`).

---

## Development & Packaging

```bash
npm run build            # Builds plugin/dist/ui/index.html, plugin/dist/kanban-server.mjs, plugin/dist/kanban-mcp.mjs
npm run validate:plugin  # Runs `agy plugin validate --strict ./plugin`
npm run pack:plugin      # Builds and validates a distributable release .zip in release/
npm run typecheck        # Strict TypeScript check (server + UI)
npm run lint             # ESLint check
npm test                 # Full Vitest suite (unit, service, MCP InMemoryTransport, jsdom UI, packaging audit, FTS5 benchmark)
```

---

## Documentation

| Document | Role |
| :--- | :--- |
| [PRD.md](./PRD.md) | Authoritative Product Requirements Document (vision, capabilities, 4-tab UX, user journeys, guardrails) |
| [DESIGN.md](./DESIGN.md) | Visual design system (glassmorphism tokens, typography, component patterns) |
| [ROADMAP.md](./ROADMAP.md) | Shipped V2.0 baseline, V2.0.1 hardening waves, technical probes (`TU-1`–`TU-4`, `ADR-05`), and V2.1+ backlog |
| [AGENTS.md](./AGENTS.md) | Repository operating manual, architecture map, and unified task lifecycle |
| [docs/specs/](./docs/specs/) | Technical specifications (`V2_DOMAIN_MODEL.md`, `V2_MEMORY_SPEC.md`, `V2_TARGET_ARCHITECTURE.md`) |
| [docs/governance/](./docs/governance/) | Living governance registers (`POD-01`–`POD-13`, `ADR-01`–`ADR-12`, `V2_OPEN_QUESTIONS.md`) |
| [docs/README.md](./docs/README.md) | Documentation index (find the right doc by question type) |
| [docs/history/](./docs/history/) | Delivered milestone plans and walkthroughs, merged per batch |
| [docs/milestones/](./docs/milestones/) | Active (not yet delivered) task plans |
