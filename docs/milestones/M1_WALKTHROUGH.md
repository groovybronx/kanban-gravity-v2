# Milestone 1 Walkthrough — Core Storage, Migrations & Work Domain

> **Milestone:** `M1` · **Branch:** `feat/m1-core-storage-domain` (from `main` at `9267618`) · **Date:** `2026-12-14`  
> **Status:** Implemented & Verified (`npm run typecheck`, `npm run build`, `npm test` — **6/6 test files, 23/23 tests passing**).  
> **Implementation Plan:** [M1_IMPLEMENTATION_PLAN.md](./M1_IMPLEMENTATION_PLAN.md)

---

## What Was Built

### 1. Strict TypeScript & `npm` Scaffold

- [package.json](../../package.json): ESM (`"type": "module"`), `engines.node >= 22.13.0`, runtime dependency `zod` only (zero native C++ dependencies; built-in `node:sqlite`), dev/test dependencies `typescript`, `@types/node`, `vitest`.
- [tsconfig.json](../../tsconfig.json) & [tsconfig.build.json](../../tsconfig.build.json): `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, zero `any`.
- [vitest.config.ts](../../vitest.config.ts): Node test environment for SQLite storage and domain service suites.

### 2. Shared Domain Contracts & Typed Errors (`src/shared/`)

- [errors.ts](../../src/shared/errors.ts): Explicit `KanbanError` hierarchy covering domain invariants (`ArchivedProjectError`, `ColumnNotEmptyError`, `RoleChangeConfirmationRequiredError`, `DoneGateViolationError`, `CycleDetectedError`, `OrphanEntityLinkError`, `UnsupportedEntityTypeError`) and storage faults (`SqliteContentionError`, `SqliteLockedError`, `AmbiguousCommitError`, `MigrationChecksumError`).
- [defaults.ts](../../src/shared/defaults.ts): Default `POD-03` 4-column workflow (`To Do` / `backlog`, `In Progress` / `active`, `Review` / `review`, `Done` / `done`) and default project settings (`defaultTokenBudget: 6000`, 5 governed memory themes).
- [src/shared/schemas/index.ts](../../src/shared/schemas/index.ts): Strict Zod schemas & inferred types for `Project`, `WorkflowColumn`, `Task`, `TaskChecklistItem`, `Idea`, `EntityLink`, and `TimelineEvent` (strict `JsonValue` payload schema).

### 3. SQLite Storage Engine & Forward Migration Runner (`src/server/storage/`)

- [sqliteErrors.ts](../../src/server/storage/sqliteErrors.ts): Port of `TU-2`-verified contention classification (`errcode & 0xff`: `5` = retryable `SQLITE_BUSY`, `6` = distinct non-retryable `SQLITE_LOCKED`).
- [SqliteTransactionManager.ts](../../src/server/storage/SqliteTransactionManager.ts):
  - Sets `PRAGMA busy_timeout` first (`5000 ms` ceiling), then `WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, with PRAGMA verification and startup open retry.
  - Executes writes inside `BEGIN IMMEDIATE` ... `COMMIT`, clamping `busy_timeout` per retry to remaining `retryDeadlineMs`, rolling back via `db.isTransaction`, throwing `AmbiguousCommitError` on uncertain commits, and propagating `SQLITE_LOCKED` immediately.
  - Includes `checkIntegrity()` (`PRAGMA quick_check` + `PRAGMA foreign_key_check`) and non-destructive `backupDatabase()` (rotated `.bak` triplet copies).
- [MigrationRunner.ts](../../src/server/storage/migrations/MigrationRunner.ts) & [0001_m1_core_work_domain.ts](../../src/server/storage/migrations/0001_m1_core_work_domain.ts):
  - Tracks applied migrations in `schema_migrations` with SHA-256 checksum tampering checks and pre-upgrade backups.
  - Creates all 7 M1 tables (`projects`, `workflow_columns`, `tasks`, `task_checklist_items`, `ideas`, `entity_links`, `timeline_events`), `fts_timeline` FTS5 index + insert trigger, staged M1 polymorphic `entity_links` triggers (validating `task`/`idea` endpoints in the same `project_id` and rejecting `memory` until M2), and `AFTER DELETE` link cleanup triggers.

