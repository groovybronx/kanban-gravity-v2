# Milestone 5 Implementation Plan — Target 37-Tool MCP Server, Privileged Channel & Packaging

> **Milestone:** `M5`  
> **Primary Specs:** [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (§6), [V2_ARCHITECTURE_DECISIONS.md](../governance/V2_ARCHITECTURE_DECISIONS.md) (`ADR-08`, `ADR-09`, `ADR-12`)  
> **Date:** `2026-12-15`  
> **Pre-entry Gates:**
>
> - **`TU-1`** ✅ ([TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) — `["app"]` host-router isolation, `127.0.0.1` loopback `fetch`, and host `_meta["antigravity.google/conversation_id"]` confirmed experimentally on `antigravity-client v1.0.0`)
> - **`POD-09`** ✅ (`Option A` approved `2026-12-15` — unconditional `AuthorizationService` server-side guards + 12 `ui_*` tools strictly isolated via `_meta.ui.visibility: ["app"]`)
> - **`POD-11`** ✅ (`Strict Clean Break` approved `2026-12-15` — clean 37-tool surface only, **no `--legacy-aliases`**, **no V1 fallback/compatibility code**)

---

## 1. Objective

Expose the verified M1–M3 domain, memory, continuity, and authorization engine over a clean **37-tool MCP server** (`25` model-accessible tools + `12` `["app"]`-only UI tools), package it as a self-contained `dist/` Antigravity plugin (`ADR-12`), update agent rules/skills, and verify end-to-end behavior over `InMemoryTransport` (including full Acceptance `#1`).

---

## 2. Grouped Delivery Strategy (2 PRs)

### PR M5-1 — 37-Tool MCP Server, Remaining Domain Services, Packaging & Plugin Metadata

1. **Dependencies & Build (`ADR-12`):**
   - Install `@modelcontextprotocol/sdk` (and `esbuild` devDependency for self-contained `dist/` bundling if needed).
   - Ensure `npm run build` produces a self-contained `dist/` MCP server entrypoint runnable by `node` without external workspace `node_modules` resolution issues.
2. **Conversation & Instruction Persistence (for `conversation_*` / `instruction_*` / `ui_instruction_*`):**
   - Add migration `0004_m5_conversations_and_instructions.ts` (`conversations`, `conversation_messages`, `instruction_dispatches`) + Zod schemas + `ConversationService` (clean, strictly typed, `BEGIN IMMEDIATE` transactions).
   - Note: `ui_pick_workspace` in M5 returns a structured headless/unsupported diagnostic or invokes OS picker safely without blocking M6 (`TU-3` remains open for M6 cross-platform UI picker).
3. **Clean 37-Tool MCP Surface (`POD-11` Strict Clean Break — Zero Legacy Aliases):**
   - **25 Model Tools** (`project_*` × 3, `task_*` × 6, `idea_*` × 4, `memory_*` × 4, `timeline_*` × 2, `session_*` / `conversation_*` / `instruction_*` × 6):
     - Wired to `UntrustedAgentPrincipal("mcp_stdio")` — `AuthorizationService` unconditionally blocks `done` transitions, governed memory approvals/overwrites, `ExecutionRun` approvals, hard deletes, and shell actions.
   - **12 UI-Only Tools** (`_meta: { ui: { visibility: ["app"] } }`):
     - `ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`, `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_instruction_queue`, `ui_dispatch_transition`.
     - Registered with `_meta.ui.visibility: ["app"]` (enforced by Antigravity host router per `TU-1`) and server-minted human principal inside the `ui_*` handler boundary.
   - **UI Resource (`ui://kanban/app.html`):**
     - Served as `text/html;profile=mcp-app` (lightweight M5 shell placeholder until React 19 UI lands in M6) and referenced by `project_open` (`aux_pane` + `global` entrypoints).
4. **Plugin Packaging & Agent Rules:**
   - Add `plugin.json`, `mcp_config.json`, and updated V2 `AGENTS.md` / `SKILL.md` referencing only the 25 model tools.

### PR M5-2 — `InMemoryTransport` Acceptance Suite, CI & Walkthrough

1. **`InMemoryTransport` Integration Suite (`tests/mcp/`):**
   - Verify exact 37-tool registration (`25` model + `12` `["app"]`), zero V1 legacy aliases.
   - Verify **Acceptance #1** end-to-end through `InMemoryTransport` (`task_create` + concurrent `task_update` checklist toggle + tag append + stage authority).
   - Verify **Acceptance #11** over MCP (`task_move(done)`, `memory_mutate` on `approved`, etc. rejected with `FORBIDDEN_APPROVAL_REQUIRED`).
   - Verify `ui://kanban/app.html` `resources/read` and `ui_*` tool handlers.
   - Verify `dist/` bundle startup smoke test (`initialize` + `tools/list` over stdio).
2. **Documentation & Governance Sync:**
   - Persist `docs/milestones/M5_WALKTHROUGH.md`.
   - Synchronize `ROADMAP.md` (`M5` → Merged / Complete, `M6` gates clearly listed).

---

## 3. Definition of Done

- [x] `@modelcontextprotocol/sdk` installed and `dist/` self-contained bundle builds cleanly (`ADR-12`).
- [x] All **25** model tools and **12** `["app"]`-only UI tools are registered with strict Zod input validation and structured error mapping (zero legacy aliases).
- [x] `InMemoryTransport` test suite passes, including full **Acceptance #1** and **Acceptance #11**.
- [x] `npm run typecheck`, `npm run build`, `npm test`, and bundle stdio smoke test pass in CI.
- [x] `docs/milestones/M5_WALKTHROUGH.md` and `ROADMAP.md` are updated and merged via PR.
