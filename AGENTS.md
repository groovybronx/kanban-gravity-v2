# Kanban Gravity V2 — Agent Operating Manual

**Kanban Gravity V2** (`groovybronx/kanban-gravity-v2`) is a local-first Antigravity MCP App plugin for structured task management, dynamic 7-theme project memory, resumable agent session continuity, and human-supervised workflows.

> **Baseline:** V2.0 (`M1`–`M3`, `M5`, `M6`; `M4` descoped) is shipped on `main`. Active `develop` includes `V2.0.1` Lots 1–3 (backend hardening, dual-format TOON/JSON + flat `ContextSnapshot v2 <= 8 KB` + `detail: "index"`, and Work/Board/Ideas UX + human-only Done reopen). Greenfield V2 codebase — never introduce V1 shims or `--legacy-aliases` (`POD-11`).

---

## 1. Architecture & Codebase Map

Always inspect existing modules before adding new types, schemas, or helpers to avoid duplication:

- **Runtime:** Node.js `>= 22.13.0`, SQLite (`node:sqlite` `DatabaseSync`, `WAL` mode, `FTS5`), TypeScript strict mode.
- **MCP Surface (`37` tools):** `25` model-accessible tools (TOON default for agents, JSON for UI) + `12` `["app"]`-only privileged UI tools (`ui_*`).
- **UI:** React 19 4-tab MCP App (`Overview | Work | Project Memory | Chat`) bundled as a single file (`plugin/dist/ui/index.html`) per [DESIGN.md](./DESIGN.md).
- **Key Paths:**
  - `src/shared/` — **Shared contract layer** (`schemas/*` Zod definitions, `errors.ts`, `defaults.ts`, `version.ts`). Reuse these across server, MCP, and UI instead of redefining types.
  - `src/server/` — SQLite storage & migrations (`storage/`), domain services (`services/`), continuity & process identity (`runtime/`), `AuthorizationService`, MCP server + projection (`mcp/`), and Node pre-check launcher (`plugin/dist/kanban-mcp.mjs` + `plugin/dist/kanban-server.mjs`).
  - `src/ui/` — React 19 views, drawers, modals, hooks (`useProjectSync`), `mcpClient`, and glassmorphism theme tokens.
  - `plugin/` — Isolated Antigravity plugin bundle (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `rules/AGENTS.md`, `skills/kanban-gravity-v2/`, generated `dist/`).
  - `tests/` — Unit, service, MCP `InMemoryTransport`, `jsdom` UI, packaging audit, and FTS5 benchmark suites.
  - `scripts/` — Local installer (`install-plugin.mjs`) and release archive packager (`pack-plugin.mjs`).

---

## 2. Technical Documentation as Active Compass

Technical documentation is not passive archive material: **consult it before designing** to keep direction coherent and prevent code duplication, and **update it in the same task** whenever behavior, contracts, or decisions evolve.

| Topic                                                              | Authoritative Document                                                                                                                            |
| :----------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Product Requirements, UX, User Journeys, Scope & Guardrails**    | [PRD.md](./PRD.md)                                                                                                                                |
| **Visual Design System (tokens, surfaces, typography)**            | [DESIGN.md](./DESIGN.md)                                                                                                                          |
| **Baseline, Maintenance/Hardening (`D5`, `TU-4`, `ADR-05`), V2.1** | [ROADMAP.md](./ROADMAP.md)                                                                                                                        |
| **Domain Model (14 entities, invariants, state machines)**         | [docs/specs/V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md)                                                                                  |
| **Dynamic Project Memory (7 themes, governance, 4-layer dedup)**   | [docs/specs/V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md)                                                                                    |
| **Technical Architecture (SQLite, Continuity, Auth, 37-tool MCP)** | [docs/specs/V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md)                                                                    |
| **Product Owner Decisions (`POD-01`–`POD-13`)**                    | [docs/governance/V2_PRODUCT_OWNER_DECISIONS.md](./docs/governance/V2_PRODUCT_OWNER_DECISIONS.md)                                                  |
| **Architecture Decision Records (`ADR-01`–`ADR-12`)**              | [docs/governance/V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md)                                                    |
| **Open Post-V2.0 Probes (`TU-2 D5`, `TU-4`, `ADR-05`)**            | [docs/governance/V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md)                                                                    |
| **Empirical Probes (`TU-1`, `TU-2`, `TU-3`)**                      | [experiments/TU-2_EXPERIMENT_PROTOCOL.md](./experiments/TU-2_EXPERIMENT_PROTOCOL.md) & [experiments/tu-2/README.md](./experiments/tu-2/README.md) |
| **Task/Milestone Plans & Walkthroughs**                            | [docs/milestones/](./docs/milestones/)                                                                                                            |
| **Archived Pre-V2 Docs (read-only snapshots)**                     | [docs/archive/](./docs/archive/)                                                                                                                  |

---

## 3. Non-Negotiable Invariants

