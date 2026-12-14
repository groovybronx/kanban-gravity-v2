import { z } from "zod";
import {
  ActorTypeSchema,
  StageActionSchema,
  WorkflowRoleSchema,
} from "./common.js";

export const WorkflowColumnSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().trim().min(1).max(80),
  role: WorkflowRoleSchema,
  color: z.string().min(1).max(32),
  sortOrder: z.number().int().min(0),
  wipLimit: z.number().int().min(1).max(99).nullable(),
  action: StageActionSchema.nullable(),
});
export type WorkflowColumn = z.infer<typeof WorkflowColumnSchema>;

export const CreateWorkflowColumnInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(80),
    role: WorkflowRoleSchema,
    color: z.string().min(1).max(32).default("#64748b"),
    sortOrder: z.number().int().min(0).optional(),
    wipLimit: z.number().int().min(1).max(99).nullable().default(null),
    action: StageActionSchema.nullable().default(null),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type CreateWorkflowColumnInput = z.input<
  typeof CreateWorkflowColumnInputSchema
>;

export const UpdateWorkflowColumnInputSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    role: WorkflowRoleSchema.optional(),
    color: z.string().min(1).max(32).optional(),
    sortOrder: z.number().int().min(0).optional(),
    wipLimit: z.number().int().min(1).max(99).nullable().optional(),
    action: StageActionSchema.nullable().optional(),
    confirmRoleChange: z.boolean().default(false),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type UpdateWorkflowColumnInput = z.input<
  typeof UpdateWorkflowColumnInputSchema
>;

export const DeleteWorkflowColumnInputSchema = z
  .object({
    reassignToColumnId: z.string().min(1).optional(),
    reassignArchivedToColumnId: z.string().min(1).optional(),
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type DeleteWorkflowColumnInput = z.input<
  typeof DeleteWorkflowColumnInputSchema
>;
