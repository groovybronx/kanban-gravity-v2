# M5 — MCP Server, Privileged Channel & Packaging

> **Release:** `v2.0.0` | **Date:** `2026-12-15` | **PRs:** `#17`–`#21` (`690361a`) | **Note:** Delivered with 37 tools (25 model + 12 UI); `ui_project_delete` later added in PR `#54` (38 tools)
> **Status:** Delivered (merged into `main` at `v2.0.0`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Milestone:** `M5`  
> **Primary Specs:** [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md) (§6), [V2_ARCHITECTURE_DECISIONS.md](../../decisions/architecture-decisions.md) (`ADR-08`, `ADR-09`, `ADR-12`)  
> **Date:** `2026-12-15`  
> **Pre-entry Gates:**
>
> - **`TU-1`** ✅ ([TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) — `["app"]` host-router isolation, `127.0.0.1` loopback `fetch`, and host `_meta["antigravity.google/conversation_id"]` confirmed experimentally on `antigravity-client v1.0.0`)
> - **`POD-09`** ✅ (`Option A` approved `2026-12-15` — unconditional `AuthorizationService` server-side guards + 12 `ui_*` tools strictly isolated via `_meta.ui.visibility: ["app"]`)
> - **`POD-11`** ✅ (`Strict Clean Break` approved `2026-12-15` — clean 37-tool surface only, **no `--legacy-aliases`**, **no V1 fallback/compatibility code**)

---

### 1. Objective

Expose the verified M1–M3 domain, memory, continuity, and authorization engine over a clean **37-tool MCP server** (`25` model-accessible tools + `12` `["app"]`-only UI tools), package it as a self-contained `dist/` Antigravity plugin (`ADR-12`), update agent rules/skills, and verify end-to-end behavior over `InMemoryTransport` (including full Acceptance `#1`).

---

### 2. Grouped Delivery Strategy (2 PRs)

#### PR M5-1 — 37-Tool MCP Server, Remaining Domain Services, Packaging & Plugin Metadata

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

#### PR M5-2 — `InMemoryTransport` Acceptance Suite, CI & Walkthrough

1. **`InMemoryTransport` Integration Suite (`tests/mcp/`):**
   - Verify exact 37-tool registration (`25` model + `12` `["app"]`), zero V1 legacy aliases.
   - Verify **Acceptance #1** end-to-end through `InMemoryTransport` (`task_create` + concurrent `task_update` checklist toggle + tag append + stage authority).
   - Verify **Acceptance #11** over MCP (`task_move(done)`, `memory_mutate` on `approved`, etc. rejected with `FORBIDDEN_APPROVAL_REQUIRED`).
   - Verify `ui://kanban/app.html` `resources/read` and `ui_*` tool handlers.
   - Verify `dist/` bundle startup smoke test (`initialize` + `tools/list` over stdio).
2. **Documentation & Governance Sync:**
   - Persist `docs/history/V2.0_BASELINE.md`.
   - Synchronize `ROADMAP.md` (`M5` → Merged / Complete, `M6` gates clearly listed).

---

### 3. Definition of Done

- [x] `@modelcontextprotocol/sdk` installed and `dist/` self-contained bundle builds cleanly (`ADR-12`).
- [x] All **25** model tools and **12** `["app"]`-only UI tools are registered with strict Zod input validation and structured error mapping (zero legacy aliases).
- [x] `InMemoryTransport` test suite passes, including full **Acceptance #1** and **Acceptance #11**.
- [x] `npm run typecheck`, `npm run build`, `npm test`, and bundle stdio smoke test pass in CI.
- [x] `docs/history/V2.0_BASELINE.md` and `ROADMAP.md` are updated and merged via PR.

---

## Walkthrough

> **Milestone:** `M5` · **Branches:** `feat/m5-1-mcp-server-packaging` (PR #20, `690361a`), `feat/m5-2-acceptance-walkthrough` · **Date:** `2026-12-15`  
> **Plan:** [V2.0_BASELINE.md](../TIMELINE.md)

### 1. Summary of Implemented Deliverables (`M5-1` → `M5-2`)

1. **Pre-Entry Governance & Host Reality (`TU-1`, `POD-09`, `POD-11`, PRs #17 & #19):**
   - Verified `["app"]` host-router isolation, `127.0.0.1` loopback `fetch`, and host `_meta["antigravity.google/conversation_id"]` experimentally on `antigravity-client v1.0.0` ([TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md)).
   - Approved **`POD-09` Option A** (unconditional server-side `AuthorizationService` guards + 12 `ui_*` tools isolated via `_meta.ui.visibility: ["app"]`).
   - Approved **`POD-11` Strict Clean Break** (exact 37-tool V2 surface only — zero V1 `--legacy-aliases` or fallback code).

2. **Conversations & Instruction Dispatch Persistence (`M5-1`, PR #20):**
   - Added [conversation.ts](../../../src/shared/schemas/conversation.ts) Zod schemas for `Conversation`, `ConversationMessage`, and `InstructionDispatch`.
   - Added migration [0004_m5_conversations_and_instructions.ts](../../../src/server/storage/migrations/0004_m5_conversations_and_instructions.ts) (`version: 4`, registered in `ALL_MIGRATIONS`).
   - Added [ConversationRepository.ts](../../../src/server/storage/repositories/ConversationRepository.ts) and [ConversationService.ts](../../../src/server/services/ConversationService.ts) with `BEGIN IMMEDIATE` transactions, scoped thread posting/reading, and strict `InstructionDispatch` bridge transitions (`queued` → `sending` → `delivered` / `delivery_unknown` / `failed` → `acknowledged`).

3. **Clean 37-Tool MCP Server & Self-Contained Bundle (`M5-1`, PR #20):**
   - Implemented [runtime.ts](../../../src/server/mcp/runtime.ts), [createMcpServer.ts](../../../src/server/mcp/createMcpServer.ts), [toolHelpers.ts](../../../src/server/mcp/toolHelpers.ts), [registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [registerUiTools.ts](../../../src/server/mcp/registerUiTools.ts), and [cli.ts](../../../src/server/mcp/cli.ts).
   - Registered **25 model-accessible tools** (`project_*` × 3, `task_*` × 6, `idea_*` × 4, `memory_*` × 4, `timeline_*` × 2, `session_*` × 3, `conversation_*` × 2, `instruction_acknowledge` × 1) wired to `UntrustedAgentPrincipal("mcp_stdio")`.
   - Registered **12 `["app"]`-only UI tools** (`ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`, `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_instruction_queue`, `ui_dispatch_transition`) with `_meta: { ui: { visibility: ["app"] } }` and server-minted human principals inside the handler boundary.
   - Registered the `ui://kanban/app.html` MCP App resource (`text/html;profile=mcp-app`, `_meta.ui.prefersBorder: false`) and `project_open` entrypoints (`aux_pane` and `global`).
   - Configured `esbuild` self-contained bundling (`dist/kanban-mcp.mjs`, `ADR-12`), plugin manifests (`plugin.json`, `mcp_config.json`), and clean V2 agent rules/skills referencing only the 25 model tools.

4. **`InMemoryTransport` Acceptance Suite & Stdio Smoke Test (`M5-2`):**
   - Added [mcpServerAcceptance.test.ts](../../../tests/mcp/mcpServerAcceptance.test.ts) covering:
     - Exact 37-tool surface (`25` model + `12` `["app"]`-only), zero V1 legacy aliases, `project_open` metadata, and `ui://kanban/app.html` `resources/list` + `resources/read`.
     - **Full Acceptance `#1`** over `InMemoryTransport`: `task_create` + concurrent `task_update` (checklist toggle + tag append + checklist addition) + server-derived `stageRole` authority on `task_move`.
     - **Full Acceptance `#11`** over MCP: agent `task_move` to `done` rejected with `FORBIDDEN_APPROVAL_REQUIRED`, agent `memory_mutate(correct)` on `approved` governed memory staged as non-approved proposal without mutating the approved record, agent `memory_mutate(deprecate)` rejected with `APPROVAL_REQUIRED`, and explicit human `ui_task_complete` / `ui_memory_review` / `ui_task_delete` verified.
     - End-to-end `ConversationService` + `InstructionDispatch` flow (`conversation_post` → `conversation_read` → `ui_instruction_queue` → `ui_dispatch_transition` → `instruction_acknowledge`).
     - Live `StdioClientTransport` smoke test spawning `node dist/kanban-mcp.mjs --data_dir=<tmp>` and verifying `initialize`, `tools/list` (`37` tools), and `resources/read` (`ui://kanban/app.html`).

---

### 2. Verification Results (`2026-12-15`)

| Check | Command | Result |
| :--------- | :--------------------- | :----------------------------------------------- |
| ESLint | `npm run lint` | **Passed** (`0` errors) |
| Prettier | `npm run format:check` | **Passed** |
| TypeScript | `npm run typecheck` | **Passed** (`0` errors) |
| Build | `npm run build` | **Passed** (`dist/kanban-mcp.mjs` self-contained) |
| Test Suite | `npm test` | **Passed** (`18/18` test files, `109/109` tests) |

#### Acceptance Criteria Traceability (`#1`, `#11`, `POD-09`, `POD-11`, `ADR-12`)

| Criterion / Decision | Verification Evidence |
| :------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **Acceptance `#1`** | `tests/mcp/mcpServerAcceptance.test.ts` — concurrent `task_update` (checklist toggle + tag append) and stage authority over MCP |
| **Acceptance `#11`** | `tests/mcp/mcpServerAcceptance.test.ts` — `task_move(done)` & approved memory mutation guards over `InMemoryTransport` |
| **`POD-09` Option A** | 12 `ui_*` tools strictly `_meta.ui.visibility: ["app"]`; `AuthorizationService` unconditionally enforces server-side boundaries |
| **`POD-11` Clean** | Exact 37 tools verified; zero V1 `kanban_*` aliases registered |
| **`ADR-12` Bundle** | `dist/kanban-mcp.mjs` boots over real `StdioClientTransport` (`initialize` + 37 `tools/list` + `ui://kanban/app.html`) |

---

### 3. Remaining Open Gates (Tracked Honestly for M6 & Release)

- **`G0-C` (`TU-2` `D5` genuine OS PID reuse):** Still `NOT_TESTED` (only synthetic `D5-2S` verified in M3).
- **`M6` Pre-Entry Gates:** `POD-01` (4-tab shell), `POD-02` (column deletion reassignment UX), and `TU-3` (cross-platform workspace folder picker for `ui_pick_workspace`) remain open before starting M6 React 19 UI implementation.
