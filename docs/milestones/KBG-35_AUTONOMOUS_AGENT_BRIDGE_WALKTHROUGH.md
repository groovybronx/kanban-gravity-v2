# KBG-35 — Autonomous Agent <-> Plugin Bridge Walkthrough

- **Task:** `KBG-35` (derived from `KBG-I3`)
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Plan:** [KBG-35_AUTONOMOUS_AGENT_BRIDGE_PLAN.md](./KBG-35_AUTONOMOUS_AGENT_BRIDGE_PLAN.md)
- **Date:** `2026-12-18`

---

## 1. Summary of Implemented Changes

Implemented the four-pillar **Autonomous Agent <-> Plugin Bridge** while preserving the exact `25` model + `12` `["app"]`-only UI (`37`-tool) MCP contract and all HITL guardrails:

### Pillar 1 — Strict Exact Workspace Resolution & Fail-Loud Multi-Project Guard

- Created [src/server/services/workspaceMatcher.ts](../../src/server/services/workspaceMatcher.ts) with `normalizeWorkspacePath()` (`realpathSync.native` + trailing-separator stripping, lexical `resolve` fallback) and `findExactWorkspaceMatch()`.
- **Strict exact match only:** deliberately excludes parent/ancestor matching so nested or sibling repositories can never falsely match an unrelated project.
- Added `ProjectService.findProjectByWorkspacePath()` in [src/server/services/ProjectService.ts](../../src/server/services/ProjectService.ts).
- Upgraded `resolveProjectId()` in [src/server/mcp/toolHelpers.ts](../../src/server/mcp/toolHelpers.ts) to resolve in deterministic order: explicit `projectId` → exact `workspacePath` match → sole active project → fail-loud `ValidationError` listing available projects when `> 1` active project exists (replacing the previous silent `projects[0]` fallback).
- Added optional `workspacePath` parameter to `project_open`, `project_list` (returning `matchedProjectId`), `project_get_context`, and `session_start` in [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts).
- Added host workspace auto-detection for sidebar UI launches: `project_list` (when `workspacePath` is omitted) resolves the active workspace via MCP `roots/list` (+ `notifications/roots/list_changed`) → server `process.cwd()` → `.active-workspace.json` hint written by `SessionStart`/`PreInvocation` hooks ([src/server/mcp/createMcpServer.ts](../../src/server/mcp/createMcpServer.ts), [src/server/services/workspaceMatcher.ts](../../src/server/services/workspaceMatcher.ts)), and [src/ui/hooks/useProjectSync.ts](../../src/ui/hooks/useProjectSync.ts) now honors `matchedProjectId` / `activeProjectId` instead of falling back to `projects[0]` while preserving manual dropdown selections and tool-launched `initialProjectId`.

### Pillar 2 — Concise MCP Server `instructions`

- Exported `KANBAN_MCP_SERVER_INSTRUCTIONS` and passed `{ instructions }` to `new McpServer(...)` in [src/server/mcp/createMcpServer.ts](../../src/server/mcp/createMcpServer.ts) so MCP hosts/agents immediately receive orientation, task-binding, HITL, and handoff invariants during the `initialize` handshake.

### Pillar 3 — Antigravity Plugin Lifecycle Hooks (`plugin/hooks.json`)

- Created read-only `node:sqlite` hook handlers in [src/server/hooks/hookHandlers.ts](../../src/server/hooks/hookHandlers.ts) and fail-open CLI entrypoint [src/server/hooks/cli.ts](../../src/server/hooks/cli.ts), bundled via `esbuild` into `plugin/dist/kanban-hook.mjs` (`16.1 KB`).
- Added [plugin/hooks.json](../../plugin/hooks.json) wiring `kanban-gravity-bridge` for:
  - `SessionStart`: injects `projectId`, board summary, latest checkpoint, and pending UI instructions on tracked workspaces (`{}` / zero tokens on untracked workspaces or missing DB).
  - `PreInvocation`: gated on `invocationNum === 0` + debounced via `${artifactDirectoryPath}/scratch/.kanban_hook_state.json`; surfaces only new unacknowledged UI instructions or newly approved/rejected memory entries.
  - `Stop`: surgical handoff guardrail gated on `terminationReason === "NO_TOOL_CALL"` and `continuationActive !== true`; prompts once (`decision: "continue"`) only when an active `AgentSession` with `external_conversation_id === conversationId` has a running `ExecutionRun` with `0` saved checkpoints.
- Wired `dist/kanban-hook.mjs` into [package.json](../../package.json) (`build:server`), [scripts/install-plugin.mjs](../../scripts/install-plugin.mjs), and [scripts/pack-plugin.mjs](../../scripts/pack-plugin.mjs).

### Pillar 4 — Skill, Rules & Architecture Doc Sync

- Updated [plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md) for hook-assisted orientation and workspace-aware resolution.
- Updated [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md) with scenario playbooks and `externalConversationId` correlation guidance.
- Updated [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md) with `workspacePath?` arguments, identity/correlation conventions, and exact strict JSON `payload` schemas for all 7 built-in memory themes.
- Updated [docs/specs/V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (`§6.1` and new `§6.3`).

---

## 2. Verification Evidence

| Check | Command | Result |
| :------------------------ | :--------------------------------------------------------------- | :------------------------------------------------------------------ |
| **Impact Analysis** | `graph-it scan` + `graph-it tool get_impact_analysis` | 130/130 files indexed; `resolveProjectId` LOW (2 callers), `createKanbanMcpServer` HIGH (12 callers, signature preserved) |
| **TypeScript** | `npm run typecheck` | Pass (0 errors) |
| **ESLint** | `npm run lint` | Pass (0 errors, 0 warnings) |
| **Fast Vitest Suite** | `npm run test:fast` | Pass — **34 test files / 197 tests passed** (including `kbg35AgentPluginBridge.test.ts`, `mcpClientAndSync.test.tsx`, & updated `pluginPackagingAudit.test.ts`) |
| **Production Build** | `npm run build` | Pass (`ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`, `kanban-hook.mjs` `17.3 KB`) |
| **Local Plugin Install** | `npm run install:plugin` | Pass (clean copy to `~/.gemini/config/plugins/kanban-gravity-v2`) |
| **Strict Plugin Audit** | `npm run validate:plugin` (`agy plugin validate --strict ./plugin`) | Pass (`skills 1 · agents 0 · rules 1 · hooks 1 · mcpServers 1`) |
| **Hook CLI Smoke Test** | `printf '{"hookEventName":"SessionStart","workspacePaths":["/tmp/untracked"]}' \| node plugin/dist/kanban-hook.mjs` | Exit `0`, stdout `{}` |
| **Markdown Lint** | `npm run lint:md` | Pass (0 issues) |
