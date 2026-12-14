# Milestone 2 Walkthrough — Dynamic Project Memory & FTS5 Engine

> **Milestone:** `M2` · **Branch:** `feat/m2-project-memory-fts5` · **Date:** `2026-12-14`  
> **Plan:** [M2_IMPLEMENTATION_PLAN.md](./M2_IMPLEMENTATION_PLAN.md)

## 1. Summary of Implemented Deliverables

1. **Shared Memory Contracts & Typed Errors (`src/shared/`):**
   - Added M2 error subclasses in [errors.ts](../../src/shared/errors.ts): `InvalidMemorySchemaError`, `DuplicateOrConflictError`, `ApprovalRequiredError`, `ForbiddenApprovalError`, `VersionConflictError`, `RevisionNotFoundError`, `ConflictNotFoundError`, and `InvalidMemoryStateError`.
   - Created [memory.ts](../../src/shared/schemas/memory.ts) with strict Zod schemas for `MemoryThemeSchema`, `MemoryEntry`, `MemoryRevision`, `MemoryConflict`, `MemoryProvenance` (500-char excerpt cap), all 7 built-in theme v1 payloads (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`, `reference`, `troubleshooting`), `validateThemePayload`, `upcastPayload`, `computeCanonicalKey`, and `extractPayloadFacets`.

2. **SQLite Migration `0002_m2_dynamic_memory` (`src/server/storage/migrations/`):**
   - Created [0002_m2_dynamic_memory.ts](../../src/server/storage/migrations/0002_m2_dynamic_memory.ts) (`version: 2`, registered in `ALL_MIGRATIONS`).
   - Added `memory_theme_schemas` (seeded with the 7 built-in v1 themes under `project_id = '*'`), `memory_entries` (enforcing approval metadata and `status × reliability` SQL `CHECK` invariants), `memory_revisions` (append-only with `BEFORE UPDATE` immutability trigger), `memory_conflicts`, `fts_memory` (`porter unicode61` FTS5 virtual table + `INSERT`/`UPDATE`/`DELETE` sync triggers), and upgraded `entity_links` triggers to validate `task`, `idea`, and `memory` endpoints.

3. **Repositories & M1 Link Upgrade (`src/server/storage/repositories/`):**
   - Created [MemoryThemeRepository.ts](../../src/server/storage/repositories/MemoryThemeRepository.ts) and [MemoryRepository.ts](../../src/server/storage/repositories/MemoryRepository.ts) (including safe FTS5 `bm25` search and `isSupersededReachable` DAG cycle detection).
   - Updated [LinkRepository.ts](../../src/server/storage/repositories/LinkRepository.ts) and [EntityLinkService.ts](../../src/server/services/EntityLinkService.ts) to support `"memory"` endpoints.

4. **Governance, 4-Layer Dedup & 3-Tier Retrieval Services (`src/server/services/`):**
   - Created [MemoryDedupService.ts](../../src/server/services/MemoryDedupService.ts) (canonical key check, FTS5 lexical candidate matching, theme-specific structural contradiction detection, related-entry surfacing).
   - Created [MemoryService.ts](../../src/server/services/MemoryService.ts) implementing all 9 operations (`propose`, `enrich`, `correct`, `approve`, `reject`, `deprecate`, `supersede`, `restore`, `resolveConflict`) under `POD-04` Option A and `POD-06` Option A, plus `MemoryMutationHooks` for Acceptance `#13`.
   - Created [MemoryRetrievalService.ts](../../src/server/services/MemoryRetrievalService.ts) implementing 3-tier FTS5-first retrieval (`index`, `entry`, `includeRevisions`), `taskId`/`EntityLink`/`affectedPaths` boosting, and strict `tokenBudget` enforcement.

---

## 2. Verification Results (`2026-12-14`)

| Check      | Command             | Result                                       |
| :--------- | :------------------ | :------------------------------------------- |
| TypeScript | `npm run typecheck` | **Passed** (`0` errors)                      |
| Build      | `npm run build`     | **Passed** (clean `dist/` output)            |
| Test Suite | `npm test`          | **Passed** (`9/9` test files, `33/33` tests) |

### Acceptance Criteria Verified

- **`#2` (`memory_propose` & schema validation):** Verified in [memoryGovernance.test.ts](../../tests/services/memoryGovernance.test.ts).
- **`#3` (Duplicate detection & additive `enrich`):** Verified in [memoryGovernance.test.ts](../../tests/services/memoryGovernance.test.ts).
- **`#4` (Semantic contradiction → `MemoryConflict` & `human_ui` resolution):** Verified in [memoryGovernance.test.ts](../../tests/services/memoryGovernance.test.ts).
- **`#5` (Agent blocked from overwriting `approved` entry):** Verified in [memoryGovernance.test.ts](../../tests/services/memoryGovernance.test.ts).
- **`#6` (Full `create → enrich → correct → supersede` revision lineage + `restore`):** Verified in [memoryGovernance.test.ts](../../tests/services/memoryGovernance.test.ts).
- **`#7` (500-entry ranking, `index`-first, strict `tokenBudget`):** Verified in [memoryRetrievalAndAcceptance.test.ts](../../tests/services/memoryRetrievalAndAcceptance.test.ts).
- **`#13` (Memory mid-transaction fault-injection rollback & `PRAGMA` integrity):** Verified in [memoryGovernance.test.ts](../../tests/services/memoryGovernance.test.ts).

### `ADR-05` 7-Theme FTS5 Benchmark (`210` entries)

Executed via [memoryFts5Benchmark.test.ts](../../tests/benchmarks/memoryFts5Benchmark.test.ts):

| Metric                                             | Threshold                  | Observed                      |
| :------------------------------------------------- | :------------------------- | :---------------------------- |
| Top-5 Lexical Recall                               | `>= 0.75`                  | **`1.00`**                    |
| Top-10 Lexical Recall                              | `>= 0.85`                  | **`1.00`**                    |
| Duplicate Detection Rate (L1 + L2)                 | `>= 0.90`                  | **`1.00`**                    |
| Contradiction Surfacing Rate (L3)                  | `>= 0.80`                  | **`1.00`**                    |
| False Positive Rate                                | `<= 0.15`                  | **`0.00`**                    |
| Search Latency (`P50` / `P95`)                     | `<= 15 ms` / `<= 50 ms`    | **`0.63 ms`** / **`1.28 ms`** |
| Synonym / Paraphrase Recall (zero shared keywords) | Reported for V2.1 baseline | **`0.50`**                    |
