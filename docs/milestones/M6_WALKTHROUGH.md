# Milestone 6 Walkthrough — React 19 UI, End-to-End Integration & Release

> **Milestone:** `M6` (`M6-0` → `M6-4`)  
> **Date:** `2026-12-15`  
> **Status:** **Complete (`M6-0`–`M6-3` merged on `main`; `M6-4` verified on `feat/m6-4-integration-release`)**  
> **Plan:** [M6_IMPLEMENTATION_PLAN.md](./M6_IMPLEMENTATION_PLAN.md)

---

## 1. Delivered Workstreams (`M6-0` → `M6-4`)

| Stream | Branch / PR | Summary of Delivered Capabilities |
| :------- | :----------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`M6-0`** | `feat/m6-0-backend-ui-readiness` (PR `#24`) | Migration `0005` (`project_revision`), enriched `project_open` (`gitSnapshot` + `attention`), `task_get` (`latestCheckpoint` + `gitLinks`), atomic `ui_workflow_save_columns`, `TU-3` `ui_pick_workspace` adapter |
| **`M6-1`** | `feat/m6-1-ui-foundation` (PR `#25`) | React 19 + Vite single-file build (`dist/ui/index.html` served at `ui://kanban/app.html`), `tsconfig.ui.json`, [DESIGN.md](../../DESIGN.md) tokens, `ext-apps` `McpToolCaller`, `useProjectSync`, 4-tab `AppShell`, `⌘K` & `+ New` |
| **`M6-2`** | `feat/m6-2-overview-work` (PR `#26`) | `Overview` (telemetry, attention queue, contextual cursor-paginated timeline), `Work` (Board `Lanes`/`List`, drag/keyboard moves, `POD-02` Column Deletion/Reassignment modal, Task/Idea drawers, Ideas Library) |
| **`M6-3`** | `feat/m6-3-memory-chat` (PRs `#27`, `#28`) | `Project Memory` (7 built-in themes, entry inspector, immutable `MemoryRevision` diff viewer, governance/conflict queue via `ui_memory_review`, FTS5 search), `Chat` (`InstructionDispatch`, `Resend` / `Mark Acknowledged` recovery), **Acceptance `#10`** |
| **`M6-4`** | `feat/m6-4-integration-release` _(this PR)_ | `ProjectModal` (`Create Project` & `Project Settings`) wired to `TU-3` `ui_pick_workspace` with silent cancel and automatic manual path fallback, security/authorization & production bundle audit, governance/doc reconciliation |

---

## 2. M6-4 Key Implementations

### 2.1 Cross-Platform Workspace Picker UI (`TU-3`)

- Added [src/ui/components/ProjectModal.tsx](../../src/ui/components/ProjectModal.tsx) supporting both **`create`** (`ui_project_create`) and **`settings`** (`ui_project_update`) modes, wired into [src/ui/app/AppShell.tsx](../../src/ui/app/AppShell.tsx) (`+ Project`, `Settings`, and empty-state `Create Project`).
- Invokes `ui_pick_workspace` on `"Browse Folder..."` and enforces the verified `TU-3` contract:
  - `{ cancelled: true }`: handled **silently** with zero error/toast and preserves the existing workspace path.
  - `{ fallbackRequired: true, path: null, reason }`: automatically reveals and focuses the manual `Workspace Path` input with a contextual status notice explaining the fallback reason (`ci_environment`, `ssh_remote_session`, `no_display_server`, `picker_binary_not_found`, etc.).
  - `{ path }`: updates the workspace directory directly.
  - Server-side `validateWorkspaceDirectory()` rejections (`INVALID_INPUT` / `PATH_NOT_FOUND` / `PATH_NOT_DIRECTORY`) are surfaced inline via `role="alert"` without closing the modal.
- **Honest Platform Coverage:** `darwin` (`osascript` + locale-independent `(-128)` cancel) is **empirically verified**; `linux` (`zenity`/`kdialog`) and `win32` (PowerShell) paths are **contract-verified via mocked unit tests** ([tests/runtime/workspacePicker.test.ts](../../tests/runtime/workspacePicker.test.ts)).

