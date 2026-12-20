# M6 — React 19 UI, End-to-End Integration & Release

> **Release:** `v2.0.0` | **Date:** `2026-12-15` | **PRs:** `#22`–`#29` | **Migration:** `0005`
> **Status:** Delivered (merged into `main` at `v2.0.0`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Milestone:** M6 — React 19 UI & End-to-End Verification  
> **Baseline Commit:** `97e8c68` (`main` after PR #22)  
> **Status:** Approved Implementation Plan (`2026-12-15`)  
> **Pre-Entry Gates:** `POD-01` ✅ (`Option A`), `POD-02` ✅ (`Option A`), `POD-07` ✅ (V2.0 built-in themes only), `TU-1` ✅ (`2026-12-15`), `TU-3` ✅ (`darwin` verified; `linux`/`win32` contract-verified), Visual Baseline [DESIGN.md](../../../DESIGN.md) ✅

---

### 1. Mission & Non-Negotiable Invariants

Deliver the production React 19 UI for Kanban Gravity V2 embedded in the Antigravity MCP App host (`ui://kanban/app.html`), connected strictly to the existing 37-tool MCP server (`25` model + `12` `["app"]`-only) and styled according to [DESIGN.md](../../../DESIGN.md).

#### Authoritative Sources of Truth

- **Governance & Execution:** [AGENTS.md](../../../AGENTS.md), [ROADMAP.md](../../../ROADMAP.md), [DESIGN.md](../../../DESIGN.md)
- **Specs:** [V2_PRODUCT_SPEC.md](../../archive/pre-v2-product-spec.md), [V2_DOMAIN_MODEL.md](../../specs/domain-model.md), [V2_MEMORY_SPEC.md](../../specs/memory-engine.md), [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md)
- **Decisions & Probes:** [V2_PRODUCT_OWNER_DECISIONS.md](../../decisions/product-decisions.md), [V2_ARCHITECTURE_DECISIONS.md](../../decisions/architecture-decisions.md), [V2_OPEN_QUESTIONS.md](../../decisions/open-questions.md), [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md), [TU-3_WORKSPACE_PICKER_REPORT.md](../../../experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md)

#### Architectural Invariants

1. **Backend Ownership:** React is strictly a presentation and interaction layer. Validation, persistence, authorization, and transactions remain server-side in SQLite + domain services.
2. **Exact 37-Tool MCP Surface (`POD-11`):** Preserve the exact 37 registered tool names (`25` model + `12` `["app"]`-only). Zero V1 compatibility aliases, zero direct SQLite writes from UI, zero new standalone tool names unless explicitly authorized.
3. **Human Authorization Boundary (`POD-09` / `TU-1`):** All 12 privileged tools retain `_meta.ui.visibility: ["app"]` and server-side `AuthorizationService` guards. Never embed secrets or auth tokens in HTML/JS bundles or browser storage.
4. **Domain Integrity:** `Task.columnId` + `WorkflowColumn.role` remain authoritative; `ExecutionRun.status` stays decoupled from business stage; only authorized human actions complete tasks to `done`; Ideas remain separate from Board lanes and retain identity on promotion; `MemoryRevision` is immutable; Timeline is append-only and free of chat noise.
5. **Self-Contained Packaging (`ADR-12`):** The UI builds to a single-file bundle served via `ui://kanban/app.html` (`mimeType: "text/html;profile=mcp-app"`), loaded relative to `import.meta.url` (never `process.cwd()`), with zero external workspace `node_modules` dependency at runtime.
6. **Strict Typing & Error Discipline:** Zero `any` in TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`), no silent fallbacks, all errors surfaced with actionable context.

---

### 2. Baseline Audit Summary (`97e8c68`)

Auditing `97e8c68` identified six concrete readiness gaps that must be closed cleanly before/during UI construction:

| # | Area | Finding at `97e8c68` | Resolution Strategy |
| :- | :--- | :--- | :--- |
| **1** | **Memory Revisions & Governance (`#10`)** | `memory_query` in [registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts) omits `entryId` & `includeObserved` (blocking `MemoryRetrievalService` Tier-3 `revisions` loading); `ui_memory_review` omits `deprecate`, `replacesEntryId`, and `mergedPayload`. | Enrich `memory_query` & `ui_memory_review` schemas/handlers in **`M6-0`**. |
| **2** | **Chat Threads & Recovery** | No tool lists project `Conversation` threads; `conversation_post` hardcodes `authorType: "agent"`; no read path returns `InstructionDispatch` history (including `failed`/`delivery_unknown`) without creating a `ContextSnapshot`; `ui_dispatch_transition` does not permit `delivery_unknown → acknowledged`. | Enrich `conversation_read`, `conversation_post` / `ui_instruction_queue`, and `ui_dispatch_transition` in **`M6-0`**. |
| **3** | **Live Sync (`TU-1` / `Alt-2`)** | `notifications/resources/updated` is unverified in WebView; `projects` table and `project_open`/`project_list` lack a monotonic `projectRevision` counter. | Add migration `0005` (`project_revision` on `projects`) + expose in `project_open`/`project_list` in **`M6-0`**; poll/focus-refresh in **`M6-1`**. |
| **4** | **Overview, Work & Search Wiring** | `project_open` omits `gitSnapshot` and attention counts/runs; `task_get` omits `latestCheckpoint`; `task_search`, `idea_search`, `timeline_query`, and `idea_update` drop declared filter/status args; `ui_workflow_save_columns` is non-atomic; `ui_project_archive` blocks `archived: false`. | Wire declared filters/fields, make column saves atomic, and allow project restore in **`M6-0`**. |
| **5** | **Workspace Picker (`TU-3`)** | `ui_pick_workspace` in [registerUiTools.ts](../../../src/server/mcp/registerUiTools.ts) is still a stub (`pending_tu3_m6_picker`), and `ProjectService` does not yet validate `workspacePath` with `validateWorkspaceDirectory()`. | Implement cross-platform adapter (`osascript` `(-128)`, Linux/Windows contracts, headless fallback) + server path validation in **`M6-0`**. |
| **6** | **UI Toolchain & Host Modes** | `package.json` has zero frontend/UI test deps; `tsconfig.json` is Node-only; `runtime.getUiHtml()` returns a static M5 placeholder; `TU-1` confirmed `app.sendMessage()` is absent in `global` sidebar mode (available in `aux_pane`). | Add React 19 / Vite / `vite-plugin-singlefile` / `ext-apps` / Testing Library + `tsconfig.ui.json` + `import.meta.url` HTML loader + `aux_pane`/`global` host adapter in **`M6-1`**. |

---

### 3. Delivery Strategy (5 Incremental PRs)

Every workstream ships on its own branch from `main`, with focused tests and green CI (`lint`, `format:check`, `typecheck`, `build`, `test`). Never commit directly to `main`.

| PR / Stream | Branch | Scope | Primary Verification |
| :--- | :--- | :--- | :--- |
| **`M6-0`** | `feat/m6-0-backend-ui-readiness` | Enrich existing 37-tool wiring, migration `0005` (`project_revision`), atomic `ui_workflow_save_columns`, `TU-3` `ui_pick_workspace` server adapter | `InMemoryTransport` & service tests (`vitest run`) |
| **`M6-1`** | `feat/m6-1-ui-foundation` | React 19 + Vite singlefile setup, `tsconfig.ui.json`, `DESIGN.md` tokens, MCP App `ext-apps` adapter, 4-tab shell, `⌘K` / `+ New` modals, `projectRevision` sync, **Antigravity live smoke test** | `jsdom` + Testing Library + Vite build + live host check |
| **`M6-2`** | `feat/m6-2-overview-work` | `Overview` (Health, Attention Queue, Contextual Timeline) + `Work` (Board `Lanes`/`List`, drag/keyboard move, `POD-02` Column Deletion modal, Task/Idea Drawers, Ideas Library) | Component + mocked MCP integration tests |
| **`M6-3`** | `feat/m6-3-memory-chat` | `Project Memory` (7 themes, Entry Inspector, Revision Diffs, Governance & Conflict Queue, FTS5 search) + `Chat` (General & scoped threads, `InstructionDispatch`, `Resend`/`Mark Acknowledged` recovery) | Component + **Acceptance #10** end-to-end verification |
| **`M6-4`** | `feat/m6-4-integration-release` | Workspace Picker UI + headless fallback, security/authorization UI tests, full M1–M6 regression, production bundle check, governance/doc reconciliation & [V2.0_BASELINE.md](../TIMELINE.md) | Full CI, security assertions, bundle audit, docs sync |

---

### 4. Detailed Workstream Breakdown

#### `M6-0` — Backend UI-Readiness & `TU-3` Picker Implementation

- **Migration `0005`:** Add `project_revision INTEGER NOT NULL DEFAULT 1` to `projects`; bump revision atomically on project/workflow/task/idea/memory/conversation/instruction mutations; return `projectRevision` in `project_open` and `project_list`.
- **Overview & Work Wiring:**
  - `project_open`: include `gitSnapshot` (via `GitService`) and compact `attention` summary (blocked tasks, awaiting-review runs, proposed memory, open conflicts, `delivery_unknown`/failed instructions).
  - `task_get`: include `latestCheckpoint` (`SessionCheckpointRepository.findLatestByTask`) and `gitLinks`.
  - Wire declared query/filter params in `task_search`, `idea_search`, `timeline_query`, and `status` in `idea_update`.
  - Wrap `ui_workflow_save_columns` in a single atomic transaction (`POD-02` reassignment + `ROLE_CHANGE_CONFIRMATION_REQUIRED`).
  - Support `archived: false` restoration in `ui_project_archive` and `settings` patching in `ui_project_update`.
- **Memory Wiring:**
  - Add `entryId`, `includeObserved`, `tags`, `offset`, `includeConflicts` to `memory_query` so Tier-3 `revisions` and open conflicts load cleanly.
  - Extend `ui_memory_review` with `deprecate`, `replacesEntryId`, and `mergedPayload` (already supported by `MemoryService.review()`).
- **Chat & Dispatch Wiring:**
  - Extend `conversation_read` to support listing project threads (`listThreads: true`) and returning `instructions` (`InstructionDispatch` rows, including `failed` and `delivery_unknown`).
  - Support human-authored messages from the UI (`ui_instruction_queue` / human message path) and allow `delivery_unknown → acknowledged` (`Mark Acknowledged`) on `ui_dispatch_transition`.
- **`TU-3` `ui_pick_workspace` Adapter:**
  - Implement [src/server/runtime/workspacePicker.ts](../../../src/server/runtime/) using the verified `TU-3` contract (`darwin` `osascript` + `(-128)` locale-safe cancel, `linux` `zenity`/`kdialog` contract, `win32` PowerShell contract, headless/SSH/CI/`ENOENT` → `{ fallbackRequired: true, path: null, reason }`, plus `validateWorkspaceDirectory()` enforced on `ProjectService`).
- **Exit Criteria:** Exact 37-tool surface preserved; all new/updated contracts covered by `InMemoryTransport` tests; existing 109 M1–M5 tests remain green.

#### `M6-1` — React 19 Foundation, Design System & MCP App Shell

- **Dependencies to Add (Approved Stack):**
  - Runtime/build: `react`, `react-dom`, `@modelcontextprotocol/ext-apps`
  - Dev/build/test: `@types/react`, `@types/react-dom`, `vite`, `@vitejs/plugin-react`, `vite-plugin-singlefile`, `jsdom`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`
- **Build & TypeScript Config:**
  - Add `tsconfig.ui.json` (`jsx: "react-jsx"`, `lib: ["ES2023", "DOM", "DOM.Iterable"]`, strict mode, zero `any`) while keeping `tsconfig.json` / `tsconfig.build.json` Node-strict for server code.
  - Add `vite.config.ts` emitting a self-contained single-file HTML artifact (`dist/ui/app.html`) via `vite-plugin-singlefile`.
  - Update `package.json` `build` script to run `build:ui` before `build:server`, and update `runtime.ts` `getUiHtml()` to load `dist/ui/app.html` resolved via `import.meta.url` (with explicit fallback error/stub in unbuilt unit tests).
  - Configure `vitest.config.ts` so server tests run in `node` and `tests/ui/**/*.test.tsx` run in `jsdom`.
- **Frontend Architecture (`src/ui/`):**
  - `src/ui/styles/tokens.css` & `base.css`: exact CSS custom properties and atmospheric dark-glass surfaces from [DESIGN.md](../../../DESIGN.md).
  - `src/ui/services/mcpClient.ts`: typed `ext-apps` JSON-RPC bridge (`callServerTool`, host context detection, graceful handling of `aux_pane` vs `global` sidebar mode where `sendMessage` is absent, structured `KanbanError` surfacing).
  - `src/ui/hooks/useProjectSync.ts`: `Alt-2` scoped invalidation + lightweight `projectRevision` polling / window-focus refresh.
  - `src/ui/app/AppShell.tsx`: Header, project/supervision selector, 4-tab navigation (`Overview | Work | Project Memory | Chat`), responsive `420px` side-pane layout, loading/error/empty states, toast notifications, plus Global Search (`⌘K`) and Quick Capture (`+ New`) modal shells.
- **Exit Criteria:** Single-file bundle builds cleanly, `ui://kanban/app.html` serves the React 19 app, initial `jsdom` tests pass, and **live smoke test inside Antigravity** confirms iframe boot and `["app"]` tool call.

#### `M6-2` — Overview & Work (Board, Ideas, Drawers, `POD-02`)

- **`Overview`:**
  - Blue-to-teal telemetry card (workflow progress by role + workspace/Git status).
  - Left-accent (`3px`) **Attention Queue** (blocked tasks, awaiting-review runs, proposed memory, open conflicts, failed/`delivery_unknown` instructions) with deep-links to target entities.
  - Contextual **Project Timeline** (filterable by significance/category/actor, cursor-paginated, zero chat noise).
- **`Work`:**
  - Sub-view switch: **Board (`Lanes` / `List`)** and **Ideas (`Captured` / `Exploring` / `Promoted` / `Archived`)**.
  - Board: task CRUD, drag-and-drop + `← / →` keyboard moves, WIP telemetry warnings (non-blocking), blocker/priority badges, human-only completion via `ui_task_complete`.
  - **Column Management (`POD-02` & `POD-03`):** add/rename/reorder columns, explicit confirmation on role change, and **`POD-02` Column Deletion & Reassignment Modal** (mandatory `reassignToColumnId` when active tasks > 0; guided fallback preserving `legacyColumnTitle`/`legacyColumnRole` for archived-only columns).
  - **Task / Idea Detail Drawer:** tabbed inspector (`Details`, `Links & Git`, `History & Agent` with secondary `ExecutionRun`/`SessionCheckpoint` controls and `ui_run_approve` / `ui_run_shell_action`).
  - **Ideas Library:** create/edit/explore/archive/restore + one-click `idea_promote` preserving Idea identity and links.

#### `M6-3` — Project Memory & Chat

- **`Project Memory`:**
  - **Theme Explorer:** dynamically loaded from `memory_list_themes` (7 built-in themes; custom theme editor deferred to V2.1 per `POD-07`).
  - **Memory Entry Inspector:** reliability badges (`Observed`, `Verified`, `Approved`), canonical key, structured payload, provenance/evidence paths, linked entities, and **immutable `MemoryRevision` diff viewer** (`before` / `after`).
  - **Approval & Contradiction Queue:** human approve/reject/deprecate/conflict-resolution strictly via `ui_memory_review`.
  - **FTS5 Search:** backed by `memory_query` (and wired into `⌘K` Global Search alongside tasks, ideas, and timeline).
- **`Chat`:**
  - Thread list (`Project General` + Task/Idea-scoped threads) + message history + human composer.
  - **Instruction Dispatch & Recovery:** display dispatch status (`pending`, `sending`, `delivered`, `acknowledged`, `delivery_unknown`, `failed`) with explicit human `Resend` (`allowResendUnknown: true`) and `Mark Acknowledged` controls — never auto-resending `delivery_unknown`.
- **Acceptance #10 Verification:** Automated test proving end-to-end Memory review/diff/approval + Chat recovery flows through MCP.

#### `M6-4` — Workspace Picker UI, Security/Regression & Release

- **Workspace Picker UI (`TU-3`):** Wire `ui_pick_workspace` in Project Creation / Settings; handle `{ cancelled: true }` silently without error; render validated manual path input automatically when `{ fallbackRequired: true, reason }` is returned. Keep reporting honest (`darwin` empirically verified; `linux`/`win32` contract-verified).
- **Security & Regression Suite:**
  - Automated tests verifying model tools cannot bypass human authorization, `["app"]` visibility metadata stays intact on all 12 UI tools, unauthorized completion/self-approval is rejected, and zero secrets appear in `dist/ui/app.html` or `dist/kanban-mcp.mjs`.
  - Full M1–M6 test suite + `typecheck` + `lint` + `format:check` + production `build`.
- **Documentation & Governance Reconciliation:**
  - Write [V2.0_BASELINE.md](../TIMELINE.md) with empirical evidence.
  - Reconcile stale pre-approval headers in [V2_ARCHITECTURE_DECISIONS.md](../../decisions/architecture-decisions.md) (including adding `ADR-11`/`ADR-12` detail sections) and [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md) (`kanban-v2.db` filename, tool contract alignment, `fts_work` note).
  - Update [ROADMAP.md](../../../ROADMAP.md) (leaving M3 `D5` genuine OS PID-reuse honestly marked open/separate).

---

### 5. Definition of Done

- [ ] All 5 PRs (`M6-0` → `M6-4`) merged via reviewed Pull Requests (no direct commits to `main`) — `M6-0`–`M6-3` merged (PRs `#24`–`#28`); `M6-4` ready for PR review.
- [x] All 4 primary navigation spaces (`Overview | Work | Project Memory | Chat`), `⌘K` Search, `+ New` Capture, `POD-02` Column Deletion modal, and `TU-3` Workspace Picker fallback are implemented and verified.
- [x] Exact 37-tool MCP contract (`25` model + `12` `["app"]`-only) and all domain/authorization invariants preserved.
- [x] Single-file UI bundle (`dist/ui/index.html`) loads via `ui://kanban/app.html` inside Antigravity with zero external runtime `node_modules`.
- [x] `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build`, and `npm test` (M1–M6 + Acceptance `#10` + security/bundle audit: `29/29` files, `162/162` tests) all pass.
- [x] `V2.0_BASELINE.md`, `ROADMAP.md`, and governance docs reconciled with honest evidence.

---

## Walkthrough

> **Milestone:** `M6` (`M6-0` → `M6-4`)  
> **Date:** `2026-12-15`  
> **Status:** **Complete (`M6-0`–`M6-3` merged on `main`; `M6-4` verified on `feat/m6-4-integration-release`)**  
> **Plan:** [V2.0_BASELINE.md](../TIMELINE.md)

---

### 1. Delivered Workstreams (`M6-0` → `M6-4`)

| Stream | Branch / PR | Summary of Delivered Capabilities |
| :------- | :----------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`M6-0`** | `feat/m6-0-backend-ui-readiness` (PR `#24`) | Migration `0005` (`project_revision`), enriched `project_open` (`gitSnapshot` + `attention`), `task_get` (`latestCheckpoint` + `gitLinks`), atomic `ui_workflow_save_columns`, `TU-3` `ui_pick_workspace` adapter |
| **`M6-1`** | `feat/m6-1-ui-foundation` (PR `#25`) | React 19 + Vite single-file build (`dist/ui/index.html` served at `ui://kanban/app.html`), `tsconfig.ui.json`, [DESIGN.md](../../../DESIGN.md) tokens, `ext-apps` `McpToolCaller`, `useProjectSync`, 4-tab `AppShell`, `⌘K` & `+ New` |
| **`M6-2`** | `feat/m6-2-overview-work` (PR `#26`) | `Overview` (telemetry, attention queue, contextual cursor-paginated timeline), `Work` (Board `Lanes`/`List`, drag/keyboard moves, `POD-02` Column Deletion/Reassignment modal, Task/Idea drawers, Ideas Library) |
| **`M6-3`** | `feat/m6-3-memory-chat` (PRs `#27`, `#28`) | `Project Memory` (7 built-in themes, entry inspector, immutable `MemoryRevision` diff viewer, governance/conflict queue via `ui_memory_review`, FTS5 search), `Chat` (`InstructionDispatch`, `Resend` / `Mark Acknowledged` recovery), **Acceptance `#10`** |
| **`M6-4`** | `feat/m6-4-integration-release` _(this PR)_ | `ProjectModal` (`Create Project` & `Project Settings`) wired to `TU-3` `ui_pick_workspace` with silent cancel and automatic manual path fallback, security/authorization & production bundle audit, governance/doc reconciliation |

---

### 2. M6-4 Key Implementations

#### 2.1 Cross-Platform Workspace Picker UI (`TU-3`)

- Added [src/ui/components/ProjectModal.tsx](../../../src/ui/components/ProjectModal.tsx) supporting both **`create`** (`ui_project_create`) and **`settings`** (`ui_project_update`) modes, wired into [src/ui/app/AppShell.tsx](../../../src/ui/app/AppShell.tsx) (`+ Project`, `Settings`, and empty-state `Create Project`).
- Invokes `ui_pick_workspace` on `"Browse Folder..."` and enforces the verified `TU-3` contract:
  - `{ cancelled: true }`: handled **silently** with zero error/toast and preserves the existing workspace path.
  - `{ fallbackRequired: true, path: null, reason }`: automatically reveals and focuses the manual `Workspace Path` input with a contextual status notice explaining the fallback reason (`ci_environment`, `ssh_remote_session`, `no_display_server`, `picker_binary_not_found`, etc.).
  - `{ path }`: updates the workspace directory directly.
  - Server-side `validateWorkspaceDirectory()` rejections (`INVALID_INPUT` / `PATH_NOT_FOUND` / `PATH_NOT_DIRECTORY`) are surfaced inline via `role="alert"` without closing the modal.
- **Honest Platform Coverage:** `darwin` (`osascript` + locale-independent `(-128)` cancel) is **empirically verified**; `linux` (`zenity`/`kdialog`) and `win32` (PowerShell) paths are **contract-verified via mocked unit tests** ([tests/runtime/workspacePicker.test.ts](../../../tests/runtime/workspacePicker.test.ts)).

#### 2.2 Security, Authorization & Production Bundle Audit

- Added [tests/mcp/m6SecurityAndBundleAudit.test.ts](../../../tests/mcp/m6SecurityAndBundleAudit.test.ts) verifying:
  - Exact **37-tool MCP contract**: `25` model tools + `12` `ui_*` tools (`ui_dispatch_transition`, `ui_instruction_queue`, `ui_memory_review`, `ui_pick_workspace`, `ui_project_archive`, `ui_project_create`, `ui_project_update`, `ui_run_approve`, `ui_run_shell_action`, `ui_task_complete`, `ui_task_delete`, `ui_workflow_save_columns`).
  - Every `ui_*` tool retains `_meta.ui.visibility = ["app"]`; `project_open` exposes `_meta.ui.resourceUri = "ui://kanban/app.html"`.
  - Model tools cannot bypass human authorization (`task_create` / `task_move` into `done` rejected; `memory_propose` cannot self-approve to `approved`; `AuthorizationService` rejects rogue agent callers even when spoofing `claimedActorType: "human"` and `claimedVisibility: ["app"]`).
  - Self-contained production bundles (`dist/ui/index.html` and `dist/kanban-mcp.mjs`) contain zero external CDN links, zero `node_modules/` references, zero unbundled `../src/` imports, and zero matched secret patterns.

#### 2.3 Governance & Documentation Reconciliation

- Reconciled [V2_ARCHITECTURE_DECISIONS.md](../../decisions/architecture-decisions.md): updated ADR summary matrix and governance summary to reflect implemented `M1`–`M3`/`M5`/`M6` status and added full detail records for **`ADR-11`** and **`ADR-12`**.
- Reconciled [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md): updated header maturity, aligned database filename to `kanban-v2.db`, and documented the V2.0 FTS5 implementation scope (`fts_memory` + `fts_timeline` active; `task_search`/`idea_search` indexed SQL faceted filtering).
- Updated [ROADMAP.md](../../../ROADMAP.md) to reflect M6 completion while keeping open items honest.

---

### 3. Verification Evidence (`2026-12-15`)

Full CI run (`npm run format:check && npm run lint && npm run typecheck && npm run build && npm test`):

| Check | Command | Result | Key Metrics |
| :--- | :--- | :--- | :--- |
| Format | `npm run format:check` | **PASS** | Prettier clean across all files |
| Lint | `npm run lint` | **PASS** | `0` errors, `0` warnings (strict ESLint) |
| Typecheck | `npm run typecheck` | **PASS** | Server (`tsconfig.json`) + UI (`tsconfig.ui.json`), zero `any` |
| Production Build | `npm run build` | **PASS** | `dist/ui/index.html`: `608.51 kB` (`157.44 kB` gzip) · `dist/kanban-mcp.mjs`: `1.5 MB` |
| Full M1–M6 Test Suite | `npm test` | **PASS** | **`29/29` test files, `162/162` tests passed** (includes Acceptance `#1`–`#13`, `#10` UI end-to-end, `ProjectModal` `TU-3` UI tests, and `M6-4` security/bundle audit) |

---

### 4. Honest Open Items (Explicitly Out of M6 Scope)

1. **`TU-2` `D5` Genuine OS PID Reuse (`G0-C`):** Remains `NOT_TESTED` / open (only synthetic `D5-2S` evidence exists in M3).
2. **`TU-4` `ContextSnapshot` Retention & Pruning:** Operational pruning remains disabled/non-destructive by default (post-M3 maintenance).
3. **`ADR-05` Numerical Threshold Ratification:** 7-theme 210-entry FTS5 benchmark passes on every CI run (`recall@5 = 1.0`, `recall@10 = 1.0`, `dup = 1.0`, `contradiction = 1.0`, `FP = 0.0`, `P50 = 0.75 ms`, `P95 = 5.54 ms`); formal PO threshold ratification remains open.
4. **Custom Memory Theme Editor UI (`POD-07`):** Registry storage is implemented; custom theme editor UI is intentionally deferred to V2.1.