1. **Spec & PRD Alignment:** Before implementing any feature, UX change, or MCP evolution, verify alignment with [PRD.md](./PRD.md) (§8.2), [DESIGN.md](./DESIGN.md), and [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md). Flag any scope expansion or behavioral deviation for explicit user approval, and update affected docs in the same task.
2. **Single Workflow Stage Authority:** `Task.columnId -> WorkflowColumn.role` (`backlog | active | review | done`) is the sole authoritative business stage. Never add a competing stored `Task.status`, and keep `ExecutionRun.status` strictly separate.
3. **Human-Agent Trust Boundary:** Enforce the exact `25` model vs. `12` `["app"]`-only UI split via `AuthorizationService` (fail-closed). Model callers never move tasks to `done`, overwrite `approved` memory, approve runs, or trigger `shell_command` stage actions.
4. **Data Integrity & Concurrency:** Preserve `PRAGMA foreign_keys = ON`, `WAL` mode, `BEGIN IMMEDIATE` write transactions, bounded `SQLITE_BUSY` retries, and uncapped append-only `TimelineEvent` (`milestone`/`normal`) and `MemoryRevision` history.
5. **Strict Typing & Explicit Errors:** Zero `any` in TypeScript. Never swallow errors with silent fallbacks — propagate or surface actionable failures.
6. **Honest Governance:** Never claim an untested limit as validated (e.g., `TU-2` `D5` genuine OS PID reuse remains `NOT_TESTED`). Report code-vs-doc discrepancies explicitly.

---

## 4. Unified Task Lifecycle (Kanban + Docs + Git + Chronicle)

`plugin/rules/AGENTS.md` defines the universal Kanban tool rules (frugality, HITL gates, memory governance). **This section defines the single execution and closure order for this repository** so Kanban, technical docs, Git, and Chronicle stay synchronized without short-circuiting each other.

A task is **independent of a Pull Request**: PRs happen only _after_ user validation of one or more completed tasks.

### Phase 1 — Frame & Align (Before Editing Code)

1. **Ground in Specs & Existing Code:** Read the relevant sections of §2 docs and inspect existing schemas/services (`src/shared/`, `src/server/services/`, `src/ui/`) to avoid duplicating logic or drifting from architecture.
2. **Separate Investigation from Implementation:** If a task is an investigation, deliver verified findings, spec impact, and concrete options to the user **before** writing an implementation plan.
3. **Write & Approve a Dedicated Task Plan:** Save the task plan in `docs/milestones/<TASK>_<SHORT_NAME>_PLAN.md` (project-relative links) and obtain user approval before editing code.
4. **Bind Kanban State:** Start a task-bound session (`session_start(taskId)`), move the card to `active`, and link the plan file to the card (`task_update(addLinkedFiles)`).

### Phase 2 — Implement & Keep Docs Aligned

1. **Reuse First:** Extend existing schemas (`src/shared/schemas/`) and transactional service helpers (`*InTx`) rather than duplicating validation or DB access.
2. **Sync Docs as Direction Evolves:** If contracts, MCP parameters, schemas, UX, or governance change, update the affected docs (`PRD.md`, `ROADMAP.md`, `docs/specs/*`, `docs/governance/*`, `plugin/skills/*`, `plugin/rules/*`) **in the same task**.
3. **Background Technical Hygiene:** Run `typecheck`, `lint`, and relevant tests as a safety net while iterating — **green checks are a prerequisite, never the definition of "task done"**.

### Phase 3 — Close the Task (Strict Order, Required Before Any Next Task)

1. **Audit Technical Doc Sync:** Confirm every doc affected by the task reflects the actual code and decisions.
2. **Write the Walkthrough:** Create `docs/milestones/<TASK>_<SHORT_NAME>_WALKTHROUGH.md` (decisions, touched files, verification evidence).
3. **Commit Atomically:** Create a clean Git commit for the task on the working branch (multiple validated tasks may share one feature branch).
4. **Sync Kanban & Chronicle Last:** Update the Kanban card (`addLinkedFiles` including the walkthrough, checklist, `task_link_git`), move the card to `review`, record `session_checkpoint` + `session_end(awaiting_review)`, and persist the Chronicle handoff receipt.

> **Anti-Short-Circuit Rule:** Never move a task to `review`, close its Kanban session, or start the next task while technical doc sync, the walkthrough, or the task commit are still pending.

### Phase 4 — Pull Request (Only After User Validation)

- Never commit directly to `main` or `develop`. Work on a dedicated branch from `develop`; open a PR to `develop` only after the user validates the completed task(s). `main` receives only validated merges from `develop`.
- **Gate Discipline:** Do not start a gated workstream in [ROADMAP.md](./ROADMAP.md) while its blocking `POD-*` or `TU-*` gate is unresolved.
- **Pre-PR Gate:** Run `npm test`, `npm run build`, and `npm run validate:plugin` (when `plugin/` changed) before opening the PR.

---

## 5. Scripts Reference (Technical Hygiene)

`.agents/hooks/auto-format.mjs` auto-formats on every `edit_file` / `write_file` (do not run Prettier manually unless edited outside those tools).

| Script                    | Role                                                                           |
| :------------------------ | :----------------------------------------------------------------------------- |
| `npm run typecheck`       | Strict TypeScript check (`server` + `ui`)                                      |
| `npm run lint`            | ESLint check                                                                   |
| `npm run test:fast`       | Fast Vitest loop during development (excludes slow FTS5 benchmarks)            |
| `npm test`                | Full Vitest suite — required pre-PR                                            |
| `npm run build`           | Production bundles (`plugin/dist/ui/index.html`, `kanban-mcp.mjs`, server)     |
| `npm run validate:plugin` | Strict Antigravity plugin validation (`agy plugin validate --strict ./plugin`) |
