# KBG-33 Walkthrough — Wire `EntityLink` Parameters on `task_create` & `task_update`

- **Task:** `KBG-33`
- **Branch:** `feat/mcp-reliability-traceability` (branched from `develop` @ `0f385b9`)
- **Plan:** [KBG-33_ENTITY_LINKS_MCP_PLAN.md](./KBG-33_ENTITY_LINKS_MCP_PLAN.md)
- **Authoritative Spec:** [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (§4 lines 311 & 313)
- **Status:** Implemented, Verified & Ready for User Review

---

## 1. Summary of Changes

Closed the spec-vs-code gap where `EntityLinkService` was implemented on the server runtime but `linkedMemoryIds` (`task_create`) and `addLinks` / `removeLinks` (`task_update`) were never exposed or wired in MCP tools.

| Area | Files | Key Changes |
| :--- | :--- | :--- |
| **Shared Contracts** | [src/shared/schemas/task.ts](../../src/shared/schemas/task.ts) | Added `TaskLinkInputSchema` (`{ targetType, targetId, relation = "relates_to" }`), `linkedMemoryIds` on `CreateTaskInputSchema`, and `addLinks` / `removeLinks` on `UpdateTaskInputSchema`. |
| **Repository & Services** | [src/server/storage/repositories/LinkRepository.ts](../../src/server/storage/repositories/LinkRepository.ts), [src/server/services/EntityLinkService.ts](../../src/server/services/EntityLinkService.ts), [src/server/services/TaskService.ts](../../src/server/services/TaskService.ts), [src/server/mcp/runtime.ts](../../src/server/mcp/runtime.ts) | Added `LinkRepository.requireById`; extracted `EntityLinkService.createLinkInTx` and `deleteLinkInTx` (with `expectedEntity` ownership check so `task_update(removeLinks)` cannot delete links belonging to other tasks); wired both inside `TaskService.createTaskInTx` and `TaskService.updateTask` `BEGIN IMMEDIATE` transactions for full atomic rollback on `OrphanEntityLinkError`, `CycleDetectedError`, `ConflictError`, or `ValidationError`. |
| **MCP Tool Surface** | [src/server/mcp/registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) | Exposed `linkedMemoryIds` on `task_create` and `addLinks`/`removeLinks` on `task_update` (included in `hasFieldPatch`) while preserving the exact **37-tool MCP contract** (`25` model + `12` UI). |
| **Technical & Plugin Docs** | [docs/specs/V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md), [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md), [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md) | Documented `linkedMemoryIds`, `addLinks`, `removeLinks`, all 7 supported link relations, and error codes (`ORPHAN_ENTITY_LINK`, `CYCLE_DETECTED`, `CONFLICT`, `VALIDATION_ERROR`). |
| **Regression Tests** | [tests/mcp/kbg33EntityLinks.test.ts](../../tests/mcp/kbg33EntityLinks.test.ts) | Added `InMemoryTransport` MCP tests covering atomic `linkedMemoryIds` creation + `MemoryRetrievalService` task-aware boosting, rollback on orphan memory ID, polymorphic `addLinks` (`task<->task`, `task<->memory`, `task<->idea`), causal cycle rejection, foreign-link removal rejection, legitimate `removeLinks`, and exact 37-tool count. |

---

## 2. Key Design Decisions

1. **Single-Transaction Atomicity (`*InTx`):** Link mutations run inside the same `BEGIN IMMEDIATE` transaction as `TaskService.createTaskInTx` and `TaskService.updateTask` via `EntityLinkService.createLinkInTx` / `deleteLinkInTx`. An invalid `linkedMemoryIds` entry rolls back the entire task creation so no orphan task is ever persisted.
2. **Task-Ownership Guard on `removeLinks`:** `EntityLinkService.deleteLinkInTx` enforces `expectedEntity: { entityType: "task", entityId: taskId }` so `task_update` on Task C cannot delete a link owned by Task A.
3. **Zero Surface Expansion:** No 38th MCP tool was added; polymorphic entity linking works cleanly through `task_create` and `task_update` per `V2_TARGET_ARCHITECTURE.md`.

---

## 3. Verification Evidence

- `npm run typecheck` — **PASS** (`tsc --noEmit && tsc -p tsconfig.ui.json --noEmit`)
- `npm run lint` — **PASS** (`eslint .`)
- `npm run test:fast` — **PASS** (`32/32` test files, `184/184` tests including `tests/mcp/kbg33EntityLinks.test.ts`)
