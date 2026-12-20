# M1 — Core Storage, Migrations & Work Domain

> **Release:** `v2.0.0` | **Date:** `2026-12-14` | **PR:** `#4` (`63ac5d9`) | **Migration:** `0001`
> **Status:** Delivered (merged into `main` at `v2.0.0`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Milestone:** `M1` · **Branch:** `feat/m1-core-storage-domain` (from `main` at `9267618`) · **Status:** Approved & Implemented (`2026-12-14`)

### Goal Description

Implement **Milestone 1 (M1)** of **Kanban Gravity V2** on a dedicated feature branch (`feat/m1-core-storage-domain`), delivering the strict TypeScript foundation, verified SQLite persistence engine, forward-only migration runner, M1 relational schema, normalized repositories, and core work-domain services (`Project`, `WorkflowColumn`, `Task`, `TaskChecklistItem`, `Idea`, `EntityLink`, `TimelineEvent`).

All M1 pre-entry gates were satisfied before implementation:

- **`POD-03` Option A** (`Approved 2026-12-12`): 4 normalized column roles (`backlog | active | review | done`), customizable columns, minimum `1 backlog / 1 active / 1 done`, soft WIP warnings, explicit confirmation on role changes.
- **`TU-2` M1 SQLite Gate** (`81b2499`): `node:sqlite` (`DatabaseSync`), `WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `BEGIN IMMEDIATE`, `5000 ms` `busy_timeout` ceiling clamped per retry to remaining `retryDeadlineMs`, bounded `SQLITE_BUSY` retry, distinct non-retryable `SQLITE_LOCKED` handling.
- **Greenfield V2 DB** (`2026-12-14`): M4 (`V1 → V2 Migration`) is descoped; M1 builds a clean greenfield schema with zero legacy V1 migration code.

---

### Scope & Governance Decisions

- **Package Manager & Dependencies:** `npm`, ESM (`"type": "module"`), `engines.node >= 22.13.0`, runtime dependency `zod` only (zero native C++ dependencies); dev/test dependencies `typescript`, `@types/node`, `vitest`.
- **Antigravity Plugin Structure:** Repository root remains a clean TypeScript project (`src/`, `tests/`, `docs/`, `experiments/`, `package.json`, `tsconfig.json`), keeping repo-level [AGENTS.md](../../../AGENTS.md) strictly separated from the plugin's runtime `rules/AGENTS.md`. Plugin bundle artifacts (`plugin/plugin.json`, `plugin/mcp_config.json` with `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`, `plugin/rules/AGENTS.md`, `plugin/skills/`, `plugin/assets/logo.svg`, self-contained `dist/`) are added in M5–M6 when the MCP server and React UI become active.
- **`EntityLink` Staged Triggers (M1 vs M2):** Because `memory_entries` does not exist until M2, M1 `BEFORE INSERT` / `BEFORE UPDATE` triggers validate `task` and `idea` endpoints within the same `project_id` and explicitly reject `memory` endpoints (`RAISE(ABORT, 'ORPHAN_ENTITY_LINK')`) without referencing `memory_entries`.
- **`POD-02` (Column Deletion UX — `Proposed`):** M1 enforces approved `POD-03` invariants (`>= 1 backlog/active/done`, rejects deleting a column with active tasks unless explicit `reassignToColumnId` is provided) and includes nullable `legacy_column_title` / `legacy_column_role` columns on `tasks` so M6 archived-task reassignment requires no destructive migration.
- **Acceptance Criteria `#1` & `#13`:** M1 verifies the **work-domain service & SQLite transaction** portions (`task_create`/`task_update` incremental checklist & tags, `idea_promote` mid-transaction rollback). Full `#1` over `InMemoryTransport` runs in M5; the `memory_mutate` fault-injection in `#13` runs in M2.

---

### Component Architecture

#### Component 1 — Project Scaffold & Strict TypeScript Tooling

- [package.json](../../../package.json): ESM, `engines.node >= 22.13.0`, `zod`, `typescript`, `@types/node`, `vitest`, scripts `typecheck`, `build`, `test`, `test:watch`.
- [tsconfig.json](../../../tsconfig.json) & [tsconfig.build.json](../../../tsconfig.build.json): `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, zero `any`.
- [vitest.config.ts](../../../vitest.config.ts): `environment: "node"`, `tests/**/*.test.ts`.

#### Component 2 — Shared Domain Contracts & Typed Errors (`src/shared/`)

- [errors.ts](../../../src/shared/errors.ts): Explicit `KanbanError` hierarchy (domain + storage error classes, zero silent fallbacks).
- [defaults.ts](../../../src/shared/defaults.ts): Default `POD-03` 4-column workflow and default project settings (`defaultTokenBudget: 6000`, 5 governed themes).
- [src/shared/schemas/index.ts](../../../src/shared/schemas/index.ts): Strict Zod schemas for `Project`, `WorkflowColumn`, `Task`, `TaskChecklistItem`, `Idea`, `EntityLink`, and `TimelineEvent` (strict `JsonValue` payload schema).

#### Component 3 — SQLite Storage Engine & Forward Migration Runner (`src/server/storage/`)

- [sqliteErrors.ts](../../../src/server/storage/sqliteErrors.ts): `classifyContentionError` (`errcode & 0xff`: `5` = retryable `SQLITE_BUSY`, `6` = distinct non-retryable `SQLITE_LOCKED`).
- [SqliteTransactionManager.ts](../../../src/server/storage/SqliteTransactionManager.ts): `DatabaseSync`, `busy_timeout` first (`5000 ms` ceiling), `WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `BEGIN IMMEDIATE` full-transaction retry with per-retry `busy_timeout` clamping to remaining `retryDeadlineMs`, `db.isTransaction` rollback guard, `AmbiguousCommitError`, `checkIntegrity()`, and non-destructive `backupDatabase()`.
- [MigrationRunner.ts](../../../src/server/storage/migrations/MigrationRunner.ts) & [0001_m1_core_work_domain.ts](../../../src/server/storage/migrations/0001_m1_core_work_domain.ts): `schema_migrations` with SHA-256 checksum verification, pre-upgrade backups, 7 M1 tables, `fts_timeline` FTS5 virtual table + sync trigger, staged M1 `entity_links` validation triggers, and `AFTER DELETE` cleanup triggers.

#### Component 4 — Normalized Repositories (`src/server/storage/repositories/`)

- `ProjectRepository`, `WorkflowRepository`, `TaskRepository` (deriving `stageRole` via `JOIN workflow_columns`), `IdeaRepository`, `LinkRepository` (endpoint existence checks + iterative DFS cycle detection on causal relations `derived_from`, `blocks`, `depends_on`), `TimelineRepository` (cursor/offset pagination capped at 100 + FTS5 search).

#### Component 5 — Core Work-Domain Services (`src/server/services/`)

- `TimelineService`, `ProjectService`, `WorkflowService` (`POD-03` Option A all 8 rules), `TaskService` (`<PREFIX>-<N>`, non-`done` create, incremental checklist & tag updates, advisory `wipWarning`, agent Done Gate, blockers, archive/restore, hard delete link cleanup + audit event), `IdeaService` (`<PREFIX>-I<N>`, lifecycle state machine, repeatable atomic `promoteIdea`), `EntityLinkService`.

---

### Verification Plan

```bash
npm install
npm run typecheck
npm run build
npm test
```

- [sqliteTransactionManager.test.ts](../../../tests/storage/sqliteTransactionManager.test.ts): PRAGMAs, `SQLITE_BUSY` retry + deadline clamping, distinct non-retryable `SQLITE_LOCKED`, mid-tx rollback.
- [migrationRunner.test.ts](../../../tests/storage/migrationRunner.test.ts): Fresh M1 init, idempotency, SHA-256 checksum mismatch, pre-upgrade `.bak` backup, `quick_check` & `foreign_key_check`.
- [projectAndWorkflow.test.ts](../../../tests/services/projectAndWorkflow.test.ts): Default 4 columns (`POD-03`), min-role invariant, `confirmRoleChange` + `WorkflowColumnRoleChanged`, `COLUMN_NOT_EMPTY` + reassignment + archived legacy metadata, archived project read-only guard.
- [taskAndChecklist.test.ts](../../../tests/services/taskAndChecklist.test.ts): **Acceptance `#1` (M1 work-domain scope)**, soft `wipWarning`, agent Done Gate, blockers, archive/delete link audit.
- [ideaAndEntityLinks.test.ts](../../../tests/services/ideaAndEntityLinks.test.ts): Idea lifecycle & repeatable promotion, M1 `entity_links` triggers (`ORPHAN_ENTITY_LINK` + `memory` rejection), DFS `CYCLE_DETECTED`, **Acceptance `#13` (M1 fault-injection)** mid-tx `idea_promote` rollback.
- [timeline.test.ts](../../../tests/services/timeline.test.ts): Cursor pagination and `fts_timeline` FTS5 search.

---

## Walkthrough

> **Milestone:** `M1` · **Branch:** `feat/m1-core-storage-domain` (from `main` at `9267618`) · **Date:** `2026-12-14`  
> **Status:** Implemented & Verified (`npm run typecheck`, `npm run build`, `npm test` — **6/6 test files, 23/23 tests passing**).  
> **Implementation Plan:** [V2.0_BASELINE.md](../TIMELINE.md)

---

### What Was Built

#### 1. Strict TypeScript & `npm` Scaffold

- [package.json](../../../package.json): ESM (`"type": "module"`), `engines.node >= 22.13.0`, runtime dependency `zod` only (zero native C++ dependencies; built-in `node:sqlite`), dev/test dependencies `typescript`, `@types/node`, `vitest`.
- [tsconfig.json](../../../tsconfig.json) & [tsconfig.build.json](../../../tsconfig.build.json): `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, zero `any`.
- [vitest.config.ts](../../../vitest.config.ts): Node test environment for SQLite storage and domain service suites.

#### 2. Shared Domain Contracts & Typed Errors (`src/shared/`)

- [errors.ts](../../../src/shared/errors.ts): Explicit `KanbanError` hierarchy covering domain invariants (`ArchivedProjectError`, `ColumnNotEmptyError`, `RoleChangeConfirmationRequiredError`, `DoneGateViolationError`, `CycleDetectedError`, `OrphanEntityLinkError`, `UnsupportedEntityTypeError`) and storage faults (`SqliteContentionError`, `SqliteLockedError`, `AmbiguousCommitError`, `MigrationChecksumError`).
- [defaults.ts](../../../src/shared/defaults.ts): Default `POD-03` 4-column workflow (`To Do` / `backlog`, `In Progress` / `active`, `Review` / `review`, `Done` / `done`) and default project settings (`defaultTokenBudget: 6000`, 5 governed memory themes).
- [src/shared/schemas/index.ts](../../../src/shared/schemas/index.ts): Strict Zod schemas & inferred types for `Project`, `WorkflowColumn`, `Task`, `TaskChecklistItem`, `Idea`, `EntityLink`, and `TimelineEvent` (strict `JsonValue` payload schema).

#### 3. SQLite Storage Engine & Forward Migration Runner (`src/server/storage/`)

- [sqliteErrors.ts](../../../src/server/storage/sqliteErrors.ts): Port of `TU-2`-verified contention classification (`errcode & 0xff`: `5` = retryable `SQLITE_BUSY`, `6` = distinct non-retryable `SQLITE_LOCKED`).
- [SqliteTransactionManager.ts](../../../src/server/storage/SqliteTransactionManager.ts):
  - Sets `PRAGMA busy_timeout` first (`5000 ms` ceiling), then `WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, with PRAGMA verification and startup open retry.
  - Executes writes inside `BEGIN IMMEDIATE` ... `COMMIT`, clamping `busy_timeout` per retry to remaining `retryDeadlineMs`, rolling back via `db.isTransaction`, throwing `AmbiguousCommitError` on uncertain commits, and propagating `SQLITE_LOCKED` immediately.
  - Includes `checkIntegrity()` (`PRAGMA quick_check` + `PRAGMA foreign_key_check`) and non-destructive `backupDatabase()` (rotated `.bak` triplet copies).
- [MigrationRunner.ts](../../../src/server/storage/migrations/MigrationRunner.ts) & [0001_m1_core_work_domain.ts](../../../src/server/storage/migrations/0001_m1_core_work_domain.ts):
  - Tracks applied migrations in `schema_migrations` with SHA-256 checksum tampering checks and pre-upgrade backups.
  - Creates all 7 M1 tables (`projects`, `workflow_columns`, `tasks`, `task_checklist_items`, `ideas`, `entity_links`, `timeline_events`), `fts_timeline` FTS5 index + insert trigger, staged M1 polymorphic `entity_links` triggers (validating `task`/`idea` endpoints in the same `project_id` and rejecting `memory` until M2), and `AFTER DELETE` link cleanup triggers.

#### 4. Normalized Repositories & Core Work-Domain Services

- Repositories (`src/server/storage/repositories/`): `ProjectRepository`, `WorkflowRepository`, `TaskRepository` (deriving `stageRole` via `JOIN workflow_columns`), `IdeaRepository`, `LinkRepository` (transactional endpoint checks + iterative DFS causal cycle prevention), `TimelineRepository` (cursor/offset pagination capped at 100 + FTS5 search).
- Services (`src/server/services/`): `ProjectService`, `WorkflowService` (`POD-03` Option A all 8 rules), `TaskService` (`<PREFIX>-<N>`, non-`done` creation, incremental checklist & tag updates, advisory `wipWarning`, agent Done Gate, archive/restore, hard delete link cleanup + audit event), `IdeaService` (`<PREFIX>-I<N>`, lifecycle state machine, repeatable atomic `promoteIdea`), `EntityLinkService`, `TimelineService`.

#### 5. Governance Synchronization

- Updated [ROADMAP.md](../../../ROADMAP.md) and [V2_PRE_IMPLEMENTATION_READINESS.md](../../archive/pre-v2-readiness-gate.md) to reflect M1 completion on `feat/m1-core-storage-domain` while keeping M2–M6 gates intact.

---

### Verification Results

```bash
npm run typecheck   # PASS — 0 errors
npm run build       # PASS — clean dist/ emit
npm test            # PASS — 6 test files, 23/23 tests (962ms)
```

| Test Suite | Tests | Key Invariants Verified |
| :--------------------------------------------------------------------------------------- | :---: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [sqliteTransactionManager.test.ts](../../../tests/storage/sqliteTransactionManager.test.ts) | 6 | PRAGMAs (`WAL`, `NORMAL`, `foreign_keys`, `5000 ms`), `SQLITE_BUSY` retry + deadline clamping, distinct non-retryable `SQLITE_LOCKED`, mid-tx rollback, async callback rejection, `busy_timeout` restoration |
| [migrationRunner.test.ts](../../../tests/storage/migrationRunner.test.ts) | 4 | Fresh M1 init, idempotent re-run, SHA-256 checksum mismatch, pre-upgrade `VACUUM INTO` `.bak` backup, unknown/newer version rejection, concurrent startup safety, `quick_check` & `foreign_key_check` |
| [projectAndWorkflow.test.ts](../../../tests/services/projectAndWorkflow.test.ts) | 5 | Default 4 columns (`POD-03`), min-role guard, `confirmRoleChange` + `WorkflowColumnRoleChanged`, `COLUMN_NOT_EMPTY` + reassignment + archived legacy metadata, archived project read-only, non-human Done Gate on column role change/reassignment |
| [taskAndChecklist.test.ts](../../../tests/services/taskAndChecklist.test.ts) | 4 | **Acceptance `#1` (M1 scope)**: `<PREFIX>-<N>`, non-`done` create, derived `stageRole`, incremental checklist toggle + tag append, soft `wipWarning`, strict human+`confirmDoneMove` Done Gate, dense ordering on move, archived task read-only guard, strict ISO-8601 & `.strict()` schema validation |
| [ideaAndEntityLinks.test.ts](../../../tests/services/ideaAndEntityLinks.test.ts) | 3 | Idea lifecycle & repeatable promotion, M1 `entity_links` triggers (`ORPHAN_ENTITY_LINK` + `memory` rejection), DFS `CYCLE_DETECTED`, **Acceptance `#13` (M1 fault-injection)** mid-tx `idea_promote` rollback |
| [timeline.test.ts](../../../tests/services/timeline.test.ts) | 1 | Cursor pagination and `fts_timeline` FTS5 search |
