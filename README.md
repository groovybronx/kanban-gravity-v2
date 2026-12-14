# Kanban Gravity V2

**Kanban Gravity V2** is the next-generation Antigravity plugin for structured task management, dynamic project memory, session continuity, and human-supervised agent workflows.

> **Current Stage:** Specification complete, `TU-2` M1 SQLite gate verified (`81b2499`), ready for explicit Product Owner authorization to start **Milestone 1 (`Core Storage, Migrations & Work Domain`)**.
>
> **Repository Separation:** This repository (`groovybronx/kanban-gravity-v2`) is the sole target for V2 development. The legacy V1 plugin lives in `groovybronx/kanban-gravity` (read-only reference). See [AGENTS.md](./AGENTS.md).

---

## Start Here

- **Development Order & Progress:** [ROADMAP.md](./ROADMAP.md) — Implementation milestones (`M1`–`M3`, `M5`–`M6`; `M4` descoped for Greenfield V2 DB), dependencies, acceptance criteria, and active gates.
- **Agent & Contributor Contract:** [AGENTS.md](./AGENTS.md) — V1/V2 separation rules, documentation navigation map, and working rules.
- **Product Specification (PRD):** [docs/specs/V2_PRODUCT_SPEC.md](./docs/specs/V2_PRODUCT_SPEC.md) — Product vision, Board & Tasks, Ideas, Timeline, and 4-tab UX.
- **Readiness Gate & Status Dashboard:** [docs/governance/V2_PRE_IMPLEMENTATION_READINESS.md](./docs/governance/V2_PRE_IMPLEMENTATION_READINESS.md) — Authoritative pre-implementation GO / NO-GO status.

---

## Repository Structure

```text
.
├── README.md                  # Human entry point (this file)
├── ROADMAP.md                 # Implementation roadmap (Milestones M1 -> M6)
├── AGENTS.md                  # Working rules & documentation map for AI agents
├── docs/
│   ├── specs/                 # Core V2 specifications (PRD, Memory, Domain, Architecture)
│   ├── governance/            # PO decisions (POD-*), ADRs, Open Questions, Readiness gate
│   └── legacy/                # V1 audit, reuse vs. rebuild strategy, archived V1 -> V2 migration spec
└── experiments/               # Isolated empirical probes & archived evidence (TU-2)
```

---

## Documentation Index

### Core Specifications (`docs/specs/`)

| Document                                                            | Role                                                                                                                                                                         |
| :------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [V2_PRODUCT_SPEC.md](./docs/specs/V2_PRODUCT_SPEC.md)               | **PRD** — Product vision, Project, Board & Tasks, Ideas, Timeline, 4-tab UX, retention tiers                                                                                 |
| [V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md)                 | Dynamic Project Memory — 7 built-in themes, `(status, reliability)` governance, 4-layer dedup, FTS5 retrieval                                                                |
| [V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md)               | Definitive Domain Model — 14 entities, state separation matrix, `EntityLink`, lifecycle state machines                                                                       |
| [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md) | Target Technical Architecture — Modular monolith, SQLite WAL concurrency, Session Continuity, `ContextSnapshot`, Authorization, 37-tool MCP contract, 13 active acceptance criteria (`#14` retired) |

### Governance & Decisions (`docs/governance/`)

| Document                                                                                   | Role                                                                                                                |
| :----------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| [V2_PRE_IMPLEMENTATION_READINESS.md](./docs/governance/V2_PRE_IMPLEMENTATION_READINESS.md) | Authoritative readiness gate, milestone dependency matrix, blockers, and GO / NO-GO verdict                         |
| [V2_PRODUCT_OWNER_DECISIONS.md](./docs/governance/V2_PRODUCT_OWNER_DECISIONS.md)           | Product Owner decision register (`POD-01`–`POD-13`)                                                                 |
| [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md)             | Architecture Decision Records (`ADR-01`–`ADR-12`)                                                                   |
| [V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md)                             | Open questions (`OQ-1`–`OQ-5`), technical investigations (`TU-1`–`TU-4`), and design alternatives (`Alt-1`–`Alt-4`) |
| [V2_FINAL_SPECIFICATION_REVIEW.md](./docs/governance/V2_FINAL_SPECIFICATION_REVIEW.md)     | Cross-document consolidation and specification review summary                                                       |

### Legacy Reference & Migration (`docs/legacy/`)

| Document                                                                     | Role                                                                                               |
| :--------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| [V2_LEGACY_AUDIT.md](./docs/legacy/V2_LEGACY_AUDIT.md)                       | Read-only audit of the V1 codebase (`groovybronx/kanban-gravity`)                                  |
| [V2_REUSE_STRATEGY.md](./docs/legacy/V2_REUSE_STRATEGY.md)                   | Subsystem Reuse / Adapt / Rebuild / Deprecate / Investigate matrix & build dependency order        |
| [V2_DATA_MIGRATION_STRATEGY.md](./docs/legacy/V2_DATA_MIGRATION_STRATEGY.md) | _(Archived / Descoped `2026-12-14` — Greenfield V2 DB)_ Historical V1 → V2 SQLite migration design |

### Empirical Evidence (`experiments/`)

| Document                                                                 | Role                                                                                     |
| :----------------------------------------------------------------------- | :--------------------------------------------------------------------------------------- |
| [TU-2_EXPERIMENT_PROTOCOL.md](./experiments/TU-2_EXPERIMENT_PROTOCOL.md) | Isolated multi-process SQLite contention, `SIGKILL` recovery, and lease/fencing protocol |
| [experiments/tu-2/README.md](./experiments/tu-2/README.md)               | Disposable TU-2 harness usage, safety boundaries, and archived `reports/*.json`          |
