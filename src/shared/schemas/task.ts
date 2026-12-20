import { z } from "zod";
import {
  ActorTypeSchema,
  EntityLinkRelationSchema,
  EntityTypeSchema,
  IsoTimestampSchema,
  TaskPrioritySchema,
  WorkflowRoleSchema,
} from "./common.js";

export const TaskChecklistItemSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  taskId: z.string().min(1),
  text: z.string().trim().min(1).max(500),
  done: z.boolean(),
  sortOrder: z.number().int().min(0),
});
export type TaskChecklistItem = z.infer<typeof TaskChecklistItemSchema>;

export const TaskSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  columnId: z.string().min(1),
  /** Derived strictly from parent WorkflowColumn.role; never stored as a competing column. */
  stageRole: WorkflowRoleSchema,
  sortOrder: z.number().int().min(0),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(16000),
  acceptanceCriteria: z.string().max(8000),
  priority: TaskPrioritySchema,
  tags: z.array(z.string().trim().min(1).max(64)),
  linkedFiles: z.array(z.string().trim().min(1).max(512)),
  assignee: z.string().trim().min(1).max(120).nullable(),
  dueDate: IsoTimestampSchema.nullable(),
  blocked: z.boolean(),
  blockerReason: z.string().max(1000).nullable(),
  legacyColumnTitle: z.string().max(80).nullable(),
  legacyColumnRole: WorkflowRoleSchema.nullable(),
  checklist: z.array(TaskChecklistItemSchema),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  archivedAt: IsoTimestampSchema.nullable(),
});
export type Task = z.infer<typeof TaskSchema>;

export const ChecklistOperationSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("add"),
      id: z.string().min(1).optional(),
      text: z.string().trim().min(1).max(500),
      done: z.boolean().default(false),
      sortOrder: z.number().int().min(0).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("toggle"),
      itemId: z.string().min(1),
      done: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("updateText"),
      itemId: z.string().min(1),
      text: z.string().trim().min(1).max(500),
    })
    .strict(),
  z
    .object({
      op: z.literal("remove"),
      itemId: z.string().min(1),
    })
    .strict(),
  z
    .object({
      op: z.literal("reorder"),
      orderedItemIds: z.array(z.string().min(1)),
    })
    .strict(),
]);
export type ChecklistOperation = z.input<typeof ChecklistOperationSchema>;

export const TaskLinkInputSchema = z
  .object({
    targetType: EntityTypeSchema,
    targetId: z.string().trim().min(1),
    relation: EntityLinkRelationSchema.default("relates_to"),
  })
  .strict();
export type TaskLinkInput = z.input<typeof TaskLinkInputSchema>;

export const CreateTaskInputSchema = z
  .object({
    columnId: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(16000).default(""),
    acceptanceCriteria: z.string().max(8000).default(""),
    priority: TaskPrioritySchema.default("medium"),
    tags: z.array(z.string().trim().min(1).max(64)).default([]),
    linkedFiles: z.array(z.string().trim().min(1).max(512)).default([]),
    linkedMemoryIds: z.array(z.string().trim().min(1)).optional(),
    assignee: z.string().trim().min(1).max(120).nullable().default(null),
    dueDate: IsoTimestampSchema.nullable().default(null),
    checklist: z
      .array(
        z
          .object({
            text: z.string().trim().min(1).max(500),
            done: z.boolean().default(false),
          })
          .strict(),
      )
      .default([]),
    idempotencyKey: z.string().min(1).max(128).optional(),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type CreateTaskInput = z.input<typeof CreateTaskInputSchema>;

export const UpdateTaskInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(16000).optional(),
    acceptanceCriteria: z.string().max(8000).optional(),
    priority: TaskPrioritySchema.optional(),
    /** Full replacement of tags (mutually optional with addTags/removeTags). */
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    /** Incremental tag append without clobbering existing tags. */
    addTags: z.array(z.string().trim().min(1).max(64)).optional(),
    /** Incremental tag removal without clobbering remaining tags. */
    removeTags: z.array(z.string().trim().min(1).max(64)).optional(),
    linkedFiles: z.array(z.string().trim().min(1).max(512)).optional(),
    addLinkedFiles: z.array(z.string().trim().min(1).max(512)).optional(),
    removeLinkedFiles: z.array(z.string().trim().min(1).max(512)).optional(),
    assignee: z.string().trim().min(1).max(120).nullable().optional(),
    dueDate: IsoTimestampSchema.nullable().optional(),
    checklistOps: z.array(ChecklistOperationSchema).optional(),
    addLinks: z.array(TaskLinkInputSchema).optional(),
    removeLinks: z.array(z.string().trim().min(1)).optional(),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type UpdateTaskInput = z.input<typeof UpdateTaskInputSchema>;

export const MoveTaskInputSchema = z
  .object({
    targetColumnId: z.string().min(1),
    sortOrder: z.number().int().min(0).optional(),
    confirmDoneMove: z.boolean().default(false),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type MoveTaskInput = z.input<typeof MoveTaskInputSchema>;

export const WipWarningSchema = z.object({
  columnId: z.string().min(1),
  columnTitle: z.string().min(1),
  currentCount: z.number().int().min(1),
  wipLimit: z.number().int().min(1).max(99),
});
export type WipWarning = z.infer<typeof WipWarningSchema>;

export interface MoveTaskResult {
  readonly task: Task;
  readonly wipWarning: WipWarning | null;
}
