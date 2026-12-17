# KBG-33 Implementation Plan — Wire `EntityLink` Parameters on `task_create` & `task_update`

- **Task:** `KBG-33`
- **Branch:** `feat/mcp-reliability-traceability` (branched from `develop` @ `0f385b9`)
- **Authoritative Spec:** [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) (§4 MCP Tool Catalog, lines 311 & 313)
- **Status:** Approved by user — In Progress

---

## 1. Problem Statement

`EntityLinkService` (`createLink` / `deleteLink`) and `LinkRepository` (`insert`, `deleteById`, causal cycle detection, orphan endpoint validation, duplicate check) are already implemented and wired on `runtime.entityLinkService`. However, [registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) never exposed or wired:

1. `linkedMemoryIds` on `task_create` (`V2_TARGET_ARCHITECTURE.md` L311)
2. `addLinks` and `removeLinks` on `task_update` (`V2_TARGET_ARCHITECTURE.md` L313)

As a result, only `idea_promote` currently creates `EntityLink` rows, leaving `Entity Links` empty on all directly created tasks and preventing task-aware memory boosting via `MemoryRetrievalService`.

---

## 2. Design & Implementation Steps

### 2.1 Shared Schemas ([src/shared/schemas/task.ts](../../src/shared/schemas/task.ts))

- Add `linkedMemoryIds: z.array(z.string().min(1)).optional()` to `CreateTaskInputSchema`.
- Add `TaskLinkInputSchema`:

  ```ts
  export const TaskLinkInputSchema = z
    .object({
      targetType: EntityTypeSchema,
      targetId: z.string().min(1),
      relation: EntityLinkRelationSchema.default("relates_to"),
    })
    .strict();
  ```

- Add `addLinks: z.array(TaskLinkInputSchema).optional()` and `removeLinks: z.array(z.string().min(1)).optional()` to `UpdateTaskInputSchema`.

### 2.2 Atomic Service Layer ([EntityLinkService.ts](../../src/server/services/EntityLinkService.ts) & [TaskService.ts](../../src/server/services/TaskService.ts))

- Extract `createLinkInTx(db, projectId, rawInput)` and `deleteLinkInTx(db, projectId, linkId, actor)` on `EntityLinkService` (mirroring `TimelineService.recordInTx`) so both standalone calls and transactional task operations share the exact same validation and timeline event logic.
- In `TaskService.createTaskInTx`:
  - Deduplicate `input.linkedMemoryIds` (preserving order).
  - Insert each `task:<taskId> --[relates_to]--> memory:<memoryId>` link inside the same `BEGIN IMMEDIATE` transaction via `linkRepo.insert` + `timelineService.recordInTx`.
  - Any missing/invalid `memoryId` throws `OrphanEntityLinkError` and rolls back the entire task creation (no orphan task, no silent fallback).
- In `TaskService.updateTask`:
  - Process `removeLinks` then `addLinks` inside the same `BEGIN IMMEDIATE` transaction.
  - For each `linkId` in `removeLinks`: fetch and verify the link exists in the project **and** involves `task:<taskId>` (as source or target); reject foreign links explicitly with `ValidationError` (and missing links with `NotFoundError`), then delete and emit `EntityLinkDeleted`.
  - For each entry in `addLinks`: insert `task:<taskId> --[relation]--> <targetType>:<targetId>` (enforcing `OrphanEntityLinkError`, anti-self-link `ValidationError`, duplicate `ConflictError`, and causal `CycleDetectedError`) and emit `EntityLinkCreated`.

### 2.3 MCP Tool Surface ([registerModelTools.ts](../../src/server/mcp/registerModelTools.ts))

- Expose `linkedMemoryIds` on `task_create` and forward it to `runtime.taskService.createTask`.
- Expose `addLinks` and `removeLinks` on `task_update`, include both in `hasFieldPatch`, and forward them to `runtime.taskService.updateTask`.
- Preserve the exact **37-tool MCP contract** (`25` model + `12` UI-only tools).

### 2.4 Plugin Documentation

- Update [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md) and [plugin/skills/kanban-gravity-v2/SKILL.md](../../plugin/skills/kanban-gravity-v2/SKILL.md) with `linkedMemoryIds`, `addLinks`, `removeLinks`, and the 7 supported relations (`derived_from | implements | relates_to | blocks | evidences | depends_on | refines`).

---

## 3. Verification & Acceptance Criteria

- New MCP `InMemoryTransport` regression suite verifying:
  1. `task_create` with valid `linkedMemoryIds` creates `EntityLink` rows returned by `task_get` and boosts retrieval in `MemoryRetrievalService`.
  2. `task_create` with an invalid `linkedMemoryIds` entry fails with `OrphanEntityLinkError` and rolls back task creation atomically.
  3. `task_update` with polymorphic `addLinks` (`task<->task`, `task<->memory`, `task<->idea`) creates links and rejects orphan targets, duplicates, self-links, and causal cycles.
  4. `task_update` with `removeLinks` removes links belonging to the task and rejects missing or foreign-task link IDs.
  5. Exact 37-tool MCP surface invariant remains unchanged.
- Scoped verification commands: `npm run typecheck`, `npm run lint`, `npm run test:fast`.
