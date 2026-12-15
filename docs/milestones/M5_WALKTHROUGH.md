# Milestone 5 Walkthrough — Target 37-Tool MCP Server, Privileged Channel & Packaging

> **Milestone:** `M5` · **Branches:** `feat/m5-1-mcp-server-packaging` (PR #20, `690361a`), `feat/m5-2-acceptance-walkthrough` · **Date:** `2026-12-15`  
> **Plan:** [M5_IMPLEMENTATION_PLAN.md](./M5_IMPLEMENTATION_PLAN.md)

## 1. Summary of Implemented Deliverables (`M5-1` → `M5-2`)

1. **Pre-Entry Governance & Host Reality (`TU-1`, `POD-09`, `POD-11`, PRs #17 & #19):**
   - Verified `["app"]` host-router isolation, `127.0.0.1` loopback `fetch`, and host `_meta["antigravity.google/conversation_id"]` experimentally on `antigravity-client v1.0.0` ([TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md)).
   - Approved **`POD-09` Option A** (unconditional server-side `AuthorizationService` guards + 12 `ui_*` tools isolated via `_meta.ui.visibility: ["app"]`).
   - Approved **`POD-11` Strict Clean Break** (exact 37-tool V2 surface only — zero V1 `--legacy-aliases` or fallback code).

2. **Conversations & Instruction Dispatch Persistence (`M5-1`, PR #20):**
   - Added [conversation.ts](../../src/shared/schemas/conversation.ts) Zod schemas for `Conversation`, `ConversationMessage`, and `InstructionDispatch`.
   - Added migration [0004_m5_conversations_and_instructions.ts](../../src/server/storage/migrations/0004_m5_conversations_and_instructions.ts) (`version: 4`, registered in `ALL_MIGRATIONS`).
   - Added [ConversationRepository.ts](../../src/server/storage/repositories/ConversationRepository.ts) and [ConversationService.ts](../../src/server/services/ConversationService.ts) with `BEGIN IMMEDIATE` transactions, scoped thread posting/reading, and strict `InstructionDispatch` bridge transitions (`queued` → `sending` → `delivered` / `delivery_unknown` / `failed` → `acknowledged`).

3. **Clean 37-Tool MCP Server & Self-Contained Bundle (`M5-1`, PR #20):**
   - Implemented [runtime.ts](../../src/server/mcp/runtime.ts), [createMcpServer.ts](../../src/server/mcp/createMcpServer.ts), [toolHelpers.ts](../../src/server/mcp/toolHelpers.ts), [registerModelTools.ts](../../src/server/mcp/registerModelTools.ts), [registerUiTools.ts](../../src/server/mcp/registerUiTools.ts), and [cli.ts](../../src/server/mcp/cli.ts).
   - Registered **25 model-accessible tools** (`project_*` × 3, `task_*` × 6, `idea_*` × 4, `memory_*` × 4, `timeline_*` × 2, `session_*` × 3, `conversation_*` × 2, `instruction_acknowledge` × 1) wired to `UntrustedAgentPrincipal("mcp_stdio")`.
   - Registered **12 `["app"]`-only UI tools** (`ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`, `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_instruction_queue`, `ui_dispatch_transition`) with `_meta: { ui: { visibility: ["app"] } }` and server-minted human principals inside the handler boundary.
   - Registered the `ui://kanban/app.html` MCP App resource (`text/html;profile=mcp-app`, `_meta.ui.prefersBorder: false`) and `project_open` entrypoints (`aux_pane` and `global`).
   - Configured `esbuild` self-contained bundling (`dist/kanban-mcp.mjs`, `ADR-12`), plugin manifests (`plugin.json`, `mcp_config.json`), and clean V2 agent rules/skills referencing only the 25 model tools.

4. **`InMemoryTransport` Acceptance Suite & Stdio Smoke Test (`M5-2`):**
   - Added [mcpServerAcceptance.test.ts](../../tests/mcp/mcpServerAcceptance.test.ts) covering:
     - Exact 37-tool surface (`25` model + `12` `["app"]`-only), zero V1 legacy aliases, `project_open` metadata, and `ui://kanban/app.html` `resources/list` + `resources/read`.
     - **Full Acceptance `#1`** over `InMemoryTransport`: `task_create` + concurrent `task_update` (checklist toggle + tag append + checklist addition) + server-derived `stageRole` authority on `task_move`.
     - **Full Acceptance `#11`** over MCP: agent `task_move` to `done` rejected with `FORBIDDEN_APPROVAL_REQUIRED`, agent `memory_mutate(correct)` on `approved` governed memory staged as non-approved proposal without mutating the approved record, agent `memory_mutate(deprecate)` rejected with `APPROVAL_REQUIRED`, and explicit human `ui_task_complete` / `ui_memory_review` / `ui_task_delete` verified.
     - End-to-end `ConversationService` + `InstructionDispatch` flow (`conversation_post` → `conversation_read` → `ui_instruction_queue` → `ui_dispatch_transition` → `instruction_acknowledge`).
     - Live `StdioClientTransport` smoke test spawning `node dist/kanban-mcp.mjs --data_dir=<tmp>` and verifying `initialize`, `tools/list` (`37` tools), and `resources/read` (`ui://kanban/app.html`).

---

## 2. Verification Results (`2026-12-15`)

| Check      | Command                | Result                                           |
| :--------- | :--------------------- | :----------------------------------------------- |
| ESLint     | `npm run lint`         | **Passed** (`0` errors)                          |
| Prettier   | `npm run format:check` | **Passed**                                       |
| TypeScript | `npm run typecheck`    | **Passed** (`0` errors)                          |
| Build      | `npm run build`        | **Passed** (`dist/kanban-mcp.mjs` self-contained)|
| Test Suite | `npm test`             | **Passed** (`18/18` test files, `109/109` tests) |

### Acceptance Criteria Traceability (`#1`, `#11`, `POD-09`, `POD-11`, `ADR-12`)

| Criterion / Decision | Verification Evidence                                                                                                              |
| :------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **Acceptance `#1`**  | `tests/mcp/mcpServerAcceptance.test.ts` — concurrent `task_update` (checklist toggle + tag append) and stage authority over MCP    |
| **Acceptance `#11`** | `tests/mcp/mcpServerAcceptance.test.ts` — `task_move(done)` & approved memory mutation guards over `InMemoryTransport`             |
| **`POD-09` Option A**| 12 `ui_*` tools strictly `_meta.ui.visibility: ["app"]`; `AuthorizationService` unconditionally enforces server-side boundaries    |
| **`POD-11` Clean**   | Exact 37 tools verified; zero V1 `kanban_*` aliases registered                                                                     |
| **`ADR-12` Bundle**  | `dist/kanban-mcp.mjs` boots over real `StdioClientTransport` (`initialize` + 37 `tools/list` + `ui://kanban/app.html`)            |

---

## 3. Remaining Open Gates (Tracked Honestly for M6 & Release)

- **`G0-C` (`TU-2` `D5` genuine OS PID reuse):** Still `NOT_TESTED` (only synthetic `D5-2S` verified in M3).
- **`M6` Pre-Entry Gates:** `POD-01` (4-tab shell), `POD-02` (column deletion reassignment UX), and `TU-3` (cross-platform workspace folder picker for `ui_pick_workspace`) remain open before starting M6 React 19 UI implementation.
