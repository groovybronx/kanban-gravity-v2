import { z } from "zod";
import { ActorTypeSchema, IsoTimestampSchema } from "./common.js";

export const ConversationScopeTypeSchema = z.enum([
  "project",
  "task",
  "idea",
  "memory",
]);
export type ConversationScopeType = z.infer<typeof ConversationScopeTypeSchema>;

export const InstructionDispatchStateSchema = z.enum([
  "queued",
  "sending",
  "delivered",
  "delivery_unknown",
  "acknowledged",
  "failed",
]);
export type InstructionDispatchState = z.infer<
  typeof InstructionDispatchStateSchema
>;

export const ConversationSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  scopeType: ConversationScopeTypeSchema,
  scopeId: z.string().min(1).nullable(),
  title: z.string().max(200).nullable(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type Conversation = z.infer<typeof ConversationSchema>;

export const ConversationMessageSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  conversationId: z.string().min(1),
  authorType: ActorTypeSchema,
  authorId: z.string().min(1),
  content: z.string().min(1).max(32000),
  metadataJson: z.string(),
  idempotencyKey: z.string().min(1).nullable(),
  createdAt: IsoTimestampSchema,
});
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;

export const InstructionDispatchSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  conversationId: z.string().min(1),
  taskId: z.string().min(1).nullable(),
  sessionId: z.string().min(1).nullable(),
  content: z.string().min(1).max(16000),
  state: InstructionDispatchStateSchema,
  attemptCount: z.number().int().min(0),
  lastError: z.string().max(2000).nullable(),
  createdBy: z.string().min(1),
  acknowledgedBy: z.string().min(1).nullable(),
  acknowledgedAt: IsoTimestampSchema.nullable(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type InstructionDispatch = z.infer<typeof InstructionDispatchSchema>;

export const PostConversationMessageInputSchema = z
  .object({
    scopeType: ConversationScopeTypeSchema,
    scopeId: z.string().min(1).nullable().optional(),
    authorType: ActorTypeSchema.default("agent"),
    authorId: z.string().min(1).default("agent"),
    content: z.string().trim().min(1).max(32000),
    metadata: z.record(z.string(), z.unknown()).optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  })
  .strict();
export type PostConversationMessageInput = z.input<
  typeof PostConversationMessageInputSchema
>;

export const ReadConversationInputSchema = z
  .object({
    scopeType: ConversationScopeTypeSchema.optional(),
    scopeId: z.string().min(1).nullable().optional(),
    conversationId: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  })
  .strict();
export type ReadConversationInput = z.input<typeof ReadConversationInputSchema>;

export const QueueInstructionInputSchema = z
  .object({
    conversationId: z.string().min(1).optional(),
    scopeType: ConversationScopeTypeSchema.optional(),
    scopeId: z.string().min(1).nullable().optional(),
    taskId: z.string().min(1).nullable().optional(),
    content: z.string().trim().min(1).max(16000),
    createdBy: z.string().min(1).default("human"),
    postHumanMessage: z.boolean().default(false),
  })
  .strict();
export type QueueInstructionInput = z.input<typeof QueueInstructionInputSchema>;

export const TransitionDispatchInputSchema = z
  .object({
    instructionId: z.string().min(1),
    state: z.enum([
      "sending",
      "delivered",
      "delivery_unknown",
      "acknowledged",
      "failed",
    ]),
    error: z.string().max(2000).optional(),
    allowResendUnknown: z.boolean().default(false),
    actorId: z.string().min(1).optional(),
  })
  .strict();
export type TransitionDispatchInput = z.input<
  typeof TransitionDispatchInputSchema
>;

export const AcknowledgeInstructionInputSchema = z
  .object({
    instructionId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    actor: z.string().min(1).default("agent"),
  })
  .strict();
export type AcknowledgeInstructionInput = z.input<
  typeof AcknowledgeInstructionInputSchema
>;
