# M2 — Dynamic Project Memory & FTS5 Engine

> **Release:** `v2.0.0` | **Date:** `2026-12-14`–`2026-12-15` | **PRs:** `#5`–`#7` (`77201ce`) | **Migration:** `0002`
> **Status:** Delivered (merged into `main` at `v2.0.0`) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Milestone:** `M2` · **Branch:** `feat/m2-project-memory-fts5` (from `main` at `63ac5d9`) · **Status:** Approved & Implemented (`2026-12-14`)

### Goal Description

Implement **Milestone 2 (M2)** of **Kanban Gravity V2** on `feat/m2-project-memory-fts5`, delivering the Dynamic Project Memory storage layer, 7 built-in theme schemas, 9-operation governance matrix, 4-layer duplicate/contradiction detector, FTS5 (`bm25`) 3-tier retrieval engine, `ADR-05` 7-theme benchmark, and Acceptance Criteria `#2`–`#7` + `#13` (memory fault-injection).

All M2 pre-entry gates are satisfied:

- **M1 Foundation Merged** (`63ac5d9`, PR #4): `SqliteTransactionManager`, `MigrationRunner`, `TimelineService`, `EntityLinkService`, and M1 work-domain services (`23/23` tests passing).
- **`POD-04` Option A** (`Approved 2026-12-14`): V1 `Note` cards are unified into `MemoryEntry` (`reference` / `troubleshooting` themes); no separate `Note` entity.
- **`POD-06` Option A** (`Approved 2026-12-14`): Tiered memory approval — agents autonomously create/enrich operational themes into `active` + `verified` when concrete provenance is supplied (`observed` otherwise), while governed themes (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) and corrections/deprecations of `approved` entries require human approval.
- **`POD-07` Option B** (`Approved 2026-12-14`): V2.0 ships the 7 built-in themes (locking governed-theme invariants), while keeping `memory_theme_schemas` extensible in storage for V2.1 UI customization.

---

### Scope & Governance Decisions

- **Authoritative Specs:** [V2_MEMORY_SPEC.md](../../specs/memory-engine.md), [V2_DOMAIN_MODEL.md](../../specs/domain-model.md) (§3.5–§3.8), [V2_ARCHITECTURE_DECISIONS.md](../../decisions/architecture-decisions.md) (`ADR-03`, `ADR-04`, `ADR-05`), [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md) (§2.1, Acceptance `#2`–`#7`, `#13`).
- **Actor Channel Boundary (Pre-M5):** Because the 37-tool MCP server and privileged human IPC channel are built in M3/M5, M2 services enforce governance via explicit `actorType` (`"human" | "agent" | "system"`) and `channel` (`"agent_tool" | "human_ui"`) parameters so human-only operations (`approve`, `reject`, `resolve_conflict`, and governed/`approved` `correct`/`deprecate`/`restore`) reject non-`human_ui` callers with `FORBIDDEN_APPROVAL_REQUIRED` / `APPROVAL_REQUIRED`.
- **M1 `EntityLink` Upgrade:** M2 migration `0002_m2_dynamic_memory.ts` replaces the staged M1 `entity_links` triggers so `"memory"` endpoints are validated against `memory_entries` (keeping `ORPHAN_ENTITY_LINK` enforcement), and `LinkRepository` / `EntityLinkService` are updated to support `"memory"` endpoints.
- **`ADR-05` Numerical Thresholds & 7-Theme Benchmark:** M2 defines explicit numerical pass/fail cutoffs for the 6 `ADR-05` metrics and runs a reproducible `200+` entry benchmark corpus across all 7 themes to validate FTS5 + 4-layer dedup before M2 sign-off.

---

### Component Architecture

#### Component 1 — Shared Memory Contracts, Theme Schemas & Typed Errors (`src/shared/`)

- [errors.ts](../../../src/shared/errors.ts): Add M2 typed error subclasses (`InvalidMemorySchemaError`, `DuplicateOrConflictError`, `ApprovalRequiredError`, `ForbiddenApprovalError`, `VersionConflictError`, `RevisionNotFoundError`, `ConflictNotFoundError`, `InvalidMemoryStateError`).
- [memory.ts](../../../src/shared/schemas/memory.ts) & [index.ts](../../../src/shared/schemas/index.ts):
  - Strict Zod schemas for `MemoryThemeSchema`, `MemoryEntry`, `MemoryRevision`, `MemoryConflict`, `MemoryProvenance` (`excerpt` capped at 500 chars, zero full transcripts), `MemoryOperation` inputs, and `MemoryRetrievalQuery` / `MemoryRetrievalResult`.
  - Built-in v1 payload schemas for all 7 themes:
    - **Governed (`approval_required`):** `architecture`, `domain_rule`, `convention`, `requirement`, `constraint`.
    - **Operational (`verify_with_evidence`):** `reference` (absorbs V1 `Note`), `troubleshooting`.
  - Pure `upcastPayload(themeId, fromVer, toVer, payload)` registry (preserving historical `MemoryRevision.payloadJson` unmodified).

#### Component 2 — M2 SQLite Migration (`src/server/storage/migrations/0002_m2_dynamic_memory.ts`)

- Register `version: 2` migration in `ALL_MIGRATIONS` ([0001_m1_core_work_domain.ts](../../../src/server/storage/migrations/0001_m1_core_work_domain.ts)).
- **`memory_theme_schemas`:** `PRIMARY KEY (project_id, theme_id, schema_version)` (with `project_id = '*'` for the 7 seeded built-in v1 schemas and project-specific overrides supported).
- **`memory_entries`:**
  - `id TEXT PRIMARY KEY`, `project_id TEXT NOT NULL` (`FK → projects(id) ON DELETE CASCADE`), `theme_id`, `schema_version`, `canonical_key`, `title`, `payload_json`, `payload_text`, `tags_json`, `affected_paths_json`, `status`, `reliability`, `approved_by`, `approved_at`, `superseded_by_id`, `current_revision`, `pinned`, `legacy_id`, `created_by`, `updated_by`, `created_at`, `updated_at`.
  - Mandatory SQL `CHECK` constraints:
    - Approval metadata invariant: `(reliability = 'approved' AND approved_by IS NOT NULL AND approved_at IS NOT NULL) OR (reliability != 'approved' AND approved_by IS NULL AND approved_at IS NULL)`.
    - Forbidden `status × reliability` combinations: forbid `('proposed', 'approved')`, `('superseded', 'observed')`, and `('rejected', 'approved')`.
  - Indexes on `(project_id, theme_id, canonical_key)` and `(project_id, status, reliability, updated_at DESC)`.
- **`memory_revisions`:** Append-only history (`UNIQUE (entry_id, revision_number)`) with `BEFORE UPDATE` immutability trigger (`ABORT`).
- **`memory_conflicts`:** `CHECK (entry_a_id != entry_b_id)`, `conflict_type IN ('duplicate_candidate', 'semantic_contradiction', 'canonical_key_collision')`, `status IN ('open', 'resolved', 'dismissed')`.
- **`fts_memory`:** FTS5 virtual table (`content='memory_entries'`, `content_rowid='rowid'`) indexing `title`, `payload_text`, `tags`, `affected_paths` + `AFTER INSERT` / `AFTER UPDATE` / `AFTER DELETE` sync triggers.
- **`entity_links` Upgrade:** Drop and recreate `trg_entity_links_validate_insert` / `trg_entity_links_validate_update` to validate `task`, `idea`, and `memory` endpoints; add `trg_memory_entries_after_delete_cleanup_links`.

#### Component 3 — Repositories & M1 `LinkRepository` Upgrade (`src/server/storage/repositories/`)

- `MemoryThemeRepository`: Seed lookup + project-override resolution (`project_id = projectId` falling back to `'*'`).
- `MemoryRepository`: CRUD for `memory_entries`, append-only `memory_revisions`, `memory_conflicts`, FTS5 `bm25` lexical search, and `isSupersededReachable` DAG cycle check.
- [LinkRepository.ts](../../../src/server/storage/repositories/LinkRepository.ts) & [EntityLinkService.ts](../../../src/server/services/EntityLinkService.ts): Enable `"memory"` endpoint existence checks against `memory_entries` and map `"memory"` in `createLink` / `deleteLink`. Update [ideaAndEntityLinks.test.ts](../../../tests/services/ideaAndEntityLinks.test.ts) to reflect M2-enabled `"memory"` endpoints (missing `mem_1` still raises `OrphanEntityLinkError`).

#### Component 4 — Dedup, 9-Operation Governance & 3-Tier Retrieval (`src/server/services/`)

- **`MemoryDedupService` (4-Layer Pipeline):**
  1. **Layer 1 (Canonical Key):** Deterministic normalization from theme `canonicalKeyFields`; exact collision on `active`/`proposed` raises `DuplicateOrConflictError` with candidate metadata (unless `replacesEntryId` or explicit conflict path).
  2. **Layer 2 (Lexical FTS5):** `fts_memory` `bm25` candidate lookup scoped to `(projectId, themeId)`.
  3. **Layer 3 (Theme-Specific Conflict Rules):** Overlapping `affectedPaths[]` + `component` / `domain` / `(kind, subject)` assertions create `MemoryConflict(conflictType: 'semantic_contradiction', status: 'open')` without overwriting existing entries.
  4. **Layer 4 (Agent/Semantic Surfacing):** Returns `relatedEntries` summaries and logs uncertain collisions in `memory_conflicts`.
- **`MemoryService` (9 Deterministic Operations):**
  - `create`, `enrich` (additive-only array/field merge preserving `approved`), `correct` (requires `changeReason` + `provenance`; agent calls on governed or `approved` entries stage a `proposed` successor with `replacesEntryId` or require human approval), `approve` (`human_ui` only), `reject` (`human_ui` only), `deprecate`, `supersede` (with DAG acyclicity check), `restore` (appends forward `MemoryRevision`), and `resolve_conflict` (`human_ui` only: `supersede_a | supersede_b | merge | dismiss_false_positive`).
  - All mutations execute synchronously inside `SqliteTransactionManager.runInTransaction` (`BEGIN IMMEDIATE`), emit `TimelineService.recordInTx` events, and expose a `MemoryMutationHooks` seam for Acceptance `#13` fault-injection testing.
- **`MemoryRetrievalService` (3-Tier `FTS5 First` Retrieval):**
  - Tier 1 (`detail: "index"`), Tier 2 (`detail: "entry"` with FTS5 `bm25` + `taskId`/`EntityLink`/`affectedPaths` boosting + `tokenBudget` enforcement), Tier 3 (`includeRevisions: true, entryId`).
  - Default active retrieval excludes `rejected`, `deprecated`, `superseded`, and excludes `observed` on governed rules unless explicitly requested.
- Re-export all new schemas, repositories, and services from [src/server/index.ts](../../../src/server/index.ts).

#### Component 5 — `ADR-05` Benchmark & Acceptance Suite (`tests/`)

- **Migration & Schema Tests:** M1 → M2 upgrade, `MemoryThemeSchema` seeding, `CHECK` constraints, `memory_revisions` immutability trigger, `entity_links` 3-type validation.
- **Governance & Dedup Tests:** All 9 operations, `POD-04` (`reference` / `troubleshooting` unification), `POD-06` (`observed` vs `verified` vs `approved`, additive `enrich`, staged successor on `correct`), 4-layer dedup, and conflict resolution.
- **Acceptance `#2`–`#7` & `#13`:**
  - `#2`: `architecture` schema validation + `proposed`/`observed` + rev 1 + `fts_memory` + `TimelineEvent`.
  - `#3`: Layer 1/2 duplicate detection + additive `enrich` rev 2.
  - `#4`: `constraint` semantic contradiction → `MemoryConflict(status: 'open')` + `ui_memory_review` resolution.
  - `#5`: Agent `correct` blocked from overwriting `approved` entry directly.
  - `#6`: `includeRevisions: true` full `create → enrich → correct → supersede` lineage.
  - `#7`: 500-entry ranking (`bm25` + `taskId`/path boost), `index`-first, and strict `tokenBudget` cap.
  - `#13`: Mid-transaction fault-injection in `MemoryService` → full `ROLLBACK`, `quick_check` & `foreign_key_check` clean.
- **`ADR-05` Benchmark (`tests/benchmarks/memoryFts5Benchmark.test.ts` or script):** `200+` seeded entries balanced across all 7 themes measuring the 6 `ADR-05` metrics against explicit numerical thresholds.

---

### Verification Plan

```bash
npm run typecheck
npm run build
npm test
```

All TypeScript checks (`0` errors, zero `any`), `dist/` compilation, Vitest unit/integration tests, Acceptance `#2`–`#7` + `#13`, and the `ADR-05` 7-theme benchmark must pass before opening the M2 PR to `main`.

---

## Walkthrough

> **Milestone:** `M2` · **Branch:** `feat/m2-project-memory-fts5` · **Date:** `2026-12-14`  
> **Plan:** [V2.0_BASELINE.md](../TIMELINE.md)

### 1. Summary of Implemented Deliverables

1. **Shared Memory Contracts & Typed Errors (`src/shared/`):**
   - Added M2 error subclasses in [errors.ts](../../../src/shared/errors.ts): `InvalidMemorySchemaError`, `DuplicateOrConflictError`, `ApprovalRequiredError`, `ForbiddenApprovalError`, `VersionConflictError`, `RevisionNotFoundError`, `ConflictNotFoundError`, and `InvalidMemoryStateError`.
   - Created [memory.ts](../../../src/shared/schemas/memory.ts) with strict Zod schemas for `MemoryThemeSchema`, `MemoryEntry`, `MemoryRevision`, `MemoryConflict`, `MemoryProvenance` (500-char excerpt cap), all 7 built-in theme v1 payloads (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`, `reference`, `troubleshooting`), `validateThemePayload`, `upcastPayload`, `computeCanonicalKey`, and `extractPayloadFacets`.

2. **SQLite Migration `0002_m2_dynamic_memory` (`src/server/storage/migrations/`):**
   - Created [0002_m2_dynamic_memory.ts](../../../src/server/storage/migrations/0002_m2_dynamic_memory.ts) (`version: 2`, registered in `ALL_MIGRATIONS`).
   - Added `memory_theme_schemas` (seeded with the 7 built-in v1 themes under `project_id = '*'`), `memory_entries` (enforcing approval metadata and `status × reliability` SQL `CHECK` invariants), `memory_revisions` (append-only with `BEFORE UPDATE` immutability trigger), `memory_conflicts`, `fts_memory` (`porter unicode61` FTS5 virtual table + `INSERT`/`UPDATE`/`DELETE` sync triggers), and upgraded `entity_links` triggers to validate `task`, `idea`, and `memory` endpoints.

3. **Repositories & M1 Link Upgrade (`src/server/storage/repositories/`):**
   - Created [MemoryThemeRepository.ts](../../../src/server/storage/repositories/MemoryThemeRepository.ts) and [MemoryRepository.ts](../../../src/server/storage/repositories/MemoryRepository.ts) (including safe FTS5 `bm25` search and `isSupersededReachable` DAG cycle detection).
   - Updated [LinkRepository.ts](../../../src/server/storage/repositories/LinkRepository.ts) and [EntityLinkService.ts](../../../src/server/services/EntityLinkService.ts) to support `"memory"` endpoints.

4. **Governance, 4-Layer Dedup & 3-Tier Retrieval Services (`src/server/services/`):**
   - Created [MemoryDedupService.ts](../../../src/server/services/MemoryDedupService.ts) (canonical key check, FTS5 lexical candidate matching, theme-specific structural contradiction detection, related-entry surfacing).
   - Created [MemoryService.ts](../../../src/server/services/MemoryService.ts) implementing all 9 operations (`propose`, `enrich`, `correct`, `approve`, `reject`, `deprecate`, `supersede`, `restore`, `resolveConflict`) under `POD-04` Option A and `POD-06` Option A, plus `MemoryMutationHooks` for Acceptance `#13`.
   - Created [MemoryRetrievalService.ts](../../../src/server/services/MemoryRetrievalService.ts) implementing 3-tier FTS5-first retrieval (`index`, `entry`, `includeRevisions`), `taskId`/`EntityLink`/`affectedPaths` boosting, and strict `tokenBudget` enforcement.

---

### 2. Verification Results (`2026-12-14`)

| Check | Command | Result |
| :--------- | :------------------ | :------------------------------------------- |
| TypeScript | `npm run typecheck` | **Passed** (`0` errors) |
| Build | `npm run build` | **Passed** (clean `dist/` output) |
| Test Suite | `npm test` | **Passed** (`9/9` test files, `33/33` tests) |

#### Acceptance Criteria Verified

- **`#2` (`memory_propose` & schema validation):** Verified in [memoryGovernance.test.ts](../../../tests/services/memoryGovernance.test.ts).
- **`#3` (Duplicate detection & additive `enrich`):** Verified in [memoryGovernance.test.ts](../../../tests/services/memoryGovernance.test.ts).
- **`#4` (Semantic contradiction → `MemoryConflict` & `human_ui` resolution):** Verified in [memoryGovernance.test.ts](../../../tests/services/memoryGovernance.test.ts).
- **`#5` (Agent blocked from overwriting `approved` entry):** Verified in [memoryGovernance.test.ts](../../../tests/services/memoryGovernance.test.ts).
- **`#6` (Full `create → enrich → correct → supersede` revision lineage + `restore`):** Verified in [memoryGovernance.test.ts](../../../tests/services/memoryGovernance.test.ts).
- **`#7` (500-entry ranking, `index`-first, strict `tokenBudget`):** Verified in [memoryRetrievalAndAcceptance.test.ts](../../../tests/services/memoryRetrievalAndAcceptance.test.ts).
- **`#13` (Memory mid-transaction fault-injection rollback & `PRAGMA` integrity):** Verified in [memoryGovernance.test.ts](../../../tests/services/memoryGovernance.test.ts).

#### `ADR-05` 7-Theme FTS5 Benchmark (`210` entries)

Executed via [memoryFts5Benchmark.test.ts](../../../tests/benchmarks/memoryFts5Benchmark.test.ts):

| Metric | Threshold | Observed |
| :------------------------------------------------- | :------------------------- | :---------------------------- |
| Top-5 Lexical Recall | `>= 0.75` | **`1.00`** |
| Top-10 Lexical Recall | `>= 0.85` | **`1.00`** |
| Duplicate Detection Rate (L1 + L2) | `>= 0.90` | **`1.00`** |
| Contradiction Surfacing Rate (L3) | `>= 0.80` | **`1.00`** |
| False Positive Rate | `<= 0.15` | **`0.00`** |
| Search Latency (`P50` / `P95`) | `<= 15 ms` / `<= 50 ms` | **`0.63 ms`** / **`1.28 ms`** |
| Synonym / Paraphrase Recall (zero shared keywords) | Reported for V2.1 baseline | **`0.50`** |
