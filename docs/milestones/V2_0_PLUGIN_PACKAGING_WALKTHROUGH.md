# V2.0 Plugin Packaging Hardening — Walkthrough

> **Scope:** Antigravity Plugin Packaging, Manifest Compliance & Distribution (`v2.0.0`)  
> **Date:** `2026-12-16`  
> **Status:** **Implemented & Verified on `feat/plugin-packaging-v2` (pending live Antigravity reload check & PR merge to `main`)**  
> **Plan:** [V2_0_PLUGIN_PACKAGING_PLAN.md](./V2_0_PLUGIN_PACKAGING_PLAN.md)

---

## 1. Summary of Delivered Changes

### 1.1 Isolated `plugin/` Bundle (`ADR-12` + `/plugin` Compliance)

Moved the Antigravity plugin surface out of the repository root into an isolated [plugin/](../../plugin/) directory so developer files (`AGENTS.md`, `src/`, `tests/`, `docs/`, `.agents/`, `node_modules/`) never leak into plugin installations or conflict with `agy plugin validate --strict`:

- [plugin/plugin.json](../../plugin/plugin.json): Complete official manifest (`name`, `displayName`, `version: "2.0.0"`, `description`, `logo: "assets/logo.svg"`, `author`, `homepage`, `repository`, and 3 `suggestedPrompts`) with zero unsupported top-level keys.
- [plugin/mcp_config.json](../../plugin/mcp_config.json): Short server key `"kanban"` (`kanban-gravity-v2_kanban` in Antigravity) invoking `node` with `${PLUGIN_ROOT}/dist/kanban-mcp.mjs` and `--data_dir=${PLUGIN_DATA}`.
- [plugin/assets/logo.svg](../../plugin/assets/logo.svg): 128×128 square SVG icon with transparent background, ~10% safe margin, and light/dark contrast using [DESIGN.md](../../DESIGN.md) colors.
- [plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md): Plain-Markdown always-on V2 runtime rules (activation scope, session continuity, single stage authority `WorkflowColumn.role`, strict HITL boundary for the 12 `ui_*` tools, zero V1 aliases).
- [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md) & [references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md): Progressive-disclosure playbooks backed by a code-verified parameter reference for all 25 model tools and 7 built-in memory themes.
- [plugin/README.md](../../plugin/README.md): Concise user-facing plugin documentation.
- Removed legacy root `plugin.json`, `mcp_config.json`, and `skills/kanban-gravity-v2/SKILL.md`.

### 1.2 Cross-Platform Node `>= 22.13.0` Launcher, Version Sync & MCP App Fixes

- Added [src/shared/version.ts](../../src/shared/version.ts) as the single source of truth for `KANBAN_GRAVITY_VERSION = "2.0.0"` and semver validation (`MIN_NODE_VERSION = 22.13.0`).
- Added [src/server/mcp/launcher.ts](../../src/server/mcp/launcher.ts), bundled into `plugin/dist/kanban-mcp.mjs` (`2.3 kB`) with zero static `node:sqlite` imports, validating Node `>= 22.13.0` before dynamically importing `plugin/dist/kanban-server.mjs` (`1.5 MB`).
- Synchronized version `"2.0.0"` across [package.json](../../package.json), [plugin/plugin.json](../../plugin/plugin.json), [src/server/mcp/createMcpServer.ts](../../src/server/mcp/createMcpServer.ts), and [src/ui/services/mcpClient.ts](../../src/ui/services/mcpClient.ts).
- Added `hideFloatingComposer: true` to the `aux_pane` entrypoint on `project_open` in [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) to prevent Antigravity's floating composer from overlapping the Chat tab composer.
- Removed the obsolete `DEFAULT_M5_UI_SHELL_HTML` silent fallback from [src/server/mcp/runtime.ts](../../src/server/mcp/runtime.ts); `loadDefaultUiHtml()` now supports `KANBAN_GRAVITY_UI_HTML` for rapid UI development and fails explicitly when the UI bundle is absent.

### 1.3 Installer, Release Zip Packager, Tests & Docs

- Updated [vite.config.ts](../../vite.config.ts), [package.json](../../package.json), [.gitignore](../../.gitignore), [.prettierignore](../../.prettierignore), and [eslint.config.mjs](../../eslint.config.mjs) for `plugin/dist/` and `release/`.
- Added [scripts/install-plugin.mjs](../../scripts/install-plugin.mjs) (`npm run install:plugin` for clean copy, `--link` for live dev symlink to `./plugin`, with automatic build and strict validation).
- Added [scripts/pack-plugin.mjs](../../scripts/pack-plugin.mjs) (`npm run pack:plugin`) producing a self-contained `.zip` archive validated via `agy plugin validate --strict`.
- Added [tests/mcp/pluginPackagingAudit.test.ts](../../tests/mcp/pluginPackagingAudit.test.ts) and updated [tests/mcp/mcpServerAcceptance.test.ts](../../tests/mcp/mcpServerAcceptance.test.ts), [tests/mcp/m6SecurityAndBundleAudit.test.ts](../../tests/mcp/m6SecurityAndBundleAudit.test.ts), and [tests/ui/Acceptance10MemoryChat.test.tsx](../../tests/ui/Acceptance10MemoryChat.test.tsx).
- Synchronized [README.md](../../README.md), [AGENTS.md](../../AGENTS.md), [PRD.md](../../PRD.md), [ROADMAP.md](../../ROADMAP.md), and [V2_ARCHITECTURE_DECISIONS.md](../governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-12`).

---

## 2. Verification Evidence (`2026-12-16`)

| Check | Command | Result | Key Details |
| :--- | :--- | :--- | :--- |
| Production Build | `npm run build` | **PASS** | `plugin/dist/ui/index.html` (`614.20 kB` / `158.51 kB` gzip), `plugin/dist/kanban-server.mjs` (`1.5 MB`), `plugin/dist/kanban-mcp.mjs` (`2.3 kB`) |
| Strict Plugin Validation | `npm run validate:plugin` | **PASS** | `agy plugin validate --strict ./plugin` → `skills 1 · agents 0 · rules 1 · hooks 0 · mcpServers 1 · sidecars 0` (`0` errors, `0` warnings) |
| Typecheck, Lint & Format | `npm run typecheck && npm run lint && npm run format:check` | **PASS** | Zero TypeScript (`any`-free), ESLint, or Prettier issues |
| Full Test Suite | `npm test` | **PASS** | **`30/30` test files, `167/167` tests passed** (includes `pluginPackagingAudit.test.ts`, stdio launcher smoke test, and zero-secret bundle audit) |
| Release Archive Packaging | `npm run pack:plugin` | **PASS** | Created `release/kanban-gravity-v2-v2.0.0.zip` (`436.0 KiB`) and passed `agy plugin validate --strict` on the archive |
| Local Install Verification | `install-plugin.mjs` (`--copy` smoke & `--link`) | **PASS** | Both copy-mode temp install and `~/.gemini/config/plugins/kanban-gravity-v2 -> .../plugin` passed `agy plugin validate --strict` |

---

## 3. Remaining Steps

1. User live smoke verification inside Antigravity after refreshing MCP server `kanban-gravity-v2_kanban` on the plugin page (`customization://kanban-gravity-v2`).
2. Commit changes on `feat/plugin-packaging-v2` and open a Pull Request to `main`.