### 4. Normalized Repositories & Core Work-Domain Services

- Repositories (`src/server/storage/repositories/`): `ProjectRepository`, `WorkflowRepository`, `TaskRepository` (deriving `stageRole` via `JOIN workflow_columns`), `IdeaRepository`, `LinkRepository` (transactional endpoint checks + iterative DFS causal cycle prevention), `TimelineRepository` (cursor/offset pagination capped at 100 + FTS5 search).
- Services (`src/server/services/`): `ProjectService`, `WorkflowService` (`POD-03` Option A all 8 rules), `TaskService` (`<PREFIX>-<N>`, non-`done` creation, incremental checklist & tag updates, advisory `wipWarning`, agent Done Gate, archive/restore, hard delete link cleanup + audit event), `IdeaService` (`<PREFIX>-I<N>`, lifecycle state machine, repeatable atomic `promoteIdea`), `EntityLinkService`, `TimelineService`.

### 5. Governance Synchronization

- Updated [ROADMAP.md](../../ROADMAP.md) and [V2_PRE_IMPLEMENTATION_READINESS.md](../governance/V2_PRE_IMPLEMENTATION_READINESS.md) to reflect M1 completion on `feat/m1-core-storage-domain` while keeping M2–M6 gates intact.

---

## Verification Results

```bash
npm run typecheck   # PASS — 0 errors
npm run build       # PASS — clean dist/ emit
npm test            # PASS — 6 test files, 23/23 tests (962ms)
```

| Test Suite                                                                               | Tests | Key Invariants Verified                                                                                                                                                                                                                                                                                |
| :--------------------------------------------------------------------------------------- | :---: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [sqliteTransactionManager.test.ts](../../tests/storage/sqliteTransactionManager.test.ts) |   6   | PRAGMAs (`WAL`, `NORMAL`, `foreign_keys`, `5000 ms`), `SQLITE_BUSY` retry + deadline clamping, distinct non-retryable `SQLITE_LOCKED`, mid-tx rollback, async callback rejection, `busy_timeout` restoration                                                                                           |
| [migrationRunner.test.ts](../../tests/storage/migrationRunner.test.ts)                   |   4   | Fresh M1 init, idempotent re-run, SHA-256 checksum mismatch, pre-upgrade `VACUUM INTO` `.bak` backup, unknown/newer version rejection, concurrent startup safety, `quick_check` & `foreign_key_check`                                                                                                  |
| [projectAndWorkflow.test.ts](../../tests/services/projectAndWorkflow.test.ts)            |   5   | Default 4 columns (`POD-03`), min-role guard, `confirmRoleChange` + `WorkflowColumnRoleChanged`, `COLUMN_NOT_EMPTY` + reassignment + archived legacy metadata, archived project read-only, non-human Done Gate on column role change/reassignment                                                      |
| [taskAndChecklist.test.ts](../../tests/services/taskAndChecklist.test.ts)                |   4   | **Acceptance `#1` (M1 scope)**: `<PREFIX>-<N>`, non-`done` create, derived `stageRole`, incremental checklist toggle + tag append, soft `wipWarning`, strict human+`confirmDoneMove` Done Gate, dense ordering on move, archived task read-only guard, strict ISO-8601 & `.strict()` schema validation |
| [ideaAndEntityLinks.test.ts](../../tests/services/ideaAndEntityLinks.test.ts)            |   3   | Idea lifecycle & repeatable promotion, M1 `entity_links` triggers (`ORPHAN_ENTITY_LINK` + `memory` rejection), DFS `CYCLE_DETECTED`, **Acceptance `#13` (M1 fault-injection)** mid-tx `idea_promote` rollback                                                                                          |
| [timeline.test.ts](../../tests/services/timeline.test.ts)                                |   1   | Cursor pagination and `fts_timeline` FTS5 search                                                                                                                                                                                                                                                       |
