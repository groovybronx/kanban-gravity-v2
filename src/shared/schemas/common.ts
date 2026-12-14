import { z } from "zod";

export const ProjectStatusSchema = z.enum(["active", "archived"]);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const WorkflowRoleSchema = z.enum([
  "backlog",
  "active",
  "review",
  "done",
]);
export type WorkflowRole = z.infer<typeof WorkflowRoleSchema>;

export const TaskPrioritySchema = z.enum(["low", "medium", "high", "critical"]);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const IdeaStatusSchema = z.enum([
  "captured",
  "exploring",
  "promoted",
  "archived",
]);
export type IdeaStatus = z.infer<typeof IdeaStatusSchema>;

export const EntityTypeSchema = z.enum(["task", "idea", "memory"]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const EntityLinkRelationSchema = z.enum([
  "derived_from",
  "implements",
  "relates_to",
  "blocks",
  "evidences",
  "depends_on",
  "refines",
]);
export type EntityLinkRelation = z.infer<typeof EntityLinkRelationSchema>;

export const TimelineCategorySchema = z.enum([
  "project",
  "task",
  "idea",
  "memory",
  "decision",
  "session",
  "git",
  "shell",
]);
export type TimelineCategory = z.infer<typeof TimelineCategorySchema>;

export const TimelineSignificanceSchema = z.enum([
  "milestone",
  "normal",
  "audit",
]);
export type TimelineSignificance = z.infer<typeof TimelineSignificanceSchema>;

export const ActorTypeSchema = z.enum(["human", "agent", "system"]);
export type ActorType = z.infer<typeof ActorTypeSchema>;

export const TimelineEntityTypeSchema = z.enum([
  "project",
  "task",
  "idea",
  "memory",
  "session",
  "run",
]);
export type TimelineEntityType = z.infer<typeof TimelineEntityTypeSchema>;

export const MemoryThemeNameSchema = z.enum([
  "architecture",
  "domain_rule",
  "convention",
  "requirement",
  "constraint",
  "reference",
  "troubleshooting",
]);
export type MemoryThemeName = z.infer<typeof MemoryThemeNameSchema>;

export const KeyPrefixSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Z][A-Z0-9]{0,7}$/,
    "keyPrefix must be 1 to 8 uppercase alphanumeric characters starting with A-Z",
  );

export const SlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be lowercase kebab-case");

export const IsoTimestampSchema = z
  .string()
  .datetime({
    offset: true,
    message:
      "Timestamp must be a valid ISO-8601 datetime with timezone offset (e.g. Z)",
  });

export const StageActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("agent_prompt"),
      promptTemplate: z.string().min(1).max(4000),
      description: z.string().max(500).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("shell_command"),
      command: z.string().min(1).max(2000),
      timeoutMs: z.number().int().min(1000).max(300000).optional(),
      description: z.string().max(500).optional(),
    })
    .strict(),
]);
export type StageAction = z.infer<typeof StageActionSchema>;
