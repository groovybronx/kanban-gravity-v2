# Documentation & CI Refactor — Plans & Walkthrough

> Consolidated plans and walkthrough for the CI simplification (Workstream A, PR `#47`), documentation reorganization (Workstream B), and follow-up SSOT cleanup (`docs/roadmap-mcp-ssot`).

## Contents

- `DOCS_CI_REFACTOR_PLAN.md`
- `DOCS_FOLLOWUP_PLAN.md`
- `DOCS_FOLLOWUP_WALKTHROUGH.md`

---

## DOCS_CI_REFACTOR — Plan

Status: **Delivered** (Workstream A merged in PR `#47`; Workstream B + Follow-up delivered on `docs/roadmap-mcp-ssot`).

### Goal

Reduce redundant checks in local/agent loops by moving them to GitHub Actions, and reorganize documentation (no information deleted) so that one fact lives in one place and agents need a single lookup.

### Decisions

| # | Decision | Choice |
| :-- | :-- | :-- |
| 1 | Completed plan + walkthrough pairs | Merge per batch into `docs/history/`; originals removed (recoverable from git history) |
| 2 | `experiments/` location | Keep at repo root (`experiments/`), indexed from `docs/README.md` |
| 3 | Order | Workstream A (CI) first, Workstream B (docs) in a separate PR |

### Workstream A — CI (PR 1)

1. `ci.yml` triggers: `pull_request` on `develop` and `main`, plus `workflow_dispatch`. No `push` trigger: the PR run already validated the same code (branch discipline forbids direct pushes).
2. Jobs:
   - `quick` (every PR): `lint`, `format:check`, `typecheck`, and `test:fast` (skipped on PRs to `main`, where `full` runs the superset).
   - `full` (PRs to `main`): `build`, `npm test`.
   - `docs` (when `**/*.md` changes): `lint:md`.
   - `release` (major release only: version tag `v*.*.0` + `workflow_dispatch`): `build`, `test`, `pack:plugin`, `benchmark:memory`. `validate:plugin` is not in CI (needs `agy`): it stays a local, manual step before a major release.
3. Add `concurrency` with `cancel-in-progress: true`.
4. `AGENTS.md`: local loop reduced to `typecheck` + `test:fast`; CI owns the rest. `validate:plugin` and the benchmark move from the Definition of Done to the release checklist.

### Workstream B — Docs (PR 2)

1. Create `docs/README.md` as the single index (where to find what, by question type).
2. Create `docs/history/` with merged batches: `V2.0_BASELINE.md`, `V2.0.1_HARDENING.md`, `KBG-33-35_AGENT_BRIDGE.md`, `PR45_QODO_REMEDIATION.md`.
3. Slim `ROADMAP.md` header to current state + short table; PR/commit/test-count details live in `docs/history/`.
4. Single source for MCP tool counts: `V2_TARGET_ARCHITECTURE.md`; other files link to it.
5. Fix all relative links; update `AGENTS.md` and `README.md` doc map; run `lint:md`.

---

## DOCS_FOLLOWUP — Plan

Status: **Delivered** (`2026-12-18`).

### Follow-Up Goal

Eliminate the remaining documentation duplication without losing any data:

1. Slim the `ROADMAP.md` header to current state + milestone table while preserving all PR, commit, and test-count history in `docs/history/`.
2. Make `docs/specs/V2_TARGET_ARCHITECTURE.md` the single source of truth for MCP tool counts (`37` total: `25` model + `12` `["app"]`-only).
3. Simplify Markdown formatting/linting so only one tool governs `.md` files and local agent loops stay quiet.

---

## DOCS_FOLLOWUP — Walkthrough

1. **Preserved `ROADMAP.md` Header History (`docs/history/V2.0_BASELINE.md`, `ROADMAP.md`):**
   - Added a `Delivery Summary` table at the top of `docs/history/V2.0_BASELINE.md` preserving every PR number (`#4`, `#5`–`#7`, `#14`–`#16`, `#20`, `#24`–`#28`), commit SHA (`63ac5d9`, `77201ce`, `690361a`), and historical test count (`23/23`, `29/29` / `162/162`, `30/30` / `167/167`).
   - Replaced the verbose `ROADMAP.md` status header with a concise banner linking to `docs/history/V2.0_BASELINE.md`, `docs/history/V2.0.1_HARDENING.md`, and `docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools`, and normalized historical walkthrough link labels.
2. **Single Source of Truth for MCP Tool Counts (`AGENTS.md`, `README.md`, `ROADMAP.md`, `PRD.md`):**
   - Removed duplicated hardcoded `37` / `25` / `12` counts across `AGENTS.md`, `README.md`, `ROADMAP.md`, and `PRD.md`, linking directly to `docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools`.
3. **Markdown Linting & Local Loop (`AGENTS.md`, `.prettierignore`):**
   - Confirmed `*.md` is already excluded in `.prettierignore` so `markdownlint-cli2` is the sole Markdown linter/formatter.
   - Removed `npm run lint:md` from the local agent loop in `AGENTS.md` §5 (enforced by CI `docs` job).
4. **History Consolidation (`docs/history/DOCS_CI_REFACTOR.md`, `docs/README.md`):**
   - Merged `DOCS_CI_REFACTOR_PLAN.md` and `DOCS_FOLLOWUP_PLAN.md` with this walkthrough into `docs/history/DOCS_CI_REFACTOR.md` and indexed it in `docs/README.md`.
