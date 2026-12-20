# Documentation Index

Single entry point: find the right document by question type.

| Question | Go to |
| :-- | :-- |
| What are we building, for whom, what is in scope? | [PRD.md](../PRD.md) |
| Visual design tokens, surfaces, typography? | [DESIGN.md](../DESIGN.md) |
| What is the current status, what is gated or next? | [ROADMAP.md](../ROADMAP.md) |
| Entities, invariants, state machines? | [specs/V2_DOMAIN_MODEL.md](./specs/V2_DOMAIN_MODEL.md) |
| Memory themes, governance, dedup? | [specs/V2_MEMORY_SPEC.md](./specs/V2_MEMORY_SPEC.md) |
| Runtime architecture, MCP tool surface and counts (single source of truth)? | [specs/V2_TARGET_ARCHITECTURE.md](./specs/V2_TARGET_ARCHITECTURE.md) |
| Why was a product decision made (`POD-*`)? | [governance/V2_PRODUCT_OWNER_DECISIONS.md](./governance/V2_PRODUCT_OWNER_DECISIONS.md) |
| Why was a technical decision made (`ADR-*`)? | [governance/V2_ARCHITECTURE_DECISIONS.md](./governance/V2_ARCHITECTURE_DECISIONS.md) |
| What is still open (`TU-2 D5`, `TU-4`, `ADR-05`)? | [governance/V2_OPEN_QUESTIONS.md](./governance/V2_OPEN_QUESTIONS.md) |
| How was a delivered milestone built (plans + walkthroughs)? | [history/](./history/) |
| What is the active, not-yet-delivered task plan? | [milestones/](./milestones/) |
| Empirical probes (`TU-1`, `TU-2`, `TU-3`) and harnesses? | [../experiments/](../experiments/) |
| Superseded pre-V2 specs and reviews (read-only)? | [archive/](./archive/) |

## History (`docs/history/`)

Completed plans and walkthroughs, merged per delivery batch (original files remain available in git history).

| File | Content |
| :-- | :-- |
| [V2.0_BASELINE.md](./history/V2.0_BASELINE.md) | M1, M2, M3, M5, M6, plugin packaging, agent cognitive guide |
| [V2.0.1_HARDENING.md](./history/V2.0.1_HARDENING.md) | Lot 1 (backend MCP), Lot 2 (tokens, MCP v2), Lot 3 (UI work) |
| [KBG-33-35_AGENT_BRIDGE.md](./history/KBG-33-35_AGENT_BRIDGE.md) | Entity links, session-task binding, autonomous agent bridge |
| [PR45_QODO_REMEDIATION.md](./history/PR45_QODO_REMEDIATION.md) | PR 45 review remediation |
| [DOCS_CI_REFACTOR.md](./history/DOCS_CI_REFACTOR.md) | CI simplification, documentation reorganization & SSOT follow-up |
| [2026-12-18_AUDIT_REPORT.md](./history/2026-12-18_AUDIT_REPORT.md) | Two-phase code & PRD audit snapshot (`P0` / `P1` / `P2` remediation lots) |
| [AUDIT_P0_P1_REMEDIATION.md](./history/AUDIT_P0_P1_REMEDIATION.md) | Delivered P0 (PR #51) and P1 (PR #52) audit remediation plans & walkthroughs |

## Experiments (`experiments/`)

| Probe | Report |
| :-- | :-- |
| `TU-1` host trust boundary | [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) |
| `TU-2` process identity | [protocol](../experiments/TU-2_EXPERIMENT_PROTOCOL.md), [README](../experiments/tu-2/README.md), [D5 report](../experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md) |
| `TU-3` workspace picker | [TU-3_WORKSPACE_PICKER_REPORT.md](../experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md) |
