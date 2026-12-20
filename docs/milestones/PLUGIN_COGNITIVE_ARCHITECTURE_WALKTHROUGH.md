# Walkthrough — Plugin Cognitive Architecture Reorganization & Identity Alignment

> **Branch:** `feat/plugin-cognitive-architecture` (from `develop`)
> **Date:** 2026-12-20
> **Plan:** [PLUGIN_COGNITIVE_ARCHITECTURE_PLAN.md](./PLUGIN_COGNITIVE_ARCHITECTURE_PLAN.md)

---

## 1. Summary of Changes

### A. Agent Rules Posture Alignment

- **[AGENTS.md](../../AGENTS.md):** Kept mandatory `docs/milestones/` plans and walkthroughs for auditable project history while reserving the pre-code approval gate for high-impact changes (SQLite schema/migrations, MCP contract/security, cross-module architecture).

### B. Runtime Identity & Instruction Alignment (`src/server/`)

- **[src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts):**
  - Updated `agentIdFromExtra` no-conversation fallback from `"agent:mcp_stdio"` to `"Antigravity_AI"`.
  - Made `agentIdentity` optional on `session_start`, defaulting deterministically to `agent:<externalConversationId>` (when `externalConversationId` is provided) or `agentIdFromExtra(extra)` (`agent:<hostConversationId>` or `"Antigravity_AI"`). Fully backward-compatible with explicit callers.
- **[src/server/hooks/hookHandlers.ts](../../src/server/hooks/hookHandlers.ts):**
  - Updated `SessionStart` hook notice to emit copy-pasteable canonical values (`agentIdentity: "agent:<conversationId>", externalConversationId: "<conversationId>"`, or `agentIdentity: "Antigravity_AI"` when no conversation ID is present) instead of an unfilled placeholder.
- **[src/server/mcp/createMcpServer.ts](../../src/server/mcp/createMcpServer.ts):**
  - Removed `KANBAN_MCP_SERVER_INSTRUCTIONS` and `{ instructions }` from `new McpServer(...)` so `plugin/rules/AGENTS.md` is the single always-on instruction layer inside the self-contained Antigravity plugin (`ADR-12`). Synced [V2_TARGET_ARCHITECTURE.md §6.3](../../docs/specs/V2_TARGET_ARCHITECTURE.md#63-autonomous-agent---plugin-bridge-kbg-35) and reconciled stale `12 / 37` body counts to `13 / 38` (`ui_project_delete`, PR #54).

### C. Packaged Plugin Cognitive Layer (`plugin/`) & PRD Sync

- **[plugin/rules/AGENTS.md](../../plugin/rules/AGENTS.md):** Restored concise product purpose & 5-pillar framing (`PRD.md §1.2–1.3`), clean activation & `kanban-gravity-v2` skill routing, 3 hook reflexes (`SessionStart`, `PreInvocation`, `Stop`), and 4 non-negotiable HITL/stage invariants (no frontmatter, under the `3,500`-byte audit cap).
- **[plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md):** Rewritten with trigger-rich frontmatter, Entity & Lifecycle Decision Matrix (`Task`, `Idea`, Governed & Operational `Memory`, `SessionCheckpoint`, `TimelineEvent`, `Conversation`), `ContextAssembler` priority order, exact `freshness` handling (`valid | stale | unverified` — fixing the prior `"fresh"` bug), 6 modular situation playbooks, Red Flags, and explicit links to both reference files.
- **[plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md):** Self-contained calling contract for all **25 model tools**: mandatory identity conventions (`agent:<conversationId>` / `Antigravity_AI`, `externalConversationId`, `workspacePath`, `format`, `detail`, `idempotencyKey`), required vs optional args, complete enums, strict nested schemas (`MemoryProvenance`, `addLinks`/`removeLinks`, `idea_promote.tasks[]`, `session_checkpoint` objects), all **7 built-in theme `payload` schemas** inline next to `memory_propose`, canonical JSON examples, and error codes.
- **[plugin/skills/kanban-gravity-v2/references/ui-tools.md](../../plugin/skills/kanban-gravity-v2/references/ui-tools.md):** New dedicated knowledge base for all **13 `["app"]`-only `ui_*` tools** (including `ui_project_delete`) and the 4-tab MCP App UI map (`Overview | Work | Project Memory | Chat`) so agents can guide humans accurately without ever invoking UI-only tools.
- **[plugin/README.md](../../plugin/README.md) & [PRD.md](../../PRD.md):** Synced `12 → 13` `["app"]`-only UI tools and updated PRD §2.2 to reflect the 3-layer cognitive stack.

### D. Automated Tests (`tests/mcp/`)

- **[tests/mcp/kbg35AgentPluginBridge.test.ts](../../tests/mcp/kbg35AgentPluginBridge.test.ts):** Verified `SessionStart` canonical `agentIdentity` / `externalConversationId` emission (with and without `conversationId`) and deterministic `session_start` `agentIdentity` defaulting (`Antigravity_AI` and `agent:<externalConversationId>`).
- **[tests/mcp/pluginPackagingAudit.test.ts](../../tests/mcp/pluginPackagingAudit.test.ts):** Verified `plugin/rules/AGENTS.md` size cap (`< 3,500` B), `SKILL.md` links to both `./references/mcp-tools.md` and `./references/ui-tools.md`, `valid | stale | unverified` freshness docs (no `"fresh"`), `Antigravity_AI` + `MemoryProvenance` in `mcp-tools.md`, all 13 `ui_*` tools in `ui-tools.md`, and `13` UI tools in `plugin/README.md`.

---

## 2. Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Production build (`ui` + `server` + `hooks`) | `npm run build` | Passed (`plugin/dist/ui/index.html`, `kanban-server.mjs`, `kanban-mcp.mjs`, `kanban-hook.mjs`) |
| Strict TypeScript check | `npm run typecheck` | Passed (0 errors) |
| Fast Vitest suite | `npm run test:fast` | Passed — **35 test files / 210 tests passed** |