### 2.2 Security, Authorization & Production Bundle Audit

- Added [tests/mcp/m6SecurityAndBundleAudit.test.ts](../../tests/mcp/m6SecurityAndBundleAudit.test.ts) verifying:
  - Exact **37-tool MCP contract**: `25` model tools + `12` `ui_*` tools (`ui_dispatch_transition`, `ui_instruction_queue`, `ui_memory_review`, `ui_pick_workspace`, `ui_project_archive`, `ui_project_create`, `ui_project_update`, `ui_run_approve`, `ui_run_shell_action`, `ui_task_complete`, `ui_task_delete`, `ui_workflow_save_columns`).
  - Every `ui_*` tool retains `_meta.ui.visibility = ["app"]`; `project_open` exposes `_meta.ui.resourceUri = "ui://kanban/app.html"`.
  - Model tools cannot bypass human authorization (`task_create` / `task_move` into `done` rejected; `memory_propose` cannot self-approve to `approved`; `AuthorizationService` rejects rogue agent callers even when spoofing `claimedActorType: "human"` and `claimedVisibility: ["app"]`).
  - Self-contained production bundles (`dist/ui/index.html` and `dist/kanban-mcp.mjs`) contain zero external CDN links, zero `node_modules/` references, zero unbundled `../src/` imports, and zero matched secret patterns.

### 2.3 Governance & Documentation Reconciliation

- Reconciled [V2_ARCHITECTURE_DECISIONS.md](../governance/V2_ARCHITECTURE_DECISIONS.md): updated ADR summary matrix and governance summary to reflect implemented `M1`–`M3`/`M5`/`M6` status and added full detail records for **`ADR-11`** and **`ADR-12`**.
- Reconciled [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md): updated header maturity, aligned database filename to `kanban-v2.db`, and documented the V2.0 FTS5 implementation scope (`fts_memory` + `fts_timeline` active; `task_search`/`idea_search` indexed SQL faceted filtering).
- Updated [ROADMAP.md](../../ROADMAP.md) to reflect M6 completion while keeping open items honest.

---

## 3. Verification Evidence (`2026-12-15`)

Full CI run (`npm run format:check && npm run lint && npm run typecheck && npm run build && npm test`):

| Check | Command | Result | Key Metrics |
| :--- | :--- | :--- | :--- |
| Format | `npm run format:check` | **PASS** | Prettier clean across all files |
| Lint | `npm run lint` | **PASS** | `0` errors, `0` warnings (strict ESLint) |
| Typecheck | `npm run typecheck` | **PASS** | Server (`tsconfig.json`) + UI (`tsconfig.ui.json`), zero `any` |
| Production Build | `npm run build` | **PASS** | `dist/ui/index.html`: `608.51 kB` (`157.44 kB` gzip) · `dist/kanban-mcp.mjs`: `1.5 MB` |
| Full M1–M6 Test Suite | `npm test` | **PASS** | **`29/29` test files, `162/162` tests passed** (includes Acceptance `#1`–`#13`, `#10` UI end-to-end, `ProjectModal` `TU-3` UI tests, and `M6-4` security/bundle audit) |

---

## 4. Honest Open Items (Explicitly Out of M6 Scope)

1. **`TU-2` `D5` Genuine OS PID Reuse (`G0-C`):** Remains `NOT_TESTED` / open (only synthetic `D5-2S` evidence exists in M3).
2. **`TU-4` `ContextSnapshot` Retention & Pruning:** Operational pruning remains disabled/non-destructive by default (post-M3 maintenance).
3. **`ADR-05` Numerical Threshold Ratification:** 7-theme 210-entry FTS5 benchmark passes on every CI run (`recall@5 = 1.0`, `recall@10 = 1.0`, `dup = 1.0`, `contradiction = 1.0`, `FP = 0.0`, `P50 = 0.75 ms`, `P95 = 5.54 ms`); formal PO threshold ratification remains open.
4. **Custom Memory Theme Editor UI (`POD-07`):** Registry storage is implemented; custom theme editor UI is intentionally deferred to V2.1.
