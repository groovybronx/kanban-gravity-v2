import { z } from "zod";
import {
  IsoTimestampSchema,
  KeyPrefixSchema,
  MemoryThemeNameSchema,
  ProjectStatusSchema,
  SlugSchema,
} from "./common.js";

export const ProjectSettingsSchema = z
  .object({
    defaultTokenBudget: z.number().int().min(500).max(128000),
    governedThemes: z.array(MemoryThemeNameSchema),
    autoVerifyOperationalThemes: z.boolean(),
  })
  .strict();
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

export const ProjectSchema = z.object({
  id: z.string().min(1),
  slug: SlugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000),
  status: ProjectStatusSchema,
  workspacePath: z.string().min(1).nullable(),
  keyPrefix: KeyPrefixSchema,
  nextTaskNumber: z.number().int().min(1),
  nextIdeaNumber: z.number().int().min(1),
  projectRevision: z.number().int().min(1),
  settings: ProjectSettingsSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  archivedAt: IsoTimestampSchema.nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const CreateProjectInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    slug: SlugSchema,
    name: z.string().trim().min(1).max(120),
    description: z.string().max(4000).default(""),
    workspacePath: z.string().min(1).nullable().default(null),
    keyPrefix: KeyPrefixSchema,
    settings: ProjectSettingsSchema.partial().strict().optional(),
    actorType: z.enum(["human", "agent", "system"]).default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type CreateProjectInput = z.input<typeof CreateProjectInputSchema>;

export const UpdateProjectInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(4000).optional(),
    workspacePath: z.string().min(1).nullable().optional(),
    settings: ProjectSettingsSchema.partial().strict().optional(),
    actorType: z.enum(["human", "agent", "system"]).default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type UpdateProjectInput = z.input<typeof UpdateProjectInputSchema>;
