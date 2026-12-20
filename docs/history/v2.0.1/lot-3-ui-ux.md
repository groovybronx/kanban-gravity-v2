# V2.0.1 Lot 3 — UI Work, Board, Ideas, Key IDs & Modals

> **Series:** `v2.0.1` | **Date:** `2026-12-17` | **PR:** `#36` (`0f385b9`)
> **Status:** Delivered (walkthrough only — no separate plan was recorded) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Walkthrough

> **Scope:** Live E2E Remediation Wave 3 (`KBVT-28`, `KBVT-10`, `KBVT-11`, `KBVT-12`, `KBVT-16`, `KBVT-17`)  
> **Date:** `2026-12-17`  
> **Branch:** `fix/lot3-ui-work-board-ideas` (branched from `develop`, targeting `develop`)  
> **Kanban Tasks (`Kaban_GRAVITY_V2`):** `KBG-26`, `KBG-27`, `KBG-28`, `KBG-29`, `KBG-30`, `KBG-31`

---

### 1. Summary of Delivered Changes

| Kanban Key | Source Ticket | Deliverable | Implemented Changes | Key Files |
| :--- | :--- | :--- | :--- | :--- |
| **`KBG-26`** | `KBVT-28` | Modal opacity & backdrop contrast | Fixed `ProjectModal` undefined `modal-panel` class (`-> modal-card wide`) and undefined `--bg-surface-1` token (`-> --surface-control`). Strengthened `--surface-modal` (`rgba(11, 15, 28, 0.96)`), `.modal-backdrop` (`rgba(4, 7, 15, 0.78)` + `blur(10px)`), `.drawer-backdrop` (`rgba(4, 7, 15, 0.74)` + `blur(10px)`), and scrollable `max-height: 90vh` on `.modal-card`. | [src/ui/components/ProjectModal.tsx](../../../src/ui/components/ProjectModal.tsx), [src/ui/styles/tokens.css](../../../src/ui/styles/tokens.css), [src/ui/styles/base.css](../../../src/ui/styles/base.css) |
| **`KBG-27`** | `KBVT-10` | Board drag-and-drop hardening & explicit column selector | Completed HTML5 DnD wiring in `WorkView` (`onDragEnter`, `onDragLeave`, `onDragEnd`, `effectAllowed`/`dropEffect = "move"`, `.dragging` card state, `.drop-target` lane highlight), added explicit Column `<select>` in `TaskDetailDrawer`, and added `jsdom` DnD regression tests. | [src/ui/components/WorkView.tsx](../../../src/ui/components/WorkView.tsx), [src/ui/components/TaskDetailDrawer.tsx](../../../src/ui/components/TaskDetailDrawer.tsx), [src/ui/styles/base.css](../../../src/ui/styles/base.css) |
| **`KBG-28`** | `KBVT-11` | Human-only Reopen from Done (exact 37-tool contract preserved) | Extended `ui_task_complete` (`["app"]`-only) with optional `action: "complete" \| "reopen"` (default `"complete"`), enforced fail-closed agent block in `task_move` and `TaskService.moveTask` when moving out of `done`, recorded `TaskReopened` milestone events in Timeline, routed Done->non-Done board drags through `ui_task_complete(action="reopen")`, and added an explicit `"Reopen Task"` button in `TaskDetailDrawer`. | [src/server/services/TaskService.ts](../../../src/server/services/TaskService.ts), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/server/mcp/registerUiTools.ts](../../../src/server/mcp/registerUiTools.ts), [src/ui/components/WorkView.tsx](../../../src/ui/components/WorkView.tsx), [src/ui/components/TaskDetailDrawer.tsx](../../../src/ui/components/TaskDetailDrawer.tsx) |
| **`KBG-29`** | `KBVT-12` | Incomplete checklist warning before Done | Created reusable `IncompleteChecklistModal` showing unchecked count + preview list with `"Cancel"` / `"Complete Anyway"`. Wired across `WorkView` (drag/keyboard to Done), `TaskDetailDrawer` (`Complete Task`, column selector to Done, and `Approve Run` with `allowDone`). Zero prompt when checklist is empty or 100% done. | [src/ui/components/IncompleteChecklistModal.tsx](../../../src/ui/components/IncompleteChecklistModal.tsx), [src/ui/components/WorkView.tsx](../../../src/ui/components/WorkView.tsx), [src/ui/components/TaskDetailDrawer.tsx](../../../src/ui/components/TaskDetailDrawer.tsx) |
| **`KBG-30`** | `KBVT-16` | Copyable key ID badges everywhere & clickable `derived_from` links | Created `EntityKeyBadge` (click-to-copy with clipboard + `execCommand` webview fallback and `"Copied"` feedback). Rendered across Board cards, List/Archived tables, Ideas cards, `TaskDetailDrawer`, `IdeaDetailDrawer`, `OverviewView` Attention Queue, and `AppShell` Global Search (with direct navigation to Ideas). Exposed `entityLinks` on `idea_search(detail: "full")` (omitted in compact `detail: "index"`) and rendered clickable `derived_from` entity links in both drawers. | [src/ui/components/EntityKeyBadge.tsx](../../../src/ui/components/EntityKeyBadge.tsx), [src/server/mcp/registerModelTools.ts](../../../src/server/mcp/registerModelTools.ts), [src/ui/services/domainTypes.ts](../../../src/ui/services/domainTypes.ts), [src/ui/components/WorkView.tsx](../../../src/ui/components/WorkView.tsx), [src/ui/components/TaskDetailDrawer.tsx](../../../src/ui/components/TaskDetailDrawer.tsx), [src/ui/components/IdeaDetailDrawer.tsx](../../../src/ui/components/IdeaDetailDrawer.tsx), [src/ui/components/OverviewView.tsx](../../../src/ui/components/OverviewView.tsx), [src/ui/app/AppShell.tsx](../../../src/ui/app/AppShell.tsx) |
| **`KBG-31`** | `KBVT-17` | Ideas server-side `tag` and `pinnedOnly` filters | Wired `ideaTagFilter`, clickable tag chips, and `"Pinned only"` toggle in `WorkView` Ideas toolbar directly to `idea_search` (combining cleanly with `status` filter and pagination), rendered `#tag` chips on Ideas cards, and added comma-separated tag editing in `IdeaDetailDrawer`. | [src/ui/components/WorkView.tsx](../../../src/ui/components/WorkView.tsx), [src/ui/components/IdeaDetailDrawer.tsx](../../../src/ui/components/IdeaDetailDrawer.tsx) |

---

### 2. Verification Results

- `npm run typecheck` — **PASS** (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`)
- `npm run lint` — **PASS** (`eslint .`)
- `npm run test:fast` — **PASS** (`31/31` test files, `180/180` tests, including new `tests/mcp/lot3ReopenAndLinks.test.ts` and expanded `tests/ui/WorkView.test.tsx`)
- Pre-PR full gate (`npm test`, `npm run build`, `npm run validate:plugin`) ready to run upon user validation before opening PR to `develop`.
