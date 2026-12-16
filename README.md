# Kanban Gravity V2

**Kanban Gravity V2** is a local-first Antigravity MCP App plugin for structured task management, dynamic 7-theme project memory, resumable agent session continuity, and human-supervised workflows.

> **Current Stage (`2026-12-16`):** **V2.0 Implementation Complete (`M1`–`M3`, `M5`, `M6`; `M4` Descoped)** — Self-contained 37-tool MCP server (`25` model + `12` `["app"]`-only UI tools), React 19 4-tab UI (`Overview | Work | Project Memory | Chat`), local-first SQLite + FTS5 engine, and full CI test suite (`29/29` test files, `162/162` tests passing).
>
> **Repository Separation:** This repository (`groovybronx/kanban-gravity-v2`) is the sole target for V2 development. The legacy V1 plugin lives in `groovybronx/kanban-gravity` (read-only reference). See [AGENTS.md](./AGENTS.md).

---

## Start Here

- **Product Requirements Document (PRD):** [PRD.md](./PRD.md) — Authoritative product source of truth (vision, Board & Tasks, Ideas, Memory, Timeline, 4-tab UX, user journeys, release scope & guardrails).
- **Agent & Contributor Contract:** [AGENTS.md](./AGENTS.md) — V1/V2 separation, **PRD-First Alignment** rule, documentation map, and PR workflow rules.
- **Visual Design System:** [DESIGN.md](./DESIGN.md) — Atmospheric color tokens, glassmorphism surfaces, typography, semantic mapping, and component patterns.
- **Roadmap & Maintenance:** [ROADMAP.md](./ROADMAP.md) — V2.0 shipped baseline, open V2.0 Maintenance/Hardening items (`D5`, `TU-4`, `ADR-05`), and Cap V2.1+ backlog.

---

## Quick Start

Requires **Node.js `>= 22.13.0`**.

```bash
npm ci
npm run build            # Builds plugin/dist/ui/index.html + plugin/dist/kanban-server.mjs + plugin/dist/kanban-mcp.mjs
npm run validate:plugin  # Runs `agy plugin validate --strict ./plugin`
npm run typecheck        # Strict TypeScript check (server + UI)
npm run lint             # ESLint check
npm test                 # Full Vitest suite (unit, integration, acceptance, jsdom UI, packaging audit, FTS5 benchmark)
```

### Installing into Antigravity

- **Clean local copy (recommended for daily use):**

  ```bash
  npm run install:plugin
  ```

- **Live development symlink (`~/.gemini/config/plugins/kanban-gravity-v2 -> ./plugin`):**

  ```bash
  npm run install:plugin -- --link
  ```

- **Native Antigravity CLI install (after `npm run build`):**

  ```bash
  agy plugin install ./plugin
  ```

- **Build a distributable `.zip` release archive (`release/kanban-gravity-v2-v2.0.0.zip`):**

  ```bash
  npm run pack:plugin
  ```

---

## Repository Structure

```text
.
├── README.md                  # Human entry point (this file)
├── PRD.md                     # Authoritative Product Requirements Document
├── AGENTS.md                  # Contributor working rules (PRD-First Alignment) & documentation map
├── DESIGN.md                  # Visual design system & UI component contract
├── ROADMAP.md                 # V2.0 shipped baseline, Maintenance/Hardening & Cap V2.1+
├── plugin/                    # Self-contained Antigravity plugin bundle (`agy plugin validate --strict ./plugin`)
│   ├── plugin.json            # Plugin manifest (v2.0.0, displayName, logo, suggestedPrompts)
│   ├── mcp_config.json        # MCP server launch config (`kanban` -> `${PLUGIN_ROOT}/dist/kanban-mcp.mjs`)
│   ├── README.md              # End-user plugin documentation
│   ├── assets/logo.svg        # 128x128 square SVG icon (light & dark theme contrast)
│   ├── rules/AGENTS.md        # Always-on V2 runtime agent guardrails (25 model tools)
│   ├── skills/kanban-gravity-v2/ # Agent workflow playbooks & references/mcp-tools.md
│   └── dist/                  # Generated self-contained bundles (gitignored; included in release .zip)
├── scripts/                   # Local plugin installer (`install-plugin.mjs`) & zip packager (`pack-plugin.mjs`)
├── src/                       # Server (SQLite, services, MCP, Node pre-check launcher) & React 19 UI source
├── tests/                     # Automated Vitest test suites (server, MCP, UI, packaging audit, benchmarks)
├── docs/
│   ├── specs/                 # Technical specs (Domain Model, Memory, Target Architecture)
│   ├── governance/            # Living governance (POD-*, ADR-*, Open Questions)
│   ├── milestones/            # Approved implementation plans & walkthroughs (M1–M6, V2.1+)
│   └── archive/               # Read-only pre-V2 gates, superseded V2_PRODUCT_SPEC & legacy V1 docs
└── experiments/               # Isolated empirical probes & evidence (TU-1, TU-2, TU-3)
```

