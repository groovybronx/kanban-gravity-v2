# V2 Project Timeline

Chronological record of everything designed, verified, delivered, or descoped in Kanban Gravity V2.
For release-grouped notes (reverse-chronological), see [CHANGELOG.md](../../CHANGELOG.md).

## 1. Pre-Implementation & Design (`2026-12-12` → `2026-12-14`)

| Date | Event | PR / Commit | Record |
| :--- | :--- | :--- | :--- |
| `2026-12-12` | Read-only V1 audit (`groovybronx/kanban-gravity@1e386649`), reuse matrix, initial V2 specs, `POD-01..13`, `ADR-01..12`, `TU-2` Phase A (doc + runtime) | `9bbf3f6` → `4b1075e` | [v1-audit.md](../archive/legacy/v1-audit.md), [pre-v2-product-spec.md](../archive/pre-v2-product-spec.md), [TU-2 README](../../experiments/tu-2/README.md) |
| `2026-12-14` | `TU-2` Phases B/B5/C/D executed (`D5` deferred); **M4 V1 migration descoped** (Greenfield V2 DB); specs synced; `ROADMAP.md` added | `#1` (`81b2499`), `#2`, `#3` | [v1-data-migration-descoped.md](../archive/legacy/v1-data-migration-descoped.md), [TU-2 protocol](../../experiments/tu-2/protocol.md) |

## 2. V2.0.0 Baseline (`2026-12-14` → `2026-12-16`, tag `v2.0.0` at `714466c`)

| Date | Milestone | PR / Commit | Migrations / Tools | Record |
| :--- | :--- | :--- | :--- | :--- |
| `2026-12-14` | **M1** Core Storage, Migrations & Work Domain | `#4` (`63ac5d9`) | `0001` | [v2.0.0/m1-core-storage.md](./v2.0.0/m1-core-storage.md) |
| `2026-12-15` | **M2** Dynamic Project Memory & FTS5 Engine | `#5`–`#7` (`77201ce`) | `0002` | [v2.0.0/m2-memory-fts5.md](./v2.0.0/m2-memory-fts5.md) |
| `2026-12-15` | **M3** Session Continuity, Context Transparency & Auth (`TU-2 D5` open) | `#8`, `#14`–`#16` | `0003`–`0004` | [v2.0.0/m3-continuity-auth.md](./v2.0.0/m3-continuity-auth.md) |
| `2026-12-15` | **TU-1** host probe & **M5** MCP Server (`POD-09` & `POD-11` approved) | `#17`–`#21` (`690361a`) | `37` tools (`25+12`) | [v2.0.0/m5-mcp-server.md](./v2.0.0/m5-mcp-server.md), [TU-1 report](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) |
| `2026-12-15` | **TU-3** workspace picker probe & **M6** React 19 UI | `#22`–`#29` | `0005` | [v2.0.0/m6-react-ui.md](./v2.0.0/m6-react-ui.md), [TU-3 report](../../experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md) |
| `2026-12-16` | Glassmorphism UI polish, canonical root `PRD.md`, pre-V2 spec archived | `#30` (`3fb93b0`), `#31` (`a3cc12f`) | — | [pre-v2-product-spec.md](../archive/pre-v2-product-spec.md) |
| `2026-12-16` | Isolated `plugin/` packaging hardening | `#32` (`8cfe4b1`) | — | [v2.0.0/packaging-hardening.md](./v2.0.0/packaging-hardening.md) |
| `2026-12-16` | Agent cognitive guide & doc alignment (`v2.0.0` tag / `main` tip) | `#33` (`714466c`) | — | [v2.0.0/agent-cognitive-guide.md](./v2.0.0/agent-cognitive-guide.md) *(plan only)* |

## 3. V2.0.1 Hardening, Audits & Bridge (`2026-12-16` → `2026-12-20`, `develop`)

