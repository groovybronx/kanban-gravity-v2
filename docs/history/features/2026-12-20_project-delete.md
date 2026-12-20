# Human-Only Project Deletion (`ui_project_delete`)

> **Date:** `2026-12-20` | **PR:** `#54` (`ecfc909`) | **Migration:** `0008` | **MCP Tools:** `37 → 38` (`25 model + 13 UI`)
> **Status:** Delivered (merged into `develop`; plan only — no separate walkthrough was recorded) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

**Status:** Approved (`Option A` — enforce keeping at least one active project)
**Branch:** `feat/project-delete`

### 1. Scope

Allow authenticated human UI users to permanently delete a project via a new privileged MCP tool `ui_project_delete` (`project_admin`, `["app"]`-only visibility), exposed in a *Danger Zone* section inside `ProjectModal` (`Settings` mode) with explicit confirmation (typing the project name).

- Enforce `V2_DOMAIN_MODEL.md` §3.1 invariant (`Option A`): reject deleting the last remaining **active** project (deleting an archived project is allowed while at least one active project remains).
- Preserve `PRAGMA foreign_keys = ON` and all append-only `BEFORE DELETE` guards during normal operation.
- Update the MCP contract (`37` → `38` tools, `12` → `13` `["app"]`-only `ui_*` tools) and related specs/tests.

### 2. Database & Migration (`0008_project_delete_guards`)

- Add `_project_deletions (project_id TEXT PRIMARY KEY)` marker table (empty outside an active `deleteProject` transaction).
- Recreate the 5 append-only `BEFORE DELETE` triggers with `AND NOT EXISTS (SELECT 1 FROM _project_deletions WHERE project_id = OLD.project_id)`:
  - `trg_timeline_events_append_only_delete`
  - `trg_context_snapshots_append_only_delete`
  - `trg_context_retrieval_events_append_only_delete`
  - `trg_memory_revisions_append_only_delete`
  - `trg_session_checkpoints_no_direct_delete`

### 3. Backend Implementation

- `ProjectRepository.deleteById(db, projectId)`:
  - Insert `projectId` into `_project_deletions`.
  - Delete child rows strictly bottom-up to respect all `ON DELETE RESTRICT` composite FKs and clean up non-FK `memory_theme_schemas` and FTS5 triggers:
    1. `context_retrieval_events`
    2. `context_snapshots`
    3. `session_checkpoints`
    4. `instruction_dispatches`
    5. `conversation_messages`
    6. `conversations`
    7. `execution_runs`
    8. `agent_sessions`
    9. `memory_conflicts`
    10. `memory_revisions`
    11. `memory_entries`
    12. `memory_theme_schemas`
    13. `entity_links`
    14. `task_checklist_items`
    15. `tasks`
    16. `ideas`
    17. `timeline_events`
    18. `workflow_columns`
    19. `projects`
  - Delete `projectId` from `_project_deletions`.
- `ProjectService.deleteProject(projectId)`:
  - Runs in `BEGIN IMMEDIATE`.
  - Verifies project exists (`NotFoundError` otherwise).
  - Enforces Option A: if `existing.status === "active"` and `countActive(db) <= 1`, throw `InvariantViolationError`.
  - Calls `projectRepo.deleteById(db, projectId)` and returns `{ deletedProjectId, deletedProjectName }`.
- `registerUiTools.ts`: register `ui_project_delete` (`APP_ONLY_META`, `project_admin` authorization via `mintAppUiPrincipal` + `internalUiAuthService.assertAuthorized`).

### 4. UI Implementation

- `src/ui/services/domainTypes.ts`: add `ProjectDeleteResponse`.
- `src/ui/components/ProjectModal.tsx`: add optional `onDeleted?: (projectId: string) => Promise<void>` prop and a *Danger Zone* inside `"settings"` mode with two-step confirmation (click **Delete Project**, type exact project name, click **Confirm Delete**).
- `src/ui/app/AppShell.tsx`: wire `onDeleted` to refresh projects, switch to another active project if needed, and display a confirmation toast.

### 5. Tests & Docs

- Update migration runner test for version `8`.
- Update tool-count assertions (`37` → `38`, `12` → `13` UI tools) and add `ui_project_delete` to `UI_ONLY_TOOLS` / security audit suites.
- Add unit/service tests for `deleteProject`:
  - blocks deleting the last active project;
  - deletes a project containing tasks, ideas, links, memory entries/revisions/conflicts/theme schemas, sessions, runs, checkpoints, snapshots, retrieval events, conversations, instructions, and timeline events with `PRAGMA foreign_keys = ON`;
  - leaves other projects untouched and keeps `_project_deletions` empty;
  - keeps append-only delete triggers active outside `deleteProject`.
- Add MCP acceptance test for `ui_project_delete` (`["app"]`-only, works end-to-end).
- Add UI test coverage in `ProjectModal` for confirmation flow and error display.
- Update `docs/specs/architecture.md` §6 and `docs/specs/domain-model.md`.
- Run `npm run build`, `npm run typecheck`, `npm run test:fast`.