---

## Documentation Index

### Core Product & Technical Specifications

| Document                                                              | Role                                                                                                                                             |
| :-------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| [PRD.md](./PRD.md)                                                    | **Product Requirements Document** — Vision, Personas, Board & Tasks, Ideas, Memory, Timeline, 4-tab UX, User Journeys, Scope & Guardrails        |
| [DESIGN.md](./DESIGN.md)                                              | **Visual Design System** — Atmospheric surfaces, glassmorphism tokens, typography, semantic badges, and component patterns                       |
| [V2_MEMORY_SPEC.md](./docs/specs/V2_MEMORY_SPEC.md)                   | Dynamic Project Memory — 7 built-in themes, `(status, reliability)` governance, 4-layer dedup, FTS5 retrieval                                    |
| [V2_DOMAIN_MODEL.md](./docs/specs/V2_DOMAIN_MODEL.md)                 | Definitive Domain Model — 14 entities, state separation matrix, `EntityLink`, lifecycle state machines                                           |
| [V2_TARGET_ARCHITECTURE.md](./docs/specs/V2_TARGET_ARCHITECTURE.md)   | Target Technical Architecture — Modular monolith, SQLite WAL concurrency, Session Continuity, Authorization, 37-tool MCP, Acceptance `#1`–`#13`  |

### Living Governance (`docs/governance/`)

| Document                                                                         | Role                                                                                           |
| :------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| [V2_PRODUCT_OWNER_DECISIONS.md](./docs/governance/V2_PRODUCT_OWNER_DECISIONS.md) | Product Owner decision register (`POD-01`–`POD-13`)                                            |
| [V2_ARCHITECTURE_DECISIONS.md](./docs/governance/V2_ARCHITECTURE_DECISIONS.md)   | Architecture Decision Records (`ADR-01`–`ADR-12`)                                              |
| [V2_OPEN_QUESTIONS.md](./docs/governance/V2_OPEN_QUESTIONS.md)                   | Resolved pre-V2 questions (`OQ-1`–`OQ-5`) & open post-V2.0 probes (`TU-2 D5`, `TU-4`, `ADR-05`) |

### Milestones, Empirical Evidence & Archive

| Path / Document                                                          | Role                                                                                     |
| :----------------------------------------------------------------------- | :--------------------------------------------------------------------------------------- |
| [docs/milestones/](./docs/milestones/)                                   | Persisted milestone implementation plans & walkthroughs (`M1`–`M3`, `M5`–`M6`, V2.1+)    |
| [TU-2_EXPERIMENT_PROTOCOL.md](./experiments/TU-2_EXPERIMENT_PROTOCOL.md) | Isolated multi-process SQLite contention, `SIGKILL` recovery, and lease/fencing protocol |
| [experiments/tu-2/README.md](./experiments/tu-2/README.md)               | Disposable TU-2 harness usage, safety boundaries, and archived `reports/*.json`          |
| [docs/archive/](./docs/archive/)                                         | Read-only pre-V2 readiness/review gates, superseded `V2_PRODUCT_SPEC.md`, and `legacy/*` |
