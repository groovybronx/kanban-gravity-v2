# Plan — Plugin Cognitive Architecture Reorganization & Identity Alignment

> **Branch:** `feat/plugin-cognitive-architecture` (from `develop`)
> **Date:** 2026-12-20
> **Scope:** `AGENTS.md`, `plugin/rules/AGENTS.md`, `plugin/skills/kanban-gravity-v2/SKILL.md`, `plugin/skills/kanban-gravity-v2/references/mcp-tools.md`, `plugin/skills/kanban-gravity-v2/references/ui-tools.md`, `plugin/README.md`, `src/server/hooks/hookHandlers.ts`, `src/server/mcp/registerModelTools.ts`, `src/server/mcp/createMcpServer.ts`, `tests/mcp/kbg35AgentPluginBridge.test.ts`, `tests/mcp/pluginPackagingAudit.test.ts`.

---

## 1. Problem Statement

Audit of the packaged plugin cognitive layer against Antigravity customization guidelines (`rules` always-on vs `skills` progressive disclosure vs `references/`), `PRD.md`, and the actual MCP server schemas revealed:

1. **Heavy Duplication & Always-On Context Bloat:** `plugin/rules/AGENTS.md` repeated product overview prose, `ContextAssembler` internals, and tool parameter details already present in `SKILL.md`, burning global always-on rules budget on unrelated conversations.
2. **Rigid Linear Workflow Bias:** `AGENTS.md` ("Three-Phase Execution Loop") pushed agents toward a single linear session loop even for targeted actions (read-only status/UI open, idea capture/promotion, standalone memory curation, timeline audit, chat replies).
3. **Incomplete & Drifted Tool Reference (`references/mcp-tools.md`):**
   - Missing enums and strict nested object shapes (`MemoryProvenance`, `addLinks`/`removeLinks`, `idea_promote.tasks[]`, `session_checkpoint` objects, `memory_mutate.op`, `timeline_record` enums, `conversation_*` enums).
   - Wrong `freshness` verdict in `SKILL.md` (`"fresh"` instead of `"valid" | "stale" | "unverified"`).
   - Stale UI tool count (`12` instead of `13`; `ui_project_delete` omitted across plugin docs and `plugin/README.md`).
   - Vague `agentIdentity` and `externalConversationId` guidance instead of one deterministic convention.
4. **Runtime Instruction & Identity Misalignment:**
   - `SessionStart` hook (`hookHandlers.ts`) emitted an unfilled `agentIdentity` placeholder instead of the canonical value.
   - `session_start` (`registerModelTools.ts`) required manual `agentIdentity` even though `agentIdFromExtra(extra)` auto-derives it on all other tools, and used `agent:mcp_stdio` instead of `Antigravity_AI` as the no-conversation fallback.
   - `KANBAN_MCP_SERVER_INSTRUCTIONS` (`createMcpServer.ts`) duplicated `plugin/rules/AGENTS.md` even though Kanban Gravity V2 ships solely as a self-contained Antigravity plugin (`ADR-12`).

---

## 2. Target Architecture

1. **Repo & Global Rules Alignment:**
   - Keep `docs/milestones/` plans and walkthroughs mandatory for project history, while reserving pre-code approval gates for high-impact changes (schema, MCP contract/security, cross-module architecture).
2. **Runtime Alignment (`src/server/`):**
   - `registerModelTools.ts`: Change no-conversation fallback in `agentIdFromExtra` from `"agent:mcp_stdio"` to `"Antigravity_AI"`, and default omitted `agentIdentity` in `session_start` to `agentIdFromExtra(extra)` (backward-compatible).
   - `hookHandlers.ts`: Emit exact canonical `agentIdentity` (`"agent:<conversationId>"` or `"Antigravity_AI"`) and `externalConversationId` in `SessionStart`.
   - `createMcpServer.ts`: Remove `KANBAN_MCP_SERVER_INSTRUCTIONS` and omit `{ instructions }` from `new McpServer(...)` so `plugin/rules/AGENTS.md` is the single always-on instruction layer (synced with `V2_TARGET_ARCHITECTURE.md §6.3`).
3. **Strict 3-Layer Plugin Cognitive Stack (`plugin/`):**
   - `plugin/rules/AGENTS.md` (~25 lines, `< 3.5 KB`): Product purpose & 5 pillars (`PRD.md §1.2–1.3`), always-on activation & routing to `kanban-gravity-v2`, hook reflexes (`SessionStart`, `PreInvocation`, `Stop`), and 4 non-negotiable HITL/stage invariants. Zero workflow lock-in.
   - `plugin/skills/kanban-gravity-v2/SKILL.md`: Trigger-rich frontmatter, `ContextAssembler` + exact `freshness` (`valid | stale | unverified`), Entity & Lifecycle Matrix (`Task`, `Idea`, `Memory`, `SessionCheckpoint`, `TimelineEvent`, `Conversation`), 6 independent/composable situation playbooks, Red Flags, and explicit links to both `references/` files.
   - `plugin/skills/kanban-gravity-v2/references/mcp-tools.md`: Self-contained calling manual for all **25 model tools** — fixed conventions (`agent:<conversationId>` / `Antigravity_AI`, `externalConversationId`, `workspacePath`, `format`, `detail`, `idempotencyKey`), required vs optional parameters, complete enums, strict nested schemas (`MemoryProvenance`, `addLinks`/`removeLinks`, `idea_promote.tasks[]`, `session_checkpoint`), all **7 theme `payload` schemas** inline beside `memory_propose`, compact canonical call examples, and error codes.
   - `plugin/skills/kanban-gravity-v2/references/ui-tools.md`: Dedicated knowledge base for all **13 `["app"]`-only UI tools** (including `ui_project_delete`) and the 4-tab UI map (`Overview | Work | Project Memory | Chat`) so agents can guide humans accurately without ever invoking UI-only tools.
   - `plugin/README.md`: Sync `12 → 13` privileged UI tools.

---

## 3. Verification Plan

- Update `tests/mcp/kbg35AgentPluginBridge.test.ts` (hook output with canonical `agentIdentity`, default `agentIdentity` resolution on `session_start`, omission of duplicate `KANBAN_MCP_SERVER_INSTRUCTIONS`).
- Update `tests/mcp/pluginPackagingAudit.test.ts` (assert `AGENTS.md` size/invariants, `SKILL.md` links to `./references/mcp-tools.md` & `./references/ui-tools.md`, accurate `valid|stale|unverified` freshness docs, all 13 `ui_*` tools in `ui-tools.md`, `Antigravity_AI` convention in `mcp-tools.md`).
- Run `npm run build` (required after `src/` edits so MCP acceptance tests boot fresh `plugin/dist/`), `npm run typecheck`, and `npm run test:fast`.
- Write `docs/milestones/PLUGIN_COGNITIVE_ARCHITECTURE_WALKTHROUGH.md`.
