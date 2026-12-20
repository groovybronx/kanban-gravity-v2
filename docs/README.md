# Documentation Index

Single entry point: find the right document by question type.

| Question | Go to |
| :--- | :--- |
| What are we building, for whom, what is in scope? | [PRD.md](../PRD.md) |
| Visual design tokens, surfaces, typography? | [DESIGN.md](../DESIGN.md) |
| What is planned, gated, or still open? | [ROADMAP.md](../ROADMAP.md) |
| What changed in each release / PR (reverse-chronological)? | [CHANGELOG.md](../CHANGELOG.md) |
| Full chronological project timeline (`2026-12-12` → today)? | [history/TIMELINE.md](./history/TIMELINE.md) |
| Entities, invariants, state machines? | [specs/domain-model.md](./specs/domain-model.md) |
| Memory themes, governance, dedup, FTS5? | [specs/memory-engine.md](./specs/memory-engine.md) |
| Runtime architecture, MCP tool contract (single source of truth)? | [specs/architecture.md](./specs/architecture.md#mcp-tool-contract) |
| Why was a product decision made (`POD-*`)? | [decisions/product-decisions.md](./decisions/product-decisions.md) |
| Why was a technical decision made (`ADR-*`)? | [decisions/architecture-decisions.md](./decisions/architecture-decisions.md) |
| What is still open (`TU-2 D5`, `TU-4`, `ADR-05`, Context Audit)? | [decisions/open-questions.md](./decisions/open-questions.md) |
| What is the active, unmerged task plan? | [plans/](./plans/) |
| How were delivered milestones and audits built? | [history/](./history/TIMELINE.md) |
| Empirical probes (`TU-1`, `TU-2`, `TU-3`) and harnesses? | [../experiments/](../experiments/) |
| Superseded pre-V2 specs and V1 audits (read-only)? | [archive/](./archive/README.md) |

## History Structure (`docs/history/`)

| Folder / File | Content |
| :--- | :--- |
| [TIMELINE.md](./history/TIMELINE.md) | Chronological table of every milestone, PR, migration, and audit |
| `v2.0.0/` | M1–M3, M5, M6, plugin packaging hardening, agent cognitive guide |
| `v2.0.1/` | Hardening Lots 1–3, KBG-33–35 (with PR #45 Qodo remediation), docs/CI refactor |
| `audits/` | `2026-12-18` audit snapshot and `P0` / `P1` / `P2` remediation records |
| `features/` | Standalone post-V2.0.1 features (`2026-12-20_project-delete.md`) |

## Experiments (`experiments/`)

| Probe | Report |
| :--- | :--- |
| `TU-1` host trust boundary | [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) |
| `TU-2` process identity | [protocol](../experiments/tu-2/protocol.md), [README](../experiments/tu-2/README.md), [D5 report](../experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md) |
| `TU-3` workspace picker | [TU-3_WORKSPACE_PICKER_REPORT.md](../experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md) |
