# Repository Separation and Source of Truth

Kanban Gravity is maintained across two distinct GitHub repositories. Their roles must never be confused.

## 1. V1 — Legacy Reference Repository

Repository: <https://github.com/groovybronx/kanban-gravity>

This repository contains the existing, functional Kanban Gravity V1 plugin.

It is the reference source for:

- Understanding existing functionality and user workflows.
- Auditing the current implementation and technical architecture.
- Identifying reusable components, services, utilities and integrations.
- Understanding existing data structures and migration requirements.
- Evaluating what should be preserved, redesigned or discarded.

**V1 is a reference repository. Do not implement V2 features or make changes to V1 unless explicitly instructed.**

Existing V1 implementation decisions are not automatically binding for V2.

## 2. V2 — New Development Repository

Repository: <https://github.com/groovybronx/kanban-gravity-v2>

This is the dedicated repository for Kanban Gravity V2.

It currently contains the V2 product, domain, memory, architecture and migration specifications. It will become the repository containing the complete V2 implementation.

All V2 development work must take place in this repository.

The V2 documentation is the source of truth for target product behavior, domain modeling, architecture and implementation decisions.

## 3. Mandatory Working Rules

When working on Kanban Gravity V2:

1. Treat V1 exclusively as a legacy reference and source of implementation knowledge.
2. Treat V2 as the sole target for new development.
3. Never modify V1 unless explicitly requested.
4. Never assume that V1 behavior or architecture must be reproduced in V2.
5. Reuse V1 code only when justified by the V2 specifications and reuse strategy.
6. Do not confuse an existing V1 capability with an implemented or validated V2 capability.
7. When documentation, implementation status or technical assumptions conflict, explicitly report the discrepancy rather than silently choosing one.

**Fundamental distinction: V1 explains where the project comes from. V2 defines where the project is going and where all new development must happen.**

---

## 4. Documentation Map & Source-of-Truth Navigation

Use this index to locate the authoritative document for any question before planning or implementing work:

| If you need...                                                                                            | Authoritative Document                                                                                                                            |
| :-------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Execution order, milestones (`M1`→`M6`) & active gates**                                                | [ROADMAP.md](./ROADMAP.md)                                                                                                                        |
| **Pre-implementation GO / NO-GO status & blockers**                                                       | [docs/governance/V2_PRE_IMPLEMENTATION_READINESS.md](./docs/governance/V2_PRE_IMPLEMENTATION_READINESS.md)                                        |
| **Product Specification (PRD — vision, Board, Ideas, Timeline, 4-tab UX)**                                | [docs/specs/V2_PRODUCT_SPEC.md](./docs/specs/V2_PRODUCT_SPEC.md)                                                                                  |
| **Dynamic Project Memory (7 themes, governance, dedup, FTS5)**                                            | [docs/specs/V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md)                                                                                    |
| **Domain Model (14 entities, invariants, state machines)**                                                | [docs/specs/V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md)                                                                                  |
| **Technical Architecture (SQLite, Continuity, Auth, 37-tool MCP, Acceptance #1–#13 active; #14 retired)** | [docs/specs/V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md)                                                                    |
| **Product Owner Decisions (`POD-01`–`POD-13`)**                                                           | [docs/governance/V2_PRODUCT_OWNER_DECISIONS.md](./docs/governance/V2_PRODUCT_OWNER_DECISIONS.md)                                                  |
| **Architecture Decision Records (`ADR-01`–`ADR-12`)**                                                     | [docs/governance/V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md)                                                    |
| **Open Questions (`OQ-1`–`OQ-5`), Technical Probes (`TU-1`–`TU-4`) & Alternatives (`Alt-1`–`Alt-4`)**     | [docs/governance/V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md)                                                                    |
| **Cross-Document Consolidation Review**                                                                   | [docs/governance/V2_FINAL_SPECIFICATION_REVIEW.md](./docs/governance/V2_FINAL_SPECIFICATION_REVIEW.md)                                            |
| **V1 Legacy Audit (read-only reference)**                                                                 | [docs/legacy/V2_LEGACY_AUDIT.md](./docs/legacy/V2_LEGACY_AUDIT.md)                                                                                |
| **Reuse vs. Rebuild Strategy & Build Order**                                                              | [docs/legacy/V2_REUSE_STRATEGY.md](./docs/legacy/V2_REUSE_STRATEGY.md)                                                                            |
| **V1 → V2 Data Migration Strategy** _(Archived / Descoped — Greenfield V2 DB, `2026-12-14`)_              | [docs/legacy/V2_DATA_MIGRATION_STRATEGY.md](./docs/legacy/V2_DATA_MIGRATION_STRATEGY.md)                                                          |
| **Empirical `TU-2` Protocol, Harnesses & Archived Evidence**                                              | [experiments/TU-2_EXPERIMENT_PROTOCOL.md](./experiments/TU-2_EXPERIMENT_PROTOCOL.md) & [experiments/tu-2/README.md](./experiments/tu-2/README.md) |
| **Milestone Implementation Plans & Walkthroughs (`M1`→`M6`)**                                             | [docs/milestones/](./docs/milestones/) (`M<N>_IMPLEMENTATION_PLAN.md`, `M<N>_WALKTHROUGH.md`)                                                     |

---

## 5. Development Workflow Rules

1. **Follow the Milestone Order:** Implement strictly in the `M1` → `M6` dependency order defined in [ROADMAP.md](./ROADMAP.md). Distinguish milestone-wide gates (listed under a milestone's "Pre-entry Gates" in [ROADMAP.md](./ROADMAP.md)) from workstream gates (required only for the specific feature that depends on them, e.g. privileged authorization). Do not start a milestone whose milestone-wide gates are unresolved; do not start a workstream whose workstream gates are unresolved, while independent work in the same milestone may proceed.
2. **Branch & PR Discipline:** Never commit directly to `main`. Create a dedicated branch per milestone or cohesive change and open a Pull Request to `main`.
3. **Keep Governance Honest:** Never claim an untested limit as validated (for example, `TU-2` `D5` OS PID reuse remains `NOT_TESTED` until explicitly designed and verified in M3).
4. **Keep Documentation Synchronized:** When a milestone completes, a `POD-*` is approved, or a `TU-*` probe finishes, update [ROADMAP.md](./ROADMAP.md) and the affected `docs/governance/` records in the same PR.
5. **Persist Milestone Plans & Walkthroughs:** Store every approved implementation plan and completed walkthrough in the repository under `docs/milestones/` (`docs/milestones/M<N>_IMPLEMENTATION_PLAN.md` and `docs/milestones/M<N>_WALKTHROUGH.md`) using project-relative links, and include them in the milestone PR.
6. **Hook-Aware CI Discipline:** `.agents/hooks/auto-format.mjs` already runs Prettier on every `edit_file`/`write_file`—do not run `npm run format` repeatedly in the CI loop (rely on `npm run format:check` at the final gate). Iterate on single targeted test files first (`npx vitest run <file>`), run `npm run typecheck` and `npm run lint` before the full suite so static errors are fixed in one pass, and aim for a single green full-CI run (`npm run format:check && npm run lint && npm run typecheck && npm run build && npm test`) before committing.
