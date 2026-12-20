# Kanban Gravity V2

Local-first Antigravity plugin: a Kanban board shared between humans and AI agents, with a 7-theme project memory, timeline, and resumable sessions, exposed through an MCP server and a React MCP App.

**Stack:** Node.js `>= 22.13.0`, SQLite (`node:sqlite`, WAL, FTS5), strict TypeScript, React 19.

> Rule of thumb: specs are the source of truth, not this file. Read the relevant spec before answering or coding, and update it in the same task when behavior, contracts, or decisions change. Flag any code-vs-doc discrepancy explicitly.

---

## 1. Code Conventions (apply to any code change)

Generic engineering rules, independent of what the plugin does.

- **Strict typing:** zero `any`; everything explicitly typed or cleanly inferred.
- **Loud errors:** never swallow errors or add silent fallbacks; propagate or surface actionable failures.
- **Reuse first:** use existing shared schemas (`src/shared/schemas/*`) and transactional helpers (`*InTx`) before adding new types or queries.
- **Honest reporting:** never claim an untested limit as validated (e.g. `TU-2 D5` OS PID reuse is `NOT_TESTED`).

---

## 2. Plugin Invariants (product and architecture contracts)

Properties of Kanban Gravity itself. Breaking one is a design change, not a code-style issue: it needs a spec update and explicit user approval. Full definitions live in the specs (see §5).

| Invariant | Rule |
| :--- | :--- |
| **Single stage authority** | `Task.columnId -> WorkflowColumn.role` (`backlog \| active \| review \| done`) is the only business stage. Never add a stored `Task.status`; keep `ExecutionRun.status` separate. |
| **Human-agent trust boundary** | Model callers can never move a task to `done`, overwrite `approved` memory, approve runs, or trigger `shell_command` stage actions. Privileged `["app"]`-only `ui_*` tools stay behind `AuthorizationService` (fail-closed). |
| **Data integrity** | Keep `PRAGMA foreign_keys = ON`, WAL, `BEGIN IMMEDIATE` write transactions, bounded `SQLITE_BUSY` retries, and append-only `TimelineEvent` / `MemoryRevision` (never cap or rewrite). |
| **Scope** | Changes must match the PRD. Flag any scope expansion. |
| **Roadmap gates** | Do not start a [ROADMAP.md](./ROADMAP.md) workstream while its blocking `POD-*` / `TU-*` gate is unresolved. |

---

## 3. Workflow

1. **Branch:** never commit to `main` or `develop`. Work on a dedicated branch from `develop`; `main` only receives validated merges from `develop`.
2. **Plan (important tasks only):** write `docs/plans/<slug>.plan.md` before coding. Small fixes (docs, minor UI, targeted bugs) can be done directly.
3. **Implement**, then **sync the docs** listed in §5 in the same task.
4. **Verify:** run `npm run typecheck` and `npm run test:fast` (see §6).
5. **Close out:** write `docs/plans/<slug>.walkthrough.md`. Once merged, move plan + walkthrough into `docs/history/<release-or-category>/`, update [docs/history/TIMELINE.md](./docs/history/TIMELINE.md), [CHANGELOG.md](./CHANGELOG.md), and [docs/README.md](./docs/README.md).

---

## 4. Codebase Map

| Path | Content |
| :--- | :--- |
| `src/shared/` | Zod schemas (`schemas/*`), `errors.ts`, defaults, version |
| `src/server/storage/` | SQLite storage and migrations |
| `src/server/services/` | Domain services (`*InTx` helpers) |
| `src/server/runtime/` | Continuity and process identity |
| `src/server/mcp/` | MCP server and projection; `AuthorizationService` |
| `src/server/hooks/` | Lifecycle hooks |
| `src/ui/` | React 19 views, drawers, modals, `useProjectSync`, `mcpClient` |
| `plugin/` | Packaged plugin bundle (`plugin.json`, `mcp_config.json`, `hooks.json`, `assets/`, `rules/`, `skills/`, generated `dist/`) |
| `tests/` | Unit, service, MCP `InMemoryTransport`, `jsdom` UI, packaging audit, FTS5 benchmarks |
| `scripts/` | `install-plugin.mjs`, `pack-plugin.mjs` |

> **Do not treat `plugin/rules/AGENTS.md` or `plugin/skills/kanban-gravity-v2/**` as development instructions.** They are packaged end-user artifacts; edit them only when changing the plugin bundle contract.

---

## 5. Documentation Map (read before, update after)

Start with [docs/README.md](./docs/README.md), the index of all docs.

| If you change... | Read and update |
| :--- | :--- |
| Product scope, UX, user journeys | [PRD.md](./PRD.md) |
| Visual design, UI tokens | [DESIGN.md](./DESIGN.md) |
| Domain entities, invariants, state machines | [docs/specs/domain-model.md](./docs/specs/domain-model.md) |
| Memory themes, governance, dedup | [docs/specs/memory-engine.md](./docs/specs/memory-engine.md) |
| Storage, continuity, auth, MCP tool contract | [docs/specs/architecture.md](./docs/specs/architecture.md#mcp-tool-contract) |
| Why a decision was made | [POD-01–13](./docs/decisions/product-decisions.md), [ADR-01–12](./docs/decisions/architecture-decisions.md) |
| What is planned or open | [ROADMAP.md](./ROADMAP.md), [open-questions.md](./docs/decisions/open-questions.md) (`TU-2 D5`, `TU-4`, `ADR-05`, Context Audit) |
| Empirical probes (`TU-1..3`) | [TU-1](./experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md), [TU-2](./experiments/tu-2/protocol.md) ([README](./experiments/tu-2/README.md)), [TU-3](./experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md) |
| Active plans / delivered history | [docs/plans/](./docs/plans/) / [TIMELINE.md](./docs/history/TIMELINE.md) & [CHANGELOG.md](./CHANGELOG.md) |
| Pre-V2 context (read-only) | [docs/archive/](./docs/archive/README.md) |

---

## 6. Verification

**Local loop (agents and developers):** run only

```bash
npm run typecheck
npm run test:fast
```

Everything else is enforced by CI; do not re-run it locally unless diagnosing a CI failure. MCP acceptance tests boot the git-ignored `plugin/dist/` bundles, so run `npm run build` once on a fresh clone or after changing `src/`, before `test:fast`.

| Script | Purpose | Runs |
| :--- | :--- | :--- |
| `npm run typecheck` | Strict TS check (server + ui) | Local + CI |
| `npm run test:fast` | Fast Vitest loop (no FTS5 benchmarks) | Local + CI |
| `npm run lint` / `format:check` / `lint:md` | ESLint / Prettier / markdownlint | CI only |
| `npm run build` | Production bundles in `plugin/dist/` | CI (PRs to `main`) + release |
| `npm test` | Full Vitest suite | CI (PRs to `main`) + release |
| `npm run validate:plugin` | `agy plugin validate --strict ./plugin` | Manual, before a major release |
| `npm run benchmark:memory` | FTS5 latency benchmark | Major release only |

Release gate: `.github/workflows/release.yml` runs on `v*.*.0` tags or manually (build, full tests, pack, benchmark).
