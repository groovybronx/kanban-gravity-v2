# KBG-35 — Autonomous Agent ↔ Plugin Bridge (+ PR #45 Qodo Remediation)

> **Series:** `v2.0.1` | **Date:** `2026-12-18` | **PR:** `#45` (`31d7542`)
> **Status:** Delivered (merged into `develop`; MCP server `instructions` later consolidated into `plugin/rules/AGENTS.md` in `feat/plugin-cognitive-architecture`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

- **Task:** `KBG-35` (derived from `KBG-I3`)
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Status:** Proposed (awaiting user approval before code edits)

---

### 1. Objective & Rationale

Make Kanban Gravity V2 **proactively bridgeable** with autonomous Antigravity coding agents without breaking our core invariants (37-tool MCP split, fail-closed HITL boundaries, zero token bloat on untracked workspaces, strict TypeScript, no silent fallbacks).

Today, four friction points force agents to burn extra turns or risk cross-project mistakes:

1. **Cold-start blindness:** On session start, the agent does not know whether the current workspace is tracked by Kanban Gravity, what its `projectId` is, or whether human UI Chat instructions are queued.
2. **Unsafe `resolveProjectId()` fallback:** When `projectId` is omitted on an MCP tool call, `resolveProjectId()` silently returns `projects[0]` — risking cross-project reads/writes whenever multiple projects exist.
3. **Missing MCP server `instructions`:** `createKanbanMcpServer()` omits the MCP `instructions` option, so hosts receive no server-level operational summary before loading skills.
4. **Incomplete skill payload & correlation contracts:** Agents lack the exact JSON `payload` schemas for the 7 built-in memory themes (forcing an extra `memory_list_themes` call) and a standard convention for `agentIdentity` / `externalConversationId` needed to correlate sessions with Antigravity conversations.

---

### 2. Architectural Decisions

#### Pillar 1 — Antigravity Lifecycle Hooks (`plugin/hooks.json` + `plugin/dist/kanban-hook.mjs`)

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

#### Pillar 2 — Workspace-Aware Project Resolution & Fail-Loud Multi-Project Guard

- Extract a shared, pure workspace-path matching helper (`src/server/services/workspaceMatcher.ts`, reused by both `ProjectService` and the hook runner) that normalizes paths via `realpathSync` (with lexical `resolve` fallback) and performs **strict exact equality matching only** (no parent/ancestor fallback, preventing accidental matches on nested or sibling repos).
- Add `findProjectByWorkspacePath(workspacePath: string)` on `ProjectService`.
- Extend `project_list`, `project_open`, `project_get_context`, and `session_start` with optional `workspacePath?: string` (keeping the exact `25` model + `12` UI = `37` tools contract).
- Upgrade `resolveProjectId(runtime, explicitProjectId?, workspacePath?)` in `src/server/mcp/toolHelpers.ts`:
  1. If `explicitProjectId` is provided → return it.
  2. Else if `workspacePath` is provided → match active project via `findProjectByWorkspacePath`; if none matches, throw `NotFoundError` with actionable details.
  3. Else if there is **exactly 1** active project → return it unambiguously.
  4. Else if `> 1` active projects exist → throw `ValidationError` listing the active projects (`id`, `name`, `keyPrefix`, `workspacePath`) instead of silently picking `projects[0]`.

#### Pillar 3 — Concise MCP Server `instructions`

- Pass a high-signal `instructions` string (~12–15 lines) to `new McpServer({ name, version }, { instructions })` in `src/server/mcp/createMcpServer.ts`.
- Covers: workspace-aware orientation (`project_get_context` / `session_start` with `projectId` or `workspacePath`), `<= 2` calls frugal orientation, TOON & `detail: "index"` defaults, mandatory `taskId` + `externalConversationId` on `session_start`, HITL boundaries (no `done` moves, no overwriting `approved` memory, no `ui_*` calls), and clean handoff (`session_checkpoint` → `task_move(review)` → `session_end`).

#### Pillar 4 — Skill, Rules & Packaging Contract Alignment

- **`plugin/skills/kanban-gravity-v2/references/mcp-tools.md`**:
  - Document optional `workspacePath?` on project/session entry tools.
  - Add exact JSON `payload` schemas (required + optional fields) for all 7 built-in memory themes derived directly from [src/shared/schemas/memory.ts](../../../src/shared/schemas/memory.ts).
  - Document `agentIdentity` and `externalConversationId` conventions.
- **`plugin/skills/kanban-gravity-v2/SKILL.md`**:
  - Add concise scenario playbooks (tracked workspace startup with `SessionStart` hook, out-of-scope discovery → `idea_capture`, handling UI Chat instructions, handling approved/rejected memory).
- **`plugin/rules/AGENTS.md`**:
  - Update orient/handoff guidance to reflect hook-injected `projectId`, `workspacePath` resolution, and `externalConversationId` correlation (keeping file size well under the `24 KB` packaging audit ceiling).
- **Build & Packaging (`package.json`, `scripts/install-plugin.mjs`, `scripts/pack-plugin.mjs`)**:
  - Bundle `src/server/hooks/cli.ts` → `plugin/dist/kanban-hook.mjs` in `npm run build:server`.
  - Add `dist/kanban-hook.mjs` to `REQUIRED_DIST_FILES` in `scripts/install-plugin.mjs` and `scripts/pack-plugin.mjs`.

---

### 3. Files to Create / Modify

#### New Files

- `src/server/services/workspaceMatcher.ts` — Path normalization and strict exact workspace-path matching.
- `src/server/hooks/hookHandlers.ts` — Pure, testable handlers for `SessionStart`, `PreInvocation`, and `Stop` using read-only `node:sqlite`.
- `src/server/hooks/cli.ts` — Thin stdin/stdout JSON entrypoint for `plugin/dist/kanban-hook.mjs` (fail-open + Node version guard).
- `plugin/hooks.json` — Antigravity plugin lifecycle hook manifest (`SessionStart`, `PreInvocation`, `Stop`).
- `tests/mcp/kbg35AgentPluginBridge.test.ts` — Unit & integration tests for workspace matching, fail-loud `resolveProjectId`, MCP server `instructions`, and all 3 hook handlers (including debounce, untracked workspace zero-output, and `Stop` loop-prevention).

#### Modified Files

- `src/server/services/ProjectService.ts` — Add `findProjectByWorkspacePath`.
- `src/server/mcp/toolHelpers.ts` — Upgrade `resolveProjectId` (explicit → `workspacePath` → single active project → fail-loud `ValidationError`).
- `src/server/mcp/registerModelTools.ts` — Accept optional `workspacePath` on `project_list`, `project_open`, `project_get_context`, `session_start`.
- `src/server/mcp/createMcpServer.ts` — Pass concise `instructions` to `McpServer`.
- `plugin/rules/AGENTS.md` — Sync bridge & hook orientation rules.
- `plugin/skills/kanban-gravity-v2/SKILL.md` — Add scenario playbooks & `externalConversationId` convention.
- `plugin/skills/kanban-gravity-v2/references/mcp-tools.md` — Add 7-theme JSON `payload` schemas + `workspacePath` arg.
- `package.json`, `scripts/install-plugin.mjs`, `scripts/pack-plugin.mjs` — Build & package `plugin/dist/kanban-hook.mjs`.
- `tests/mcp/pluginPackagingAudit.test.ts` — Validate `plugin/hooks.json` structure and `dist/kanban-hook.mjs` wiring.
- `docs/specs/architecture.md` — Document MCP `instructions`, workspace-aware project resolution, and plugin lifecycle hooks.

---

### 4. Verification Plan

1. `npm run typecheck` — Strict TypeScript across server & UI.
2. `npm run lint` and `npm run lint:md` — Zero ESLint / markdownlint errors.
3. `npm run test:fast` — Verify all existing suites (including any multi-project test expectations) + new `kbg35AgentPluginBridge.test.ts` and `pluginPackagingAudit.test.ts`.
4. `npm run build` — Confirm `plugin/dist/kanban-hook.mjs`, `kanban-mcp.mjs`, `kanban-server.mjs`, and `ui/index.html` all build cleanly.
5. `npm run validate:plugin` (`agy plugin validate --strict ./plugin`) — Confirm Antigravity strictly accepts `plugin/hooks.json` and the full bundle.
6. Manual CLI smoke test of `plugin/dist/kanban-hook.mjs` with sample `SessionStart`, `PreInvocation`, and `Stop` stdin JSON payloads.

---

## Walkthrough

- **Task:** `KBG-35` (derived from `KBG-I3`)
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Plan:** [KBG-33-35_AGENT_BRIDGE.md](../TIMELINE.md)
- **Date:** `2026-12-18`

---

### 1. Summary of Implemented Changes

Implemented the four-pillar **Autonomous Agent <-> Plugin Bridge** while preserving the exact `25` model + `12` `["app"]`-only UI (`37`-tool) MCP contract and all HITL guardrails:

#### Pillar 1 — Strict Exact Workspace Resolution & Fail-Loud Multi-Project Guard

- Created [src/server/services/workspaceMatcher.ts](../../../src/server/services/workspaceMatcher.ts) with `normalizeWorkspacePath()` (`realpathSync.native` + trailing-separator stripping, lexical `resolve` fallback) and `findExactWorkspaceMatch()`.
- **Strict exact match only:** deliberately excludes parent/ancestor matching so nested or sibling repositories can never falsely match an unrelated project.
- Added `ProjectService.findProjectByWorkspacePath()` in [src/server/services/ProjectService.ts](../../../src/server/services/ProjectService.ts).
- Upgraded `resolveProjectId()` in [src/server/mcp/toolHelpers.ts](../../../src/server/mcp/toolHelpers.ts) to resolve in deterministic order: explicit `projectId` → exact `workspacePath` match → sole active project → fail-loud `ValidationError` listing available projects when `> 1` active project exists (replacing the previous silent `projects[0]` fallback).
- Added optional `workspacePath` parameter to `project_open`, `project_list` (returning `matchedProjectId`), `project_get_context`, and `session_start` in [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts).
- Added host workspace auto-detection for sidebar UI launches: `project_list` (when `workspacePath` is omitted) resolves the active workspace via MCP `roots/list` (+ `notifications/roots/list_changed`) → server `process.cwd()` → `.active-workspace.json` hint written by `SessionStart`/`PreInvocation` hooks ([src/server/mcp/createMcpServer.ts](../../../src/server/mcp/createMcpServer.ts), [src/server/services/workspaceMatcher.ts](../../../src/server/services/workspaceMatcher.ts)), and [src/ui/hooks/useProjectSync.ts](../../../src/ui/hooks/useProjectSync.ts) now honors `matchedProjectId` / `activeProjectId` instead of falling back to `projects[0]` while preserving manual dropdown selections and tool-launched `initialProjectId`.

#### Pillar 2 — Concise MCP Server `instructions`

- Exported `KANBAN_MCP_SERVER_INSTRUCTIONS` and passed `{ instructions }` to `new McpServer(...)` in [src/server/mcp/createMcpServer.ts](../../../src/server/mcp/createMcpServer.ts) so MCP hosts/agents immediately receive orientation, task-binding, HITL, and handoff invariants during the `initialize` handshake.

#### Pillar 3 — Antigravity Plugin Lifecycle Hooks (`plugin/hooks.json`)

- Created read-only `node:sqlite` hook handlers in [src/server/hooks/hookHandlers.ts](../../../src/server/hooks/hookHandlers.ts) and fail-open CLI entrypoint [src/server/hooks/cli.ts](../../../src/server/hooks/cli.ts), bundled via `esbuild` into `plugin/dist/kanban-hook.mjs` (`16.1 KB`).
- Added [plugin/hooks.json](../../../plugin/hooks.json) wiring `kanban-gravity-bridge` for:
  - `SessionStart`: injects `projectId`, board summary, latest checkpoint, and pending UI instructions on tracked workspaces (`{}` / zero tokens on untracked workspaces or missing DB).
  - `PreInvocation`: gated on `invocationNum === 0` + debounced via `${artifactDirectoryPath}/scratch/.kanban_hook_state.json`; surfaces only new unacknowledged UI instructions or newly approved/rejected memory entries.
  - `Stop`: surgical handoff guardrail gated on `terminationReason === "NO_TOOL_CALL"` and `continuationActive !== true`; prompts once (`decision: "continue"`) only when an active `AgentSession` with `external_conversation_id === conversationId` has a running `ExecutionRun` with `0` saved checkpoints.
- Wired `dist/kanban-hook.mjs` into [package.json](../../../package.json) (`build:server`), [scripts/install-plugin.mjs](../../../scripts/install-plugin.mjs), and [scripts/pack-plugin.mjs](../../../scripts/pack-plugin.mjs).

#### Pillar 4 — Skill, Rules & Architecture Doc Sync

- Updated [plugin/rules/AGENTS.md](../../../plugin/rules/AGENTS.md) for hook-assisted orientation and workspace-aware resolution.
- Updated [plugin/skills/kanban-gravity-v2/SKILL.md](../../../plugin/skills/kanban-gravity-v2/SKILL.md) with scenario playbooks and `externalConversationId` correlation guidance.
- Updated [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md) with `workspacePath?` arguments, identity/correlation conventions, and exact strict JSON `payload` schemas for all 7 built-in memory themes.
- Updated [docs/specs/architecture.md](../../specs/architecture.md) (`§6.1` and new `§6.3`).

---

### 2. Verification Evidence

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

---

## PR #45 Qodo Remediation — Plan

- **Task:** PR 45 Qodo remediation
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Status:** Approved; implementation completed
- **Source:** Open Qodo review threads on [PR #45](https://github.com/groovybronx/kanban-gravity-v2/pull/45)

### Objective

Correct the confirmed correctness, reliability, and trust-boundary defects reported by Qodo in PR 45. Preserve strict workspace matching, the 25 model + 12 UI MCP tool split, fail-closed authorization, and the documented hook fail-open behavior.

### Verified Findings and Planned Changes

1. **Workspace matching ambiguity:** `findExactWorkspaceMatch()` retains only the first active project sharing a normalized path. Return an explicit ambiguity outcome and propagate it through MCP resolution; hooks should avoid selecting an arbitrary project.
2. **Stale/cross-client workspace hint:** The shared hint file has no consumer identity or useful expiry, is not invalidated when there is no candidate workspace, and can affect another MCP client. Remove it as automatic project-selection authority unless a verifiable connection identity is available; invalidate stale hints and cover workspace absence.
3. **Roots refresh races and failures:** `refreshRoots()` can accept out-of-order results and marks failed requests clean. Guard results by generation and leave failures retryable.
4. **Hook notification delivery:** Task-scoped instructions are project-wide; instructions beyond displayed entries can be marked seen; first PreInvocation can skip reviews since SessionStart; review bursts beyond five can be lost; and switching projects reuses the wrong conversation watermark. Scope instructions to the bound task where possible, track only delivered IDs, and use stable per-project cursors that advance through delivered notices.
5. **Stop checkpoint freshness:** Any historical run checkpoint suppresses the reminder even if meaningful activity happened afterward. Compare latest checkpoint time with subsequent run activity.
6. **Persisted text trust boundary:** Checkpoint text, instruction snippets, memory titles, and other persisted/model-controlled text are interpolated into a system message. Clearly delimit as untrusted data and keep operational directives separate.
7. **Old Node fail-open behavior:** The CLI statically imports the `node:sqlite` dependency before its version guard. Dynamically import hook handlers only after the supported-version check and keep failures fail-open.
8. **Hook data-directory observability:** The current Antigravity plugin hook runtime exports `PLUGIN_DATA`; retain that supported contract and emit a concise stderr diagnostic if the environment is unavailable.

### Scope and Alignment

These are defect corrections within the already implemented KBG-35 bridge; they do not add MCP tools or expand product scope. Preserve the existing hook behaviors and documented trust boundaries. Update `docs/specs/architecture.md` only where actual behavior changes require it, plus the relevant milestone walkthrough and tests.

### Files Expected to Change

- `src/server/services/workspaceMatcher.ts`
- `src/server/services/ProjectService.ts`
- `src/server/mcp/toolHelpers.ts`
- `src/server/mcp/createMcpServer.ts`
- `src/server/hooks/hookHandlers.ts`
- `src/server/hooks/cli.ts`
- `plugin/hooks.json` if the supported hook schema permits explicit data-directory expansion
- Relevant tests under `tests/`
- `docs/specs/architecture.md` if warranted and this plan's walkthrough

### Verification

- Add regression coverage for each corrected behavior, including duplicate workspace paths, roots response races/retries, instruction visibility and pagination, memory review cursor handling, project switches, post-checkpoint activity, untrusted text delimiting, and old-Node import ordering.
- Run `npm run typecheck`, `npm run lint`, `npm run lint:md`, `npm run test:fast`, `npm run build`, and `npm run validate:plugin`.
- Report any hook environment assumption that cannot be confirmed against a real Antigravity run; do not claim it was validated without that run.

### Approval Gate

No implementation edits until this plan is approved.

---

## PR #45 Qodo Remediation — Walkthrough

- **Task:** PR 45 Qodo remediation
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Plan:** [PR45_QODO_REMEDIATION.md](./kbg-35-agent-bridge.md)
- **Date:** `2026-12-18`

### Changes

- Workspace matching now raises `ValidationError` when multiple projects claim the same normalized path. `project_list` no longer chooses the first project when several are active and the host workspace cannot be matched.
- Removed the shared `.active-workspace.json` hint. MCP workspace discovery now uses client roots then server cwd; failed roots requests retry, and in-flight responses are serialized and generation-checked.
- Hooks scope task instructions and checkpoints to the active task associated with the conversation. `SessionStart` shows at most three instructions and only marks those as delivered; `PreInvocation` surfaces the rest without a ten-item cap. Review state uses per-project timestamp and ID cursors seeded at `SessionStart`.
- Persisted checkpoint, instruction, and memory text is emitted as JSON inside an explicitly untrusted data block, separate from hook directives.
- The Stop hook compares run activity against its latest checkpoint and prompts again after later activity.
- The hook CLI checks Node support before loading handlers. SQLite is loaded lazily inside the DB opener, so esbuild cannot hoist `node:sqlite` ahead of the version guard. Missing `PLUGIN_DATA` emits `{}` and a stderr diagnostic.
- Updated [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md) and added regression coverage in `tests/mcp/kbg35AgentPluginBridge.test.ts`.

### Verification

| Check | Result |
| :--- | :--- |
| `npm run typecheck` | Pass |
| `npm run lint` | Pass |
| `npm run lint:md` | Pass, 0 issues |
| `npm test` | Pass, 36 files / 201 tests |
| `npm run build` | Pass; hook bundle contains no top-level `node:sqlite` import |
| `npm run validate:plugin` | Pass, strict validation |

Antigravity's [plugin build documentation](https://antigravity.google/docs/build-plugins/) documents `PLUGIN_DATA` for plugin hook commands. No live Antigravity session was available for an end-to-end hook invocation, so that host integration was not independently exercised here.
