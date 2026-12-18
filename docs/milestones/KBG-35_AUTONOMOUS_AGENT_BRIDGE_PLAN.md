# KBG-35 — Autonomous Agent <-> Plugin Bridge Implementation Plan

- **Task:** `KBG-35` (derived from `KBG-I3`)
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Status:** Proposed (awaiting user approval before code edits)

---

## 1. Objective & Rationale

Make Kanban Gravity V2 **proactively bridgeable** with autonomous Antigravity coding agents without breaking our core invariants (37-tool MCP split, fail-closed HITL boundaries, zero token bloat on untracked workspaces, strict TypeScript, no silent fallbacks).

Today, four friction points force agents to burn extra turns or risk cross-project mistakes:

1. **Cold-start blindness:** On session start, the agent does not know whether the current workspace is tracked by Kanban Gravity, what its `projectId` is, or whether human UI Chat instructions are queued.
2. **Unsafe `resolveProjectId()` fallback:** When `projectId` is omitted on an MCP tool call, `resolveProjectId()` silently returns `projects[0]` — risking cross-project reads/writes whenever multiple projects exist.
3. **Missing MCP server `instructions`:** `createKanbanMcpServer()` omits the MCP `instructions` option, so hosts receive no server-level operational summary before loading skills.
4. **Incomplete skill payload & correlation contracts:** Agents lack the exact JSON `payload` schemas for the 7 built-in memory themes (forcing an extra `memory_list_themes` call) and a standard convention for `agentIdentity` / `externalConversationId` needed to correlate sessions with Antigravity conversations.

---

## 2. Architectural Decisions

### Pillar 1 — Antigravity Lifecycle Hooks (`plugin/hooks.json` + `plugin/dist/kanban-hook.mjs`)

Ship a single, ultra-fast, read-only Node.js (`node:sqlite`) hook runner bundled via `esbuild` into `plugin/dist/kanban-hook.mjs` and wired in `plugin/hooks.json` for **all 3 events**:

- **`SessionStart`**:
  - Reads `workspacePaths` / `cwd` from stdin and opens `join(process.env.PLUGIN_DATA, "kanban-v2.db")` in `{ readOnly: true }` mode.
  - Matches active projects by **strict exact** normalized `workspace_path` (`realpathSync` + trailing-slash normalization, with lexical `resolve` fallback if a path is temporarily unmounted — no parent/ancestor matching, zero false positives on nested workspaces).
  - **Untracked workspace / missing DB / Node < 22.13:** emits `{}` and exits `0` (zero token overhead, fail-open).
  - **Tracked workspace:** injects one compact `systemMessage` via `injectSteps` containing: `projectId`, `name`, `keyPrefix`, active/review/blocked task counts, pending unacknowledged Chat instructions (`id`, `taskId`, snippet), and latest checkpoint summary/age, reminding the agent to pass `projectId` and `externalConversationId`.
- **`PreInvocation`**:
  - Immediately exits with `{}` whenever `invocationNum !== 0` (runs at most once per user turn, never between tool calls).
  - Uses a small per-conversation state file in `${artifactDirectoryPath}/scratch/.kanban_hook_state.json` to debounce notifications.
  - Emits a compact `systemMessage` **only** when new unacknowledged human UI instructions (`instruction_dispatches` in `queued | sending | delivered | delivery_unknown`) or newly reviewed governed memory entries (`memory_entries.updated_at` after last seen watermark with `reliability IN ('approved', 'rejected')`) appeared since the previous check.
- **`Stop` (Surgical Handoff Guardrail)**:
  - Fires **only** when `terminationReason === "NO_TOOL_CALL"`, `continuationActive !== true`, and `conversationId` is present.
  - Queries `agent_sessions` where `external_conversation_id = conversationId AND status = 'active'` and checks whether an active `execution_runs` row (`status = 'running'`) exists with no checkpoint created after the run's last activity (or no checkpoint at all).
  - If found, returns `{ "decision": "continue", "reason": "..." }` **once** (the host sets `continuationActive: true` on the retry, preventing any loop). Otherwise emits `{}` — zero interference on normal conversations or already-checkpointed sessions.

### Pillar 2 — Workspace-Aware Project Resolution & Fail-Loud Multi-Project Guard

- Extract a shared, pure workspace-path matching helper (`src/server/services/workspaceMatcher.ts`, reused by both `ProjectService` and the hook runner) that normalizes paths via `realpathSync` (with lexical `resolve` fallback) and performs **strict exact equality matching only** (no parent/ancestor fallback, preventing accidental matches on nested or sibling repos).
- Add `findProjectByWorkspacePath(workspacePath: string)` on `ProjectService`.
- Extend `project_list`, `project_open`, `project_get_context`, and `session_start` with optional `workspacePath?: string` (keeping the exact `25` model + `12` UI = `37` tools contract).
- Upgrade `resolveProjectId(runtime, explicitProjectId?, workspacePath?)` in `src/server/mcp/toolHelpers.ts`:
  1. If `explicitProjectId` is provided → return it.
  2. Else if `workspacePath` is provided → match active project via `findProjectByWorkspacePath`; if none matches, throw `NotFoundError` with actionable details.
  3. Else if there is **exactly 1** active project → return it unambiguously.
  4. Else if `> 1` active projects exist → throw `ValidationError` listing the active projects (`id`, `name`, `keyPrefix`, `workspacePath`) instead of silently picking `projects[0]`.