| Date | Workstream | PR / Commit | Migrations / Tools | Record |
| :--- | :--- | :--- | :--- | :--- |
| `2026-12-16` | **V2.0.1 Lot 1** Backend & MCP Core Hardening | `#34` (`aeac8d3`) | — | [v2.0.1/lot-1-backend-hardening.md](./v2.0.1/lot-1-backend-hardening.md) |
| `2026-12-16` | **V2.0.1 Lot 2** TOON/JSON dual format, `ContextSnapshot v2 <= 8 KB` | `#35` (`9469026`) | — | [v2.0.1/lot-2-token-mcp-v2.md](./v2.0.1/lot-2-token-mcp-v2.md) |
| `2026-12-17` | **V2.0.1 Lot 3** UI Work/Board/Ideas UX, DnD, Done reopen | `#36` (`0f385b9`) | — | [v2.0.1/lot-3-ui-ux.md](./v2.0.1/lot-3-ui-ux.md) *(walkthrough only)* |
| `2026-12-17` | **KBG-33** `EntityLink` parameters on task tools & MCP reliability | `#37` (`7f9b42b`), `#38` (`b82a5e0`) | — | [v2.0.1/kbg-33-entity-links.md](./v2.0.1/kbg-33-entity-links.md) |
| `2026-12-18` | **KBG-34** Multi-task run chaining & checkpoint task binding | `#39` (`5c9fc6a`), `#41` (`499c5d6`) | — | [v2.0.1/kbg-34-session-chaining.md](./v2.0.1/kbg-34-session-chaining.md) |
| `2026-12-18` | `markdownlint-cli2` integration | `#44` (`3477035`) | — | — |
| `2026-12-18` | **KBG-35** Autonomous Agent ↔ Plugin Bridge + PR `#45` Qodo remediation | `#45` (`31d7542`) | — | [v2.0.1/kbg-35-agent-bridge.md](./v2.0.1/kbg-35-agent-bridge.md) |
| `2026-12-18` | CI workflow split (`quick`/`full`/`docs`/`release`) & initial docs history | `#47` (`62ad255`), `#48` (`4c0469e`) | — | [v2.0.1/docs-ci-refactor.md](./v2.0.1/docs-ci-refactor.md) *(PR #47 plan only)* |
| `2026-12-18` | Full Graph-It-Live code & PRD audit snapshot | Snapshot (`4c0469e`) | — | [audits/2026-12-18_code-and-prd-audit.md](./audits/2026-12-18_code-and-prd-audit.md) |
| `2026-12-20` | Roadmap slimmed & MCP SSOT centralized | `#49` (`acc7af6`) | — | [v2.0.1/docs-ci-refactor.md](./v2.0.1/docs-ci-refactor.md) |
| `2026-12-20` | **Audit P0** Freshness invalidation, delete guards, 8 KB cap | `#51` (`88c4cd1`) | `0006` | [audits/2026-12-20_audit-p0-remediation.md](./audits/2026-12-20_audit-p0-remediation.md) |
| `2026-12-20` | **Audit P1** Auth consolidation, atomic hooks, `idempotencyKey`, UI resilience | `#52` (`692acaa`) | `0007` | [audits/2026-12-20_audit-p1-remediation.md](./audits/2026-12-20_audit-p1-remediation.md) |
| `2026-12-20` | **Audit P2** Cycles removed, dead code cleanup, `.strict()` schemas (`P2-3` deferred) | `#53` (`5d5ce74`) | — | [audits/2026-12-20_audit-p2-remediation.md](./audits/2026-12-20_audit-p2-remediation.md) |
| `2026-12-20` | **Project Deletion** (`ui_project_delete` + Danger Zone UI) | `#54` (`ecfc909`) | `0008`, **`38` tools (`25+13`)** | [features/2026-12-20_project-delete.md](./features/2026-12-20_project-delete.md) *(plan only)* |

## 4. Active / Unmerged Branches (`docs/plans/`)

| Date | Branch | Summary | Record |
| :--- | :--- | :--- | :--- |
| `2026-12-20` | `feat/plugin-cognitive-architecture` (`c8eb4b2`) | 3-layer packaged cognitive stack, removed duplicate MCP `instructions`, aligned `session_start` defaults | [plan](../plans/plugin-cognitive-architecture.plan.md), [walkthrough](../plans/plugin-cognitive-architecture.walkthrough.md) |
| `2026-12-20` | `chore/docs-reorg` | Full documentation reorganization, standard filenames, split history, English translations, link checker | This branch |
