import { z } from "zod";
import {
  ActorTypeSchema,
  IdeaStatusSchema,
  IsoTimestampSchema,
  TaskPrioritySchema,
} from "./common.js";
import type { Task } from "./task.js";
import type { EntityLink } from "./entityLink.js";

export const IdeaSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  summary: z.string().max(4000),
  explorationNotes: z.string().max(16000),
  status: IdeaStatusSchema,
  priority: TaskPrioritySchema,
  tags: z.array(z.string().trim().min(1).max(64)),
  pinned: z.boolean(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  archivedAt: IsoTimestampSchema.nullable(),
});
export type Idea = z.infer<typeof IdeaSchema>;

export const CaptureIdeaInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().max(4000).default(""),
    explorationNotes: z.string().max(16000).default(""),
    priority: TaskPrioritySchema.default("medium"),
    tags: z.array(z.string().trim().min(1).max(64)).default([]),
    pinned: z.boolean().default(false),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type CaptureIdeaInput = z.input<typeof CaptureIdeaInputSchema>;

export const UpdateIdeaInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().max(4000).optional(),
    explorationNotes: z.string().max(16000).optional(),
    status: IdeaStatusSchema.optional(),
    priority: TaskPrioritySchema.optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type UpdateIdeaInput = z.input<typeof UpdateIdeaInputSchema>;

export const PromoteIdeaTaskDraftSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(16000).default(""),
    acceptanceCriteria: z.string().max(8000).default(""),
    priority: TaskPrioritySchema.optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    linkedFiles: z.array(z.string().trim().min(1).max(512)).default([]),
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
  })
  .strict();
export type PromoteIdeaTaskDraft = z.input<typeof PromoteIdeaTaskDraftSchema>;

export const PromoteIdeaInputSchema = z
  .object({
    targetColumnId: z.string().min(1).optional(),
    tasks: z.array(PromoteIdeaTaskDraftSchema).min(1),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type PromoteIdeaInput = z.input<typeof PromoteIdeaInputSchema>;

export interface PromoteIdeaResult {
  readonly idea: Idea;
  readonly tasks: ReadonlyArray<Task>;
  readonly links: ReadonlyArray<EntityLink>;
}