### Pillar 3 — Concise MCP Server `instructions`

- Pass a high-signal `instructions` string (~12–15 lines) to `new McpServer({ name, version }, { instructions })` in `src/server/mcp/createMcpServer.ts`.
- Covers: workspace-aware orientation (`project_get_context` / `session_start` with `projectId` or `workspacePath`), `<= 2` calls frugal orientation, TOON & `detail: "index"` defaults, mandatory `taskId` + `externalConversationId` on `session_start`, HITL boundaries (no `done` moves, no overwriting `approved` memory, no `ui_*` calls), and clean handoff (`session_checkpoint` → `task_move(review)` → `session_end`).

### Pillar 4 — Skill, Rules & Packaging Contract Alignment

- **`plugin/skills/kanban-gravity-v2/references/mcp-tools.md`**:
  - Document optional `workspacePath?` on project/session entry tools.
  - Add exact JSON `payload` schemas (required + optional fields) for all 7 built-in memory themes derived directly from [src/shared/schemas/memory.ts](../../src/shared/schemas/memory.ts).
  - Document `agentIdentity` and `externalConversationId` conventions.
- **`plugin/skills/kanban-gravity-v2/SKILL.md`**:
  - Add concise scenario playbooks (tracked workspace startup with `SessionStart` hook, out-of-scope discovery → `idea_capture`, handling UI Chat instructions, handling approved/rejected memory).
- **`plugin/rules/AGENTS.md`**:
  - Update orient/handoff guidance to reflect hook-injected `projectId`, `workspacePath` resolution, and `externalConversationId` correlation (keeping file size well under the `24 KB` packaging audit ceiling).
- **Build & Packaging (`package.json`, `scripts/install-plugin.mjs`, `scripts/pack-plugin.mjs`)**:
  - Bundle `src/server/hooks/cli.ts` → `plugin/dist/kanban-hook.mjs` in `npm run build:server`.
  - Add `dist/kanban-hook.mjs` to `REQUIRED_DIST_FILES` in `scripts/install-plugin.mjs` and `scripts/pack-plugin.mjs`.

---

## 3. Files to Create / Modify

### New Files

- `src/server/services/workspaceMatcher.ts` — Path normalization and strict exact workspace-path matching.
- `src/server/hooks/hookHandlers.ts` — Pure, testable handlers for `SessionStart`, `PreInvocation`, and `Stop` using read-only `node:sqlite`.
- `src/server/hooks/cli.ts` — Thin stdin/stdout JSON entrypoint for `plugin/dist/kanban-hook.mjs` (fail-open + Node version guard).
- `plugin/hooks.json` — Antigravity plugin lifecycle hook manifest (`SessionStart`, `PreInvocation`, `Stop`).
- `tests/mcp/kbg35AgentPluginBridge.test.ts` — Unit & integration tests for workspace matching, fail-loud `resolveProjectId`, MCP server `instructions`, and all 3 hook handlers (including debounce, untracked workspace zero-output, and `Stop` loop-prevention).

### Modified Files

- `src/server/services/ProjectService.ts` — Add `findProjectByWorkspacePath`.
- `src/server/mcp/toolHelpers.ts` — Upgrade `resolveProjectId` (explicit → `workspacePath` → single active project → fail-loud `ValidationError`).
- `src/server/mcp/registerModelTools.ts` — Accept optional `workspacePath` on `project_list`, `project_open`, `project_get_context`, `session_start`.
- `src/server/mcp/createMcpServer.ts` — Pass concise `instructions` to `McpServer`.
- `plugin/rules/AGENTS.md` — Sync bridge & hook orientation rules.
- `plugin/skills/kanban-gravity-v2/SKILL.md` — Add scenario playbooks & `externalConversationId` convention.
- `plugin/skills/kanban-gravity-v2/references/mcp-tools.md` — Add 7-theme JSON `payload` schemas + `workspacePath` arg.
- `package.json`, `scripts/install-plugin.mjs`, `scripts/pack-plugin.mjs` — Build & package `plugin/dist/kanban-hook.mjs`.
- `tests/mcp/pluginPackagingAudit.test.ts` — Validate `plugin/hooks.json` structure and `dist/kanban-hook.mjs` wiring.
- `docs/specs/V2_TARGET_ARCHITECTURE.md` — Document MCP `instructions`, workspace-aware project resolution, and plugin lifecycle hooks.

---

## 4. Verification Plan

1. `npm run typecheck` — Strict TypeScript across server & UI.
2. `npm run lint` and `npm run lint:md` — Zero ESLint / markdownlint errors.
3. `npm run test:fast` — Verify all existing suites (including any multi-project test expectations) + new `kbg35AgentPluginBridge.test.ts` and `pluginPackagingAudit.test.ts`.
4. `npm run build` — Confirm `plugin/dist/kanban-hook.mjs`, `kanban-mcp.mjs`, `kanban-server.mjs`, and `ui/index.html` all build cleanly.
5. `npm run validate:plugin` (`agy plugin validate --strict ./plugin`) — Confirm Antigravity strictly accepts `plugin/hooks.json` and the full bundle.
6. Manual CLI smoke test of `plugin/dist/kanban-hook.mjs` with sample `SessionStart`, `PreInvocation`, and `Stop` stdin JSON payloads.
