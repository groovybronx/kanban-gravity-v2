import { z } from "zod";
import {
  ActorTypeSchema,
  EntityLinkRelationSchema,
  EntityTypeSchema,
  IsoTimestampSchema,
  type EntityLinkRelation,
} from "./common.js";

export const CAUSAL_LINK_RELATIONS: ReadonlySet<EntityLinkRelation> = new Set([
  "derived_from",
  "blocks",
  "depends_on",
]);

export const EntityLinkSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  sourceType: EntityTypeSchema,
  sourceId: z.string().min(1),
  targetType: EntityTypeSchema,
  targetId: z.string().min(1),
  relation: EntityLinkRelationSchema,
  createdBy: z.string().min(1),
  createdAt: IsoTimestampSchema,
});
export type EntityLink = z.infer<typeof EntityLinkSchema>;

export const CreateEntityLinkInputSchema = z
  .object({
    sourceType: EntityTypeSchema,
    sourceId: z.string().min(1),
    targetType: EntityTypeSchema,
    targetId: z.string().min(1),
    relation: EntityLinkRelationSchema,
    actorType: ActorTypeSchema.default("human"),
    actorId: z.string().min(1).default("human"),
  })
  .strict();
export type CreateEntityLinkInput = z.input<typeof CreateEntityLinkInputSchema>;
