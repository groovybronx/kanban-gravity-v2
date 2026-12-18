# DOCS_FOLLOWUP — Plan

Status: **awaiting approval** (deferred from `DOCS_CI_REFACTOR_PLAN.md` Workstream B).

## Goal

Eliminate the remaining documentation duplication without losing any data:

1. Slim the `ROADMAP.md` header to current state + milestone table while preserving all PR, commit, and test-count history in `docs/history/`.
2. Make `docs/specs/V2_TARGET_ARCHITECTURE.md` the single source of truth for MCP tool counts (`37` total: `25` model + `12` `["app"]`-only).
3. Simplify Markdown formatting/linting so only one tool governs `.md` files and local agent loops stay quiet.

## Scope & Steps

1. **Audit & Preserve `ROADMAP.md` Header Details**
   - Extract PR numbers (`#4`, `#5`–`#7`, `#14`–`#16`, `#20`, `#24`–`#28`), commit SHAs (`63ac5d9`, `77201ce`), and historical test counts (`30/30` files, `167/167` tests, etc.) from `ROADMAP.md` line 4 and verify they exist in `docs/history/V2.0_BASELINE.md` (append a short delivery summary table if any are missing).
   - Replace `ROADMAP.md` line 4 with a concise current-status banner linking to `docs/history/V2.0_BASELINE.md` and `docs/history/V2.0.1_HARDENING.md`.
   - Optionally normalize link labels in `ROADMAP.md` (e.g. `[M3_WALKTHROUGH.md](./docs/history/V2.0_BASELINE.md)` → `[V2.0 Baseline — M3](./docs/history/V2.0_BASELINE.md)`).

2. **Single Source of Truth for MCP Tool Counts**
   - Keep `docs/specs/V2_TARGET_ARCHITECTURE.md` (§6) as the sole authoritative source for exact MCP tool counts and tool lists.
   - Update `AGENTS.md`, `README.md`, `ROADMAP.md`, and `PRD.md` to reference `docs/specs/V2_TARGET_ARCHITECTURE.md#6-v2-mcp-contract-37-implemented-tools` instead of repeating hardcoded `37` / `25` / `12` counts in multiple places.
   - Exception check: confirm with the user whether `AGENTS.md` §3 ("Human-Agent Trust Boundary") should keep the exact counts as an invariant or link to §6.

3. **Documentation Index & Archive Sync**
   - Update `docs/milestones/DOCS_CI_REFACTOR_PLAN.md` status once completed (and merge both plans/walkthroughs into `docs/history/` upon delivery).

4. **Simplify Markdown Formatting & Lint**
   - Remove `npm run lint:md` from the local agent loop in `AGENTS.md` §5 (already enforced by the CI `docs` job).
   - Eliminate Prettier vs. `markdownlint-cli2` overlap on `.md` files (either exclude `*.md` in `.prettierignore` or relax strict style rules in `.markdownlint-cli2.jsonc` so Prettier owns formatting and `markdownlint` only catches structural issues).

## Verification

- `npm run lint:md`
- `npm run format:check`
- Content-loss check confirming every PR number, commit SHA, and historical metric removed from `ROADMAP.md` is present in `docs/history/V2.0_BASELINE.md`.

## Risks

- Removing hardcoded counts from `PRD.md` or `AGENTS.md` could reduce standalone readability if an agent only reads one file; mitigated by explicit section links to `V2_TARGET_ARCHITECTURE.md`.
