# DOCS_CI_REFACTOR — Plan

Status: **awaiting approval** (decisions below taken as recommended defaults).

## Goal

Reduce redundant checks in local/agent loops by moving them to GitHub Actions, and reorganize documentation (no information deleted) so that one fact lives in one place and agents need a single lookup.

## Decisions

| # | Decision | Choice |
| :-- | :-- | :-- |
| 1 | Completed plan + walkthrough pairs | Merge per batch into `docs/history/`; originals moved with `git mv` to `docs/archive/milestones/` |
| 2 | `experiments/` location | Move under `docs/experiments/` with one synthesis index per probe (`TU-1`, `TU-2`, `TU-3`) |
| 3 | Order | Workstream A (CI) first, Workstream B (docs) in a separate PR |

## Workstream A — CI (PR 1)

1. `ci.yml` triggers: `pull_request` on `develop` and `main`, plus `workflow_dispatch`. No `push` trigger: the PR run already validated the same code (branch discipline forbids direct pushes).
2. Jobs:
   - `quick` (every PR): `lint`, `format:check`, `typecheck`, and `test:fast` (skipped on PRs to `main`, where `full` runs the superset).
   - `full` (PRs to `main`): `build`, `npm test`.
   - `docs` (when `**/*.md` changes): `lint:md`.
   - `release` (major release only: version tag `v*.*.0` + `workflow_dispatch`): `build`, `test`, `pack:plugin`, `benchmark:memory`. `validate:plugin` is not in CI (needs `agy`): it stays a local, manual step before a major release.
3. Add `concurrency` with `cancel-in-progress: true`.
4. `AGENTS.md`: local loop reduced to `typecheck` + `test:fast`; CI owns the rest. `validate:plugin` and the benchmark move from the Definition of Done to the release checklist.

## Workstream B — Docs (PR 2)

> **Status:** Workstream A merged (PR #47). Deviations in B: originals are removed (recoverable from git history) instead of duplicated under `docs/archive/milestones/`; `experiments/` stays at the repo root (harnesses and ESLint/Vitest configs reference its paths), indexed from `docs/README.md`; KBG-33–35 are merged into history since delivered. Steps 5–6 (ROADMAP header slimming, single source for MCP tool counts) are deferred to a follow-up.

1. Create `docs/README.md` as the single index (where to find what, by question type).
2. Create `docs/history/` with merged batches: `V2.0_BASELINE.md` (M1–M3, M5, M6, packaging, cognitive guide), `V2.0.1_HARDENING.md` (Lots 1–3), `KBG-33-35_AGENT_BRIDGE.md`, `PR45_QODO_REMEDIATION.md`. Content preserved under headings.
3. Move originals to `docs/archive/milestones/` via `git mv`.
4. Move `experiments/` to `docs/experiments/`; add per-probe synthesis.
5. Slim `ROADMAP.md` header to current state + short table; PR/commit/test-count details live in `docs/history/`.
6. Single source for MCP tool counts: `V2_TARGET_ARCHITECTURE.md`; other files link to it.
7. Fix all relative links; update `AGENTS.md` and `README.md` doc map; run `lint:md`.

## Verification

- A: workflow YAML validated by a PR run; `quick` and `full` green; `release` validated via `workflow_dispatch`.
- B: `npm run lint:md`; link check (rg for broken relative paths); diff audit confirming no content lost (line-count / heading inventory before vs after).

## Risks

- `validate:plugin` is local/manual only (needs `agy`); release checklist in `AGENTS.md` documents it.
- Moving files breaks inbound links (mitigated by link audit).
- Active milestones (KBG-33–35) stay in `docs/milestones/` until closed.
