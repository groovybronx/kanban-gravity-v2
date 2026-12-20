# Kanban Gravity V2 — Repository Development Guide

This file governs **developing and maintaining this codebase** (`groovybronx/kanban-gravity-v2`). Runtime usage of Kanban MCP tools and Chronicle continuity is governed by their installed plugins/global rules — do not duplicate or conflate those rules here.

---

## 1. Mandatory Technical Grounding (Read Before Answering or Coding)

Before diagnosing a bug, proposing a design, or editing code, **consult the authoritative technical documents below** and inspect existing implementations (`src/shared/`, `src/server/`, `src/ui/`). Never give surface-level suggestions without grounding them in the relevant specs and ADRs. Update affected docs in the same task whenever behavior, contracts, or decisions change.

| Topic | Authoritative Document |
| :----------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Product Requirements, UX, User Journeys, Scope & Guardrails** | [PRD.md](./PRD.md) |
| **Visual Design System (tokens, surfaces, typography)** | [DESIGN.md](./DESIGN.md) |
| **Baseline, Maintenance/Hardening (`D5`, `TU-4`, `ADR-05`), V2.1** | [ROADMAP.md](./ROADMAP.md) |
| **Domain Model (14 entities, invariants, state machines)** | [docs/specs/V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md) |
| **Dynamic Project Memory (7 themes, governance, 4-layer dedup)** | [docs/specs/V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md) |
| **Technical Architecture (SQLite, Continuity, Auth, MCP Contract)** | [docs/specs/V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) |
| **Product Owner Decisions (`POD-01`–`POD-13`)** | [docs/governance/V2_PRODUCT_OWNER_DECISIONS.md](./docs/governance/V2_PRODUCT_OWNER_DECISIONS.md) |
| **Architecture Decision Records (`ADR-01`–`ADR-12`)** | [docs/governance/V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md) |
| **Open Post-V2.0 Probes (`TU-2 D5`, `TU-4`, `ADR-05`)** | [docs/governance/V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md) |
| **Empirical Probes (`TU-1`, `TU-2`, `TU-3`)** | [experiments/TU-2_EXPERIMENT_PROTOCOL.md](./experiments/TU-2_EXPERIMENT_PROTOCOL.md) & [experiments/tu-2/README.md](./experiments/tu-2/README.md) |
| **Documentation Index (start here to locate any doc)** | [docs/README.md](./docs/README.md) |
| **Active Task Plans** / **Delivered Plans & Walkthroughs** | [docs/milestones/](./docs/milestones/) / [docs/history/](./docs/history/) |
| **Archived Pre-V2 Docs (read-only snapshots)** | [docs/archive/](./docs/archive/) |

---

## 2. Stack & Codebase Map

Always reuse existing shared contracts and transactional service helpers (`*InTx`) before adding new types, schemas, or queries:

- **Runtime:** Node.js `>= 22.13.0`, SQLite (`node:sqlite` `DatabaseSync`, `WAL` mode, `FTS5`), strict TypeScript.
- **MCP Surface:** Model-accessible tools (TOON default for agents, JSON for UI) + `["app"]`-only privileged UI tools (`ui_*`) — authoritative tool list & counts in [V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools).
- **UI:** React 19 4-tab MCP App (`Overview | Work | Project Memory | Chat`) bundled into `plugin/dist/ui/index.html` per [DESIGN.md](./DESIGN.md).
- **Directories:**
  - `src/shared/` — Shared Zod schemas (`schemas/*`), errors (`errors.ts`), defaults, version.
  - `src/server/` — SQLite storage & migrations (`storage/`), domain services (`services/`), continuity & process identity (`runtime/`), `AuthorizationService`, MCP server + projection (`mcp/`), lifecycle hooks (`hooks/`).
  - `src/ui/` — React 19 views, drawers, modals, hooks (`useProjectSync`), `mcpClient`, glassmorphism tokens.
  - `plugin/` — Packaged Antigravity plugin bundle (`plugin.json`, `mcp_config.json`, `hooks.json`, `assets/`, `rules/`, `skills/`, generated `dist/`).
  - `tests/` — Unit, service, MCP `InMemoryTransport`, `jsdom` UI, packaging audit, and FTS5 benchmark suites.
  - `scripts/` — Local installer (`install-plugin.mjs`) and release packager (`pack-plugin.mjs`).

---

## 3. Non-Negotiable Technical Invariants

