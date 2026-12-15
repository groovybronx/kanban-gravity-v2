import { z } from "zod";
import {
  ActorTypeSchema,
  IsoTimestampSchema,
  TimelineCategorySchema,
  TimelineEntityTypeSchema,
  TimelineSignificanceSchema,
} from "./common.js";

export const TimelineEventSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  category: TimelineCategorySchema,
  eventType: z.string().min(1).max(120),
  significance: TimelineSignificanceSchema,
  actorType: ActorTypeSchema,
  actorId: z.string().min(1),
  summary: z.string().min(1).max(1000),
  entityType: TimelineEntityTypeSchema.nullable(),
  entityId: z.string().min(1).nullable(),
  legacyEntityId: z.string().min(1).nullable(),
  sessionId: z.string().min(1).nullable(),
  runId: z.string().min(1).nullable(),
  payloadJson: z.string(),
  createdAt: IsoTimestampSchema,
});
export type TimelineEvent = z.infer<typeof TimelineEventSchema>;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

export const RecordTimelineEventInputSchema = z
  .object({
    projectId: z.string().min(1),
    category: TimelineCategorySchema,
    eventType: z.string().min(1).max(120),
    significance: TimelineSignificanceSchema.default("normal"),
    actorType: ActorTypeSchema.default("system"),
    actorId: z.string().min(1).default("system"),
    summary: z.string().min(1).max(1000),
    entityType: TimelineEntityTypeSchema.nullable().default(null),
    entityId: z.string().min(1).nullable().default(null),
    legacyEntityId: z.string().min(1).nullable().default(null),
    sessionId: z.string().min(1).nullable().default(null),
    runId: z.string().min(1).nullable().default(null),
    payload: z.record(z.string(), JsonValueSchema).default({}),
  })
  .strict();
export type RecordTimelineEventInput = z.input<
  typeof RecordTimelineEventInputSchema
>;

export const ListTimelineInputSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).optional(),
    cursor: z
      .object({
        createdAt: IsoTimestampSchema,
        id: z.string().min(1),
      })
      .strict()
      .optional(),
    category: TimelineCategorySchema.optional(),
    significance: TimelineSignificanceSchema.optional(),
    actorType: ActorTypeSchema.optional(),
    entityType: TimelineEntityTypeSchema.optional(),
    entityId: z.string().min(1).optional(),
  })
  .strict();
export type ListTimelineInput = z.input<typeof ListTimelineInputSchema>;

export interface ListTimelineResult {
  readonly items: ReadonlyArray<TimelineEvent>;
  readonly nextCursor: {
    readonly createdAt: string;
    readonly id: string;
  } | null;
}
