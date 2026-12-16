# Kanban Gravity V2 — Agent Instructions

**Kanban Gravity V2** (`groovybronx/kanban-gravity-v2`) is a local-first Antigravity MCP App plugin for structured task management, dynamic 7-theme project memory, resumable agent session continuity, and human-supervised workflows.

> **Baseline:** V2.0 is shipped (`M1`–`M3`, `M5`, `M6`; `M4` descoped). This is a greenfield V2 codebase — do **not** introduce V1 legacy shims, compatibility layers, or `--legacy-aliases` (`POD-11`).

---

## 1. Architecture & Codebase Snapshot

- **Runtime:** Node.js `>= 22.13.0`, SQLite (`node:sqlite` `DatabaseSync`, `WAL` mode, `FTS5`), TypeScript strict mode.
- **MCP Surface (`37` tools):** `25` model-accessible tools (`project_*`, `task_*`, `idea_*`, `memory_*`, `timeline_*`, `session_*`, `conversation_*`, `instruction_acknowledge`) + `12` `["app"]`-only privileged UI tools (`ui_*`).
- **UI:** React 19 4-tab MCP App (`Overview | Work | Project Memory | Chat`) built as a self-contained single-file bundle (`plugin/dist/ui/index.html`) following [DESIGN.md](./DESIGN.md).
- **Key Paths:**
  - `src/server/` — SQLite storage & migrations, domain services, runtime/continuity, `AuthorizationService`, and MCP server + Node pre-check launcher (`plugin/dist/kanban-mcp.mjs` + `plugin/dist/kanban-server.mjs`).
  - `src/ui/` — React 19 UI components, hooks, and glassmorphism theme tokens.
  - `tests/` — Unit, integration, MCP `InMemoryTransport` acceptance, `jsdom` UI, plugin packaging audit, and FTS5 benchmark suites.
  - `plugin/` — Isolated Antigravity plugin bundle (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `rules/AGENTS.md`, `skills/kanban-gravity-v2/`, generated `dist/`).
  - `scripts/` — Local installer (`install-plugin.mjs`) and release archive packager (`pack-plugin.mjs`).

---

## 2. Source-of-Truth Documentation Map

Consult the authoritative document before planning or modifying code:

