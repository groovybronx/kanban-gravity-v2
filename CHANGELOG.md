# Changelog

All notable changes to Kanban Gravity V2 are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
For the chronological milestone log with plans and walkthroughs, see [docs/history/TIMELINE.md](./docs/history/TIMELINE.md).

## [Unreleased]

### Added

- **Plugin cognitive architecture (`feat/plugin-cognitive-architecture`):** Split packaged instructions into a 3-layer stack (`plugin/rules/AGENTS.md`, `SKILL.md`, `references/mcp-tools.md`, new `references/ui-tools.md`) and aligned `session_start` identity defaults (`agent:<conversationId>` / `Antigravity_AI`). See [plan](./docs/plans/plugin-cognitive-architecture.plan.md) and [walkthrough](./docs/plans/plugin-cognitive-architecture.walkthrough.md).
- **Human-only project deletion (`#54`):** Added privileged `["app"]`-only tool `ui_project_delete`, migration `0008_project_delete_guards`, and Danger Zone UI confirmation (`37 → 38` MCP tools: `25 model + 13 UI`). See [history](./docs/history/features/2026-12-20_project-delete.md).
- **KBG-35 Autonomous Agent ↔ Plugin Bridge (`#45`):** Added `plugin/hooks.json` lifecycle hooks (`SessionStart`, `PreInvocation`, `Stop`), strict workspace matching, and PR #45 Qodo remediation. See [history](./docs/history/v2.0.1/kbg-35-agent-bridge.md).
- **KBG-34 Session & Run Chaining (`#39`, `#41`):** Multi-task run chaining and checkpoint run/task binding. See [history](./docs/history/v2.0.1/kbg-34-session-chaining.md).
- **KBG-33 Entity Links (`#37`, `#38`):** Wired `addLinks`/`removeLinks` parameters on `task_create`/`task_update` and improved MCP traceability. See [history](./docs/history/v2.0.1/kbg-33-entity-links.md).
- **V2.0.1 Lot 2 — Token & MCP v2 Optimization (`#35`):** Dual TOON/JSON output format, `ContextSnapshot v2 <= 8 KB`, and `detail: "index"` defaults. See [history](./docs/history/v2.0.1/lot-2-token-mcp-v2.md).
- **V2.0.1 Lot 3 — UI/UX Polish (`#36`):** Improved Work/Board/Ideas UX, drag-and-drop, human-only Done reopen, checklist modal, and key badges. See [history](./docs/history/v2.0.1/lot-3-ui-ux.md).

### Changed

- **Documentation & CI Refactor (`#47`, `#48`, `#49`, `chore/docs-reorg`):** Split CI into `quick`/`full`/`docs`/`release`, added `markdownlint-cli2` (`#44`), reorganized `docs/` into standard roles (`specs/`, `decisions/`, `plans/`, `history/`, `archive/`), removed `V2_` filename prefixes on active docs, and added a link/anchor checker. See [docs-ci-refactor.md](./docs/history/v2.0.1/docs-ci-refactor.md).
- **Single always-on instruction layer (`feat/plugin-cognitive-architecture`):** Removed duplicate `KANBAN_MCP_SERVER_INSTRUCTIONS` from `createMcpServer.ts` in favor of `plugin/rules/AGENTS.md`.

### Fixed

- **Audit P2 Remediation (`#53`):** Broke circular imports via `src/server/index.ts`, removed 4 dead symbols, added `resolve_conflict` cycle guard, enforced `.strict()` memory schemas, hardened `PLUGIN_DATA` CLI fallback and packaging scripts. Lot `P2-3` deferred. See [history](./docs/history/audits/2026-12-20_audit-p2-remediation.md).
- **Audit P1 Remediation (`#52`):** Consolidated `AuthorizationService` checks across privileged UI ops, blocked restoring rejected memory directly, made hook state writes atomic, added migration `0007` (`idempotencyKey`), added `includeInactive` on `memory_list_themes`, and hardened UI error visibility. See [history](./docs/history/audits/2026-12-20_audit-p1-remediation.md).
- **Audit P0 Remediation (`#51`):** Fixed `TaskMoved`/`TaskReopened` freshness invalidation, added migration `0006` triggers and `BEFORE DELETE` guards, fixed `ModalDialog` stack/ref handling, enforced 8 KB cap on `session_start`, and unified `keyPrefix` regex. See [history](./docs/history/audits/2026-12-20_audit-p0-remediation.md).
- **V2.0.1 Lot 1 — Backend & MCP Hardening (`#34`):** Fixed `KBVT-25, 8, 9, 19, 18, 24` and core `KBG-10..15` issues. See [history](./docs/history/v2.0.1/lot-1-backend-hardening.md).

## [2.0.0] - 2026-12-16

Tagged at `714466c` (`main`).

### Added

- **M1 Core Storage & Work Domain (`#4`):** SQLite WAL storage, migration `0001`, projects, workflow columns, tasks, ideas, checklists, tags, entity links, and append-only timeline events. See [history](./docs/history/v2.0.0/m1-core-storage.md).
- **M2 Dynamic Project Memory & FTS5 Engine (`#5`–`#7`):** Migration `0002`, 7 built-in strict memory themes, governance workflow, 4-layer deduplication, and FTS5 retrieval. See [history](./docs/history/v2.0.0/m2-memory-fts5.md).
- **M3 Session Continuity & Authorization (`#8`, `#14`–`#16`):** Migrations `0003`–`0004`, `AgentSession`, `ExecutionRun`, checkpoints, `ContextSnapshot`, read-only `GitService`, `AuthorizationService`, and `ActionRunnerService`. See [history](./docs/history/v2.0.0/m3-continuity-auth.md).
- **M5 MCP Server (`#17`–`#21`):** 37-tool clean-break MCP surface (`25 model + 12 UI`), `TU-1` host-router isolation verified, and `InMemoryTransport` acceptance suite. See [history](./docs/history/v2.0.0/m5-mcp-server.md).
- **M6 React 19 UI (`#22`–`#29`):** Migration `0005`, `DESIGN.md` tokens, 4-tab MCP App (`Overview | Work | Project Memory | Chat`), `TU-3` workspace picker, and security/bundle audit. See [history](./docs/history/v2.0.0/m6-react-ui.md).
- **Packaging & Agent Guide (`#30`–`#33`):** Glassmorphism polish, canonical root `PRD.md`, isolated `plugin/` bundle, and packaged agent cognitive guide. See [packaging-hardening.md](./docs/history/v2.0.0/packaging-hardening.md) and [agent-cognitive-guide.md](./docs/history/v2.0.0/agent-cognitive-guide.md).

### Removed

- **M4 V1→V2 Data Migration:** Descoped on `2026-12-14` in favor of a clean Greenfield V2 database (`POD-10`, `ADR-10`, Acceptance `#14` retired). See [archive](./docs/archive/legacy/v1-data-migration-descoped.md).