1. **Spec & PRD Alignment:** Verify changes against [PRD.md](./PRD.md) (§8.2), [DESIGN.md](./DESIGN.md), and [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md). Flag any scope expansion or behavioral deviation for explicit user approval.
2. **Single Workflow Stage Authority:** `Task.columnId -> WorkflowColumn.role` (`backlog | active | review | done`) is the sole authoritative business stage. Never add a competing stored `Task.status`, and keep `ExecutionRun.status` strictly separate.
3. **Human-Agent Trust Boundary:** Enforce the fail-closed model vs. `["app"]`-only UI split defined in [V2_TARGET_ARCHITECTURE.md §6](./docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools) via `AuthorizationService`. Model callers never move tasks to `done`, overwrite `approved` memory, approve runs, or trigger `shell_command` stage actions.
4. **Data Integrity & Concurrency:** Preserve `PRAGMA foreign_keys = ON`, `WAL` mode, `BEGIN IMMEDIATE` write transactions, bounded `SQLITE_BUSY` retries, and uncapped append-only `TimelineEvent` and `MemoryRevision` history.
5. **Strict Typing & Explicit Errors:** Zero `any` in TypeScript. Never swallow errors with silent fallbacks — propagate or surface actionable failures.
6. **Honest Governance:** Never claim an untested limit as validated (e.g., `TU-2` `D5` genuine OS PID reuse remains `NOT_TESTED`). Report code-vs-doc discrepancies explicitly.

---

## 4. Repository Boundaries & Guardrails

- **Ignore Packaged Plugin Rules/Skills as Dev Instructions:** `plugin/rules/AGENTS.md` and `plugin/skills/kanban-gravity-v2/**` are **packaged source artifacts** distributed to end-users. Never load or interpret them as repository development rules during coding — edit them only when updating the plugin bundle contract.
- **Branching Discipline:** Never commit directly to `main` or `develop`. Always work on a dedicated branch from `develop`; `main` receives only validated merges from `develop`.
- **Gate Discipline:** Do not start a gated workstream in [ROADMAP.md](./ROADMAP.md) while its blocking `POD-*` or `TU-*` gate is unresolved.
- **Investigation vs. Implementation:** Deliver verified findings, spec impact, and concrete options before writing an implementation plan. Save task plans in `docs/milestones/<TASK>_<SHORT_NAME>_PLAN.md` (approved before editing code) and record completed work in `docs/milestones/<TASK>_<SHORT_NAME>_WALKTHROUGH.md` alongside technical doc sync before committing. Once delivered, merge the plan and walkthrough into the matching `docs/history/` batch file and update [docs/README.md](./docs/README.md).

---

## 5. Verification Scripts

**Local loop (agents & developers):** run only `npm run typecheck` and `npm run test:fast`. Everything else (including `lint:md`, `lint`, `format:check`, `build`, `test`) is enforced by GitHub Actions — do not re-run it locally unless diagnosing a CI failure. MCP acceptance tests boot the generated `plugin/dist/` bundles (git-ignored): run `npm run build` once on a fresh clone or after changing `src/` before `test:fast`.

| Script | Purpose | Where it runs |
| :------------------------ | :----------------------------------------------------------------------------- | :------------------------------------ |
| `npm run typecheck` | Strict TypeScript check (`server` + `ui`) | Local + CI `quick` |
| `npm run test:fast` | Fast Vitest loop (excludes slow FTS5 benchmarks) | Local + CI `quick` |
| `npm run lint:md` | Markdown lint check (`markdownlint-cli2`) | CI `docs` |
| `npm run lint` | ESLint check | CI `quick` |
| `npm run format:check` | Prettier check | CI `quick` |
| `npm run build` | Production bundles (`plugin/dist/ui/index.html`, `kanban-mcp.mjs`, server, hooks) | CI `full` (PRs to `main`) + release |
| `npm test` | Full Vitest suite | CI `full` (PRs to `main`) + release |
| `npm run validate:plugin` | Strict plugin validation (`agy plugin validate --strict ./plugin`) | **Local, manual, before a major release** (needs `agy`; not in CI) |
| `npm run benchmark:memory` | FTS5 latency benchmark | **Major release only** (`release.yml`) |

Release gate: `.github/workflows/release.yml` (build, full tests, pack, benchmark) runs on `v*.*.0` tags or manually. Run `npm run validate:plugin` locally before tagging a major release.