| Topic                                                                                 | Authoritative Document                                                                                                                            |
| :------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Product Requirements, UX, User Journeys, Release Scope & Guardrails**               | [PRD.md](./PRD.md)                                                                                                                                |
| **Visual Design System (tokens, glassmorphism surfaces, typography & components)**    | [DESIGN.md](./DESIGN.md)                                                                                                                          |
| **V2.0 Baseline, Maintenance/Hardening (`D5`, `TU-4`, `ADR-05`) & Cap V2.1+ Backlog** | [ROADMAP.md](./ROADMAP.md)                                                                                                                        |
| **Domain Model (14 entities, invariants, state machines)**                            | [docs/specs/V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md)                                                                                  |
| **Dynamic Project Memory (7 themes, governance, 4-layer dedup, FTS5)**                | [docs/specs/V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md)                                                                                    |
| **Technical Architecture (SQLite, Continuity, Auth, 37-tool MCP, Acceptance #1–#13)** | [docs/specs/V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md)                                                                    |
| **Product Owner Decisions (`POD-01`–`POD-13`)**                                       | [docs/governance/V2_PRODUCT_OWNER_DECISIONS.md](./docs/governance/V2_PRODUCT_OWNER_DECISIONS.md)                                                  |
| **Architecture Decision Records (`ADR-01`–`ADR-12`)**                                 | [docs/governance/V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md)                                                    |
| **Open Post-V2.0 Technical Probes (`TU-2 D5`, `TU-4`, `ADR-05`)**                     | [docs/governance/V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md)                                                                    |
| **Empirical Probes & Evidence (`TU-1`, `TU-2`, `TU-3`)**                              | [experiments/TU-2_EXPERIMENT_PROTOCOL.md](./experiments/TU-2_EXPERIMENT_PROTOCOL.md) & [experiments/tu-2/README.md](./experiments/tu-2/README.md) |
| **Milestone Plans & Walkthroughs (`M1`–`M6`, future V2.1+)**                          | [docs/milestones/](./docs/milestones/)                                                                                                            |
| **Archived Pre-V2 Docs (read-only historical snapshots)**                             | [docs/archive/](./docs/archive/)                                                                                                                  |

---

## 3. Non-Negotiable Product & Engineering Invariants

1. **PRD-First Alignment:** Before designing or implementing any feature, UX change, or MCP tool evolution, verify alignment against [PRD.md](./PRD.md) (§8.2 Product Guardrails), [DESIGN.md](./DESIGN.md), and [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md). Flag any scope expansion, non-goal conflict, or behavioral deviation for explicit user approval before coding, and update [PRD.md](./PRD.md) in the same PR when product behavior changes.
2. **Single Workflow Stage Authority:** `Task.columnId → WorkflowColumn.role` (`backlog | active | review | done`) is the sole authoritative business stage. Never add a competing stored `Task.status` field, and keep `ExecutionRun.status` strictly separate.
3. **Human-Agent Trust Boundary:** Strictly enforce the `25` model vs. `12` `["app"]`-only privileged UI split via `AuthorizationService` (fail-closed). Model callers must never move tasks to `done`, overwrite `approved` memory entries, approve runs, or trigger `shell_command` stage actions.
4. **Data Integrity & Concurrency:** Keep `PRAGMA foreign_keys = ON`, `WAL` mode, `BEGIN IMMEDIATE` write transactions, bounded `SQLITE_BUSY` retries, and uncapped append-only `TimelineEvent` (`milestone`/`normal`) and `MemoryRevision` history.
5. **Strict Typing & Explicit Errors:** Zero `any` in TypeScript. Never swallow errors with silent fallbacks — propagate or surface actionable failures.
6. **Honest Governance:** Never claim an untested limit as validated (e.g., `TU-2` `D5` genuine OS PID reuse remains `NOT_TESTED`). If code and documentation conflict, report the discrepancy explicitly rather than silently choosing one.

---

## 4. Development Workflow & Verification

### Workflow Rules

- **Branch & PR Discipline:** Never commit directly to `main` or `develop`. Create a dedicated branch from `develop` per milestone or cohesive change and open a Pull Request to `develop` (the default branch); `main` holds the stable release baseline and only receives validated merges from `develop`.
- **Gate Discipline:** Track V2.0 Maintenance/Hardening and Cap V2.1+ work in [ROADMAP.md](./ROADMAP.md); do not start a gated workstream while its blocking `POD-*` or `TU-*` gate is unresolved.
- **Doc Sync & Milestone Records:** Update [PRD.md](./PRD.md), [ROADMAP.md](./ROADMAP.md), and affected `docs/governance/` records in the same PR when behavior, decisions, or probes change. Store milestone plans and walkthroughs in `docs/milestones/` using project-relative links.

### Verification Commands (Scoped to Change Type)

`.agents/hooks/auto-format.mjs` formats files automatically on every `edit_file` / `write_file` — do **not** run Prettier manually unless files were modified outside those tools. Run only the checks relevant to what you modified:

- **Docs-only changes (`*.md`):** Validate relative links only when adding or moving docs (no build/test/format pass needed).
- **Code iteration (`src/`, `tests/`):** `npm run typecheck`, `npm run lint`, and `npm run test:fast` (excludes slow FTS5 benchmarks).
- **Before opening a PR after user validation run `npm test` and `npm run build` (`plugin/dist/ui/index.html` + `plugin/dist/kanban-mcp.mjs` + `plugin/dist/kanban-server.mjs`), plus `npm run validate:plugin` when touching `plugin/`.**

```bash
npm run typecheck        # Strict TypeScript check (server + UI)
npm run lint             # ESLint
npm run test:fast        # Fast Vitest loop during development (excludes benchmarks)
npm test                 # Full Vitest suite before code PRs (supersedes test:fast)
npm run build            # Production bundles (plugin/dist/ui/index.html + kanban-mcp.mjs + kanban-server.mjs)
npm run validate:plugin  # Strict Antigravity plugin validation (`agy plugin validate --strict ./plugin`)
```
