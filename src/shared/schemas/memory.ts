import { z } from "zod";
import { InvalidMemorySchemaError } from "../errors.js";
import {
  ActorTypeSchema,
  IsoTimestampSchema,
  MemoryThemeNameSchema,
  type MemoryThemeName,
} from "./common.js";
import { JsonValueSchema, type JsonValue } from "./timeline.js";

export const JsonObjectSchema = z.record(z.string(), JsonValueSchema);
export const NonEmptyStringSchema = z.string().trim().min(1);
export const TagSchema = z.string().trim().min(1).max(64);

export const MemoryStatusSchema = z.enum([
  "proposed",
  "active",
  "deprecated",
  "superseded",
  "rejected",
]);
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;

export const MemoryReliabilitySchema = z.enum([
  "observed",
  "verified",
  "approved",
]);
export type MemoryReliability = z.infer<typeof MemoryReliabilitySchema>;

export const MemoryApprovalPolicySchema = z.enum([
  "approval_required",
  "verify_with_evidence",
]);
export type MemoryApprovalPolicy = z.infer<typeof MemoryApprovalPolicySchema>;

export const MemoryChangeTypeSchema = z.enum([
  "create",
  "enrich",
  "correct",
  "approve",
  "reject",
  "deprecate",
  "supersede",
  "restore",
]);
export type MemoryChangeType = z.infer<typeof MemoryChangeTypeSchema>;

export const MemoryConflictTypeSchema = z.enum([
  "duplicate_candidate",
  "semantic_contradiction",
  "canonical_key_collision",
]);
export type MemoryConflictType = z.infer<typeof MemoryConflictTypeSchema>;

export const MemoryConflictStatusSchema = z.enum([
  "open",
  "resolved",
  "dismissed",
]);
export type MemoryConflictStatus = z.infer<typeof MemoryConflictStatusSchema>;

export const MemoryChannelSchema = z.enum(["agent_tool", "human_ui"]);
export type MemoryChannel = z.infer<typeof MemoryChannelSchema>;

export const MemoryConflictResolutionSchema = z.enum([
  "supersede_a",
  "supersede_b",
  "merge",
  "dismiss_false_positive",
]);
export type MemoryConflictResolution = z.infer<
  typeof MemoryConflictResolutionSchema
>;

export const MemoryProvenanceSourceTypeSchema = z.enum([
  "task",
  "idea",
  "session",
  "run",
  "git_commit",
  "manual",
  "conflict_resolution",
  "system",
]);
export type MemoryProvenanceSourceType = z.infer<
  typeof MemoryProvenanceSourceTypeSchema
>;

export const MemoryProvenanceSchema = z
  .object({
    sourceType: MemoryProvenanceSourceTypeSchema,
    sourceId: NonEmptyStringSchema,
    taskId: NonEmptyStringSchema.optional(),
    sessionId: NonEmptyStringSchema.optional(),
    runId: NonEmptyStringSchema.optional(),
    commitSha: NonEmptyStringSchema.optional(),
    evidencePaths: z.array(NonEmptyStringSchema).default([]),
    excerpt: z.string().trim().max(500).optional(),
  })
  .strict();
export type MemoryProvenance = z.infer<typeof MemoryProvenanceSchema>;

/**
 * 7 Built-in Theme v1 Payload Schemas
 */
export const ArchitecturePayloadV1Schema = z
  .object({
    component: NonEmptyStringSchema,
    decision: NonEmptyStringSchema,
    alternativesConsidered: z.array(NonEmptyStringSchema).default([]),
    tradeoffs: z.array(NonEmptyStringSchema).default([]),
    constraints: z.array(NonEmptyStringSchema).default([]),
    affectedPaths: z.array(NonEmptyStringSchema).default([]),
  })
  .strict();
export type ArchitecturePayloadV1 = z.infer<typeof ArchitecturePayloadV1Schema>;

export const DomainRulePayloadV1Schema = z
  .object({
    domain: NonEmptyStringSchema,
    ruleName: NonEmptyStringSchema,
    ruleStatement: NonEmptyStringSchema,
    invariants: z.array(NonEmptyStringSchema).default([]),
    exceptions: z.array(NonEmptyStringSchema).default([]),
    examples: z.array(NonEmptyStringSchema).default([]),
  })
  .strict();
export type DomainRulePayloadV1 = z.infer<typeof DomainRulePayloadV1Schema>;

export const ConventionPayloadV1Schema = z
  .object({
    area: NonEmptyStringSchema,
    topic: NonEmptyStringSchema,
    standard: NonEmptyStringSchema,
    rationale: NonEmptyStringSchema,
    enforcementHint: NonEmptyStringSchema.optional(),
  })
  .strict();
export type ConventionPayloadV1 = z.infer<typeof ConventionPayloadV1Schema>;

export const RequirementPayloadV1Schema = z
  .object({
    capability: NonEmptyStringSchema,
    scope: NonEmptyStringSchema,
    goal: NonEmptyStringSchema,
    acceptanceCriteria: z.array(NonEmptyStringSchema).default([]),
    nonGoals: z.array(NonEmptyStringSchema).default([]),
    priority: z.enum(["low", "medium", "high", "critical"]),
  })
  .strict();
export type RequirementPayloadV1 = z.infer<typeof RequirementPayloadV1Schema>;

export const ConstraintPayloadV1Schema = z
  .object({
    kind: z.enum(["technical", "security", "compliance", "runtime"]),
    subject: NonEmptyStringSchema,
    statement: NonEmptyStringSchema,
    impact: NonEmptyStringSchema,
    workaround: NonEmptyStringSchema.optional(),
  })
  .strict();
export type ConstraintPayloadV1 = z.infer<typeof ConstraintPayloadV1Schema>;

export const ReferencePayloadV1Schema = z
  .object({
    topic: NonEmptyStringSchema,
    system: NonEmptyStringSchema.optional(),
    summary: NonEmptyStringSchema,
    keyFacts: z.array(NonEmptyStringSchema).default([]),
    references: z.array(NonEmptyStringSchema).default([]),
  })
  .strict();
export type ReferencePayloadV1 = z.infer<typeof ReferencePayloadV1Schema>;

export const TroubleshootingPayloadV1Schema = z
  .object({
    symptomKey: NonEmptyStringSchema,
    component: NonEmptyStringSchema,
    symptom: NonEmptyStringSchema,
    rootCause: NonEmptyStringSchema,
    resolution: NonEmptyStringSchema,
    prevention: NonEmptyStringSchema,
    affectedPaths: z.array(NonEmptyStringSchema).default([]),
  })
  .strict();
export type TroubleshootingPayloadV1 = z.infer<
  typeof TroubleshootingPayloadV1Schema
>;

export type BuiltInMemoryPayload =
  | ArchitecturePayloadV1
  | DomainRulePayloadV1
  | ConventionPayloadV1
  | RequirementPayloadV1
  | ConstraintPayloadV1
  | ReferencePayloadV1
  | TroubleshootingPayloadV1;

export interface BuiltInThemeDefinition {
  readonly themeId: MemoryThemeName;
  readonly schemaVersion: 1;
  readonly displayName: string;
  readonly description: string;
  readonly approvalPolicy: MemoryApprovalPolicy;
  readonly canonicalKeyFields: ReadonlyArray<string>;
  readonly contradictionCheckFields: ReadonlyArray<string>;
  readonly additiveFields: ReadonlyArray<string>;
  readonly jsonSchema: string;
}

export const BUILT_IN_MEMORY_THEMES: ReadonlyArray<BuiltInThemeDefinition> = [
  {
    themeId: "architecture",
    schemaVersion: 1,
    displayName: "Architecture",
    description:
      "Structural system decisions, boundaries, tradeoffs, and affected paths.",
    approvalPolicy: "approval_required",
    canonicalKeyFields: ["component"],
    contradictionCheckFields: ["component", "decision", "affectedPaths"],
    // Normative fields (e.g. constraints) are changed only via correct.
    additiveFields: ["alternativesConsidered", "tradeoffs", "affectedPaths"],
    jsonSchema: JSON.stringify({
      type: "object",
      required: ["component", "decision"],
      properties: {
        component: { type: "string" },
        decision: { type: "string" },
        alternativesConsidered: { type: "array", items: { type: "string" } },
        tradeoffs: { type: "array", items: { type: "string" } },
        constraints: { type: "array", items: { type: "string" } },
        affectedPaths: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    }),
  },
  {
    themeId: "domain_rule",
    schemaVersion: 1,
    displayName: "Domain Rule",
    description:
      "Authoritative business rules, state invariants, exceptions, and examples.",
    approvalPolicy: "approval_required",
    canonicalKeyFields: ["domain", "ruleName"],
    contradictionCheckFields: ["domain", "ruleName", "ruleStatement"],
    // invariants and exceptions are normative; changed only via correct.
    additiveFields: ["examples"],
    jsonSchema: JSON.stringify({
      type: "object",
      required: ["domain", "ruleName", "ruleStatement"],
      properties: {
        domain: { type: "string" },
        ruleName: { type: "string" },
        ruleStatement: { type: "string" },
        invariants: { type: "array", items: { type: "string" } },
        exceptions: { type: "array", items: { type: "string" } },
        examples: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    }),
  },
  {
    themeId: "convention",
    schemaVersion: 1,
    displayName: "Convention",
    description:
      "Coding standards, naming conventions, and team engineering norms.",
    approvalPolicy: "approval_required",
    canonicalKeyFields: ["area", "topic"],
    contradictionCheckFields: ["area", "topic", "standard"],
    additiveFields: ["enforcementHint"],
    jsonSchema: JSON.stringify({
      type: "object",
      required: ["area", "topic", "standard", "rationale"],
      properties: {
        area: { type: "string" },
        topic: { type: "string" },
        standard: { type: "string" },
        rationale: { type: "string" },
        enforcementHint: { type: "string" },
      },
      additionalProperties: false,
    }),
  },
  {
    themeId: "requirement",
    schemaVersion: 1,
    displayName: "Requirement",
    description:
      "Product and technical capabilities, acceptance criteria, and non-goals.",
    approvalPolicy: "approval_required",
    canonicalKeyFields: ["capability", "scope"],
    contradictionCheckFields: ["capability", "scope", "goal"],
    // acceptanceCriteria and nonGoals are normative; changed only via correct.
    additiveFields: [],
    jsonSchema: JSON.stringify({
      type: "object",
      required: ["capability", "scope", "goal", "priority"],
      properties: {
        capability: { type: "string" },
        scope: { type: "string" },
        goal: { type: "string" },
        acceptanceCriteria: { type: "array", items: { type: "string" } },
        nonGoals: { type: "array", items: { type: "string" } },
        priority: {
          type: "string",
          enum: ["low", "medium", "high", "critical"],
        },
      },
      additionalProperties: false,
    }),
  },
  {
    themeId: "constraint",
    schemaVersion: 1,
    displayName: "Constraint",
    description:
      "Technical, security, compliance, and runtime limits that bind implementation.",
    approvalPolicy: "approval_required",
    canonicalKeyFields: ["kind", "subject"],
    contradictionCheckFields: ["kind", "subject", "statement"],
    additiveFields: ["workaround"],
    jsonSchema: JSON.stringify({
      type: "object",
      required: ["kind", "subject", "statement", "impact"],
      properties: {
        kind: {
          type: "string",
          enum: ["technical", "security", "compliance", "runtime"],
        },
        subject: { type: "string" },
        statement: { type: "string" },
        impact: { type: "string" },
        workaround: { type: "string" },
      },
      additionalProperties: false,
    }),
  },
  {
    themeId: "reference",
    schemaVersion: 1,
    displayName: "Reference",
    description:
      "Factual project references, system notes, key facts, and external links (absorbs V1 Note).",
    approvalPolicy: "verify_with_evidence",
    canonicalKeyFields: ["topic", "system"],
    contradictionCheckFields: ["topic", "system", "summary"],
    additiveFields: ["keyFacts", "references"],
    jsonSchema: JSON.stringify({
      type: "object",
      required: ["topic", "summary"],
      properties: {
        topic: { type: "string" },
        system: { type: "string" },
        summary: { type: "string" },
        keyFacts: { type: "array", items: { type: "string" } },
        references: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    }),
  },
  {
    themeId: "troubleshooting",
    schemaVersion: 1,
    displayName: "Troubleshooting",
    description:
      "Observed failure symptoms, root causes, resolutions, and prevention steps.",
    approvalPolicy: "verify_with_evidence",
    canonicalKeyFields: ["symptomKey", "component"],
    contradictionCheckFields: ["symptomKey", "component", "resolution"],
    additiveFields: ["affectedPaths"],
    jsonSchema: JSON.stringify({
      type: "object",
      required: [
        "symptomKey",
        "component",
        "symptom",
        "rootCause",
        "resolution",
        "prevention",
      ],
      properties: {
        symptomKey: { type: "string" },
        component: { type: "string" },
        symptom: { type: "string" },
        rootCause: { type: "string" },
        resolution: { type: "string" },
        prevention: { type: "string" },
        affectedPaths: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    }),
  },
];

const THEME_PAYLOAD_SCHEMAS_V1: Record<MemoryThemeName, z.ZodTypeAny> = {
  architecture: ArchitecturePayloadV1Schema,
  domain_rule: DomainRulePayloadV1Schema,
  convention: ConventionPayloadV1Schema,
  requirement: RequirementPayloadV1Schema,
  constraint: ConstraintPayloadV1Schema,
  reference: ReferencePayloadV1Schema,
  troubleshooting: TroubleshootingPayloadV1Schema,
};

const BUILT_IN_THEME_MAP = new Map<string, BuiltInThemeDefinition>(
  BUILT_IN_MEMORY_THEMES.map((theme) => [theme.themeId, theme]),
);

export function getBuiltInThemeDefinition(
  themeId: string,
): BuiltInThemeDefinition | undefined {
  return BUILT_IN_THEME_MAP.get(themeId);
}

export function isGovernedThemeId(themeId: string): boolean {
  const def = BUILT_IN_THEME_MAP.get(themeId);
  return def ? def.approvalPolicy === "approval_required" : false;
}

export function validateThemePayload(
  themeId: string,
  schemaVersion: number,
  payload: unknown,
): Record<string, JsonValue> {
  if (schemaVersion !== 1) {
    throw new InvalidMemorySchemaError(
      `Unsupported schemaVersion ${schemaVersion} for theme "${themeId}".`,
      { themeId, schemaVersion },
    );
  }

  const builtInTheme = MemoryThemeNameSchema.safeParse(themeId);
  if (!builtInTheme.success) {
    // Custom extensible theme stored in memory_theme_schemas (POD-07 Option B):
    // require a JSON object payload without rejecting unknown custom fields.
    const objResult = JsonObjectSchema.safeParse(payload);
    if (!objResult.success) {
      throw new InvalidMemorySchemaError(
        `Payload for custom theme "${themeId}" must be a JSON object.`,
        { themeId, schemaVersion },
      );
    }
    return objResult.data;
  }

  const schema = THEME_PAYLOAD_SCHEMAS_V1[builtInTheme.data];
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`,
    );
    throw new InvalidMemorySchemaError(
      `Invalid payload for theme "${themeId}" v${schemaVersion}: ${issues.join("; ")}`,
      { themeId, schemaVersion, issues },
    );
  }

  return parsed.data as Record<string, JsonValue>;
}

/**
 * Pure read-side payload upcaster.
 * Historical MemoryRevision rows preserve their original payloadJson and schemaVersion untouched.
 */
export function upcastPayload(
  themeId: string,
  fromVersion: number,
  toVersion: number,
  payload: Record<string, JsonValue>,
): Record<string, JsonValue> {
  if (fromVersion === toVersion) {
    return payload;
  }
  if (fromVersion > toVersion) {
    throw new InvalidMemorySchemaError(
      `Cannot downcast theme "${themeId}" from v${fromVersion} to v${toVersion}.`,
      { themeId, fromVersion, toVersion },
    );
  }
  // Currently all built-in themes are at v1. Future v1->v2 upcasters plug in here.
  return payload;
}

function slugSegment(value: string): string {
  return value
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function computeCanonicalKey(
  themeId: string,
  payload: Record<string, JsonValue>,
  canonicalKeyFields?: ReadonlyArray<string>,
): string {
  const fields =
    canonicalKeyFields ??
    BUILT_IN_THEME_MAP.get(themeId)?.canonicalKeyFields ??
    Object.keys(payload).slice(0, 2);

  const parts: string[] = [];
  for (const field of fields) {
    const raw = payload[field];
    if (typeof raw === "string" && raw.trim().length > 0) {
      parts.push(slugSegment(raw));
    } else if (typeof raw === "number" || typeof raw === "boolean") {
      parts.push(String(raw));
    }
  }

  if (parts.length === 0) {
    return `${slugSegment(themeId)}:entry`;
  }
  return `${slugSegment(themeId)}:${parts.join(":")}`;
}

function collectStrings(value: JsonValue | undefined): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value as ReadonlyArray<JsonValue>) {
      out.push(...collectStrings(item));
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    const out: string[] = [];
    for (const val of Object.values(value)) {
      out.push(...collectStrings(val));
    }
    return out;
  }
  return [];
}

export function extractPayloadFacets(
  themeId: string,
  payload: Record<string, JsonValue>,
): {
  readonly payloadText: string;
  readonly affectedPaths: ReadonlyArray<string>;
  readonly oneLineSummary: string;
} {
  const rawPaths = payload["affectedPaths"];
  const affectedPaths = Array.isArray(rawPaths)
    ? rawPaths.filter((p): p is string => typeof p === "string")
    : [];

  const textParts: string[] = [];
  for (const [key, val] of Object.entries(payload)) {
    if (key === "affectedPaths") {
      continue;
    }
    textParts.push(...collectStrings(val));
  }
  const payloadText = textParts.join(" ").replace(/\s+/g, " ").trim();

  let summaryCandidate: string;
  switch (themeId) {
    case "architecture":
      summaryCandidate =
        typeof payload["decision"] === "string" ? payload["decision"] : "";
      break;
    case "domain_rule":
      summaryCandidate =
        typeof payload["ruleStatement"] === "string"
          ? payload["ruleStatement"]
          : "";
      break;
    case "convention":
      summaryCandidate =
        typeof payload["standard"] === "string" ? payload["standard"] : "";
      break;
    case "requirement":
      summaryCandidate =
        typeof payload["goal"] === "string" ? payload["goal"] : "";
      break;
    case "constraint":
      summaryCandidate =
        typeof payload["statement"] === "string" ? payload["statement"] : "";
      break;
    case "reference":
      summaryCandidate =
        typeof payload["summary"] === "string" ? payload["summary"] : "";
      break;
    case "troubleshooting":
      summaryCandidate =
        typeof payload["resolution"] === "string" ? payload["resolution"] : "";
      break;
    default:
      summaryCandidate = payloadText;
      break;
  }

  const normalizedSummary = summaryCandidate.replace(/\s+/g, " ").trim();
  const oneLineSummary =
    normalizedSummary.length > 160
      ? `${normalizedSummary.slice(0, 157)}...`
      : normalizedSummary;

  return {
    payloadText,
    affectedPaths,
    oneLineSummary,
  };
}

export function hasConcreteEvidence(provenance: MemoryProvenance): boolean {
  return (
    provenance.evidencePaths.length > 0 ||
    Boolean(provenance.commitSha) ||
    Boolean(provenance.runId)
  );
}

/**
 * Entity Schemas
 */
export const MemoryThemeSchemaRecordSchema = z.object({
  projectId: NonEmptyStringSchema,
  themeId: NonEmptyStringSchema,
  schemaVersion: z.number().int().min(1),
  displayName: NonEmptyStringSchema,
  description: z.string(),
  jsonSchema: z.string(),
  canonicalKeyFields: z.array(NonEmptyStringSchema),
  contradictionCheckFields: z.array(NonEmptyStringSchema),
  approvalPolicy: MemoryApprovalPolicySchema,
  isActive: z.boolean(),
  createdAt: IsoTimestampSchema,
});
export type MemoryThemeSchemaRecord = z.infer<
  typeof MemoryThemeSchemaRecordSchema
>;

export const MemoryEntrySchema = z.object({
  id: NonEmptyStringSchema,
  projectId: NonEmptyStringSchema,
  themeId: NonEmptyStringSchema,
  schemaVersion: z.number().int().min(1),
  canonicalKey: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  payload: JsonObjectSchema,
  tags: z.array(TagSchema),
  affectedPaths: z.array(NonEmptyStringSchema),
  status: MemoryStatusSchema,
  reliability: MemoryReliabilitySchema,
  approvedBy: NonEmptyStringSchema.nullable(),
  approvedAt: IsoTimestampSchema.nullable(),
  supersededById: NonEmptyStringSchema.nullable(),
  currentRevision: z.number().int().min(1),
  pinned: z.boolean(),
  legacyId: NonEmptyStringSchema.nullable(),
  createdBy: NonEmptyStringSchema,
  updatedBy: NonEmptyStringSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const MemoryRevisionSchema = z.object({
  id: NonEmptyStringSchema,
  projectId: NonEmptyStringSchema,
  entryId: NonEmptyStringSchema,
  revisionNumber: z.number().int().min(1),
  schemaVersion: z.number().int().min(1),
  title: NonEmptyStringSchema,
  payload: JsonObjectSchema,
  previousPayload: JsonObjectSchema.nullable(),
  statusAtRevision: MemoryStatusSchema,
  reliabilityAtRevision: MemoryReliabilitySchema,
  changeType: MemoryChangeTypeSchema,
  changeReason: NonEmptyStringSchema,
  actorType: ActorTypeSchema,
  actorId: NonEmptyStringSchema,
  provenance: MemoryProvenanceSchema,
  createdAt: IsoTimestampSchema,
});
export type MemoryRevision = z.infer<typeof MemoryRevisionSchema>;

export const MemoryConflictSchema = z.object({
  id: NonEmptyStringSchema,
  projectId: NonEmptyStringSchema,
  entryAId: NonEmptyStringSchema,
  entryBId: NonEmptyStringSchema,
  conflictType: MemoryConflictTypeSchema,
  reason: NonEmptyStringSchema,
  status: MemoryConflictStatusSchema,
  resolutionNote: z.string().nullable(),
  resolvedBy: NonEmptyStringSchema.nullable(),
  createdAt: IsoTimestampSchema,
  resolvedAt: IsoTimestampSchema.nullable(),
});
export type MemoryConflict = z.infer<typeof MemoryConflictSchema>;

/**
 * Service Operation Input Schemas
 */
export const ProposeMemoryInputSchema = z
  .object({
    themeId: NonEmptyStringSchema,
    schemaVersion: z.number().int().min(1).default(1),
    title: NonEmptyStringSchema.max(200),
    payload: JsonObjectSchema,
    tags: z.array(TagSchema).default([]),
    pinned: z.boolean().default(false),
    replacesEntryId: NonEmptyStringSchema.optional(),
    allowConflictCreation: z.boolean().default(false),
    changeReason: NonEmptyStringSchema.default("Initial memory proposal"),
    idempotencyKey: z.string().min(1).max(128).optional(),
    provenance: MemoryProvenanceSchema,
    actorType: ActorTypeSchema.default("agent"),
    actorId: NonEmptyStringSchema.default("agent"),
    channel: MemoryChannelSchema.default("agent_tool"),
  })
  .strict();
export type ProposeMemoryInput = z.input<typeof ProposeMemoryInputSchema>;

export const MutateMemoryInputSchema = z
  .object({
    entryId: NonEmptyStringSchema,
    op: z.enum(["enrich", "correct", "deprecate", "supersede", "restore"]),
    expectedRevision: z.number().int().min(1).optional(),
    title: NonEmptyStringSchema.max(200).optional(),
    payloadPatch: JsonObjectSchema.optional(),
    tags: z.array(TagSchema).optional(),
    supersededById: NonEmptyStringSchema.optional(),
    targetRevision: z.number().int().min(1).optional(),
    stageProposalIfApprovalRequired: z.boolean().default(true),
    changeReason: NonEmptyStringSchema,
    provenance: MemoryProvenanceSchema,
    actorType: ActorTypeSchema.default("agent"),
    actorId: NonEmptyStringSchema.default("agent"),
    channel: MemoryChannelSchema.default("agent_tool"),
  })
  .strict();
export type MutateMemoryInput = z.input<typeof MutateMemoryInputSchema>;

export const ReviewMemoryInputSchema = z
  .object({
    action: z.enum(["approve", "reject", "deprecate", "resolve_conflict"]),
    entryId: NonEmptyStringSchema.optional(),
    replacesEntryId: NonEmptyStringSchema.optional(),
    conflictId: NonEmptyStringSchema.optional(),
    resolution: MemoryConflictResolutionSchema.optional(),
    mergedPayload: JsonObjectSchema.optional(),
    reason: NonEmptyStringSchema.default("Human review decision"),
    actorId: NonEmptyStringSchema,
    channel: MemoryChannelSchema.default("agent_tool"),
  })
  .strict();
export type ReviewMemoryInput = z.input<typeof ReviewMemoryInputSchema>;

export const QueryMemoryInputSchema = z
  .object({
    query: z.string().optional(),
    themes: z.array(NonEmptyStringSchema).optional(),
    statuses: z.array(MemoryStatusSchema).optional(),
    reliabilities: z.array(MemoryReliabilitySchema).optional(),
    includeObserved: z.boolean().default(false),
    taskId: NonEmptyStringSchema.optional(),
    component: NonEmptyStringSchema.optional(),
    affectedPath: NonEmptyStringSchema.optional(),
    affectedPaths: z.array(NonEmptyStringSchema).optional(),
    tags: z.array(TagSchema).optional(),
    canonicalKey: NonEmptyStringSchema.optional(),
    pinned: z.boolean().optional(),
    detail: z.enum(["index", "entry"]).default("index"),
    includeRevisions: z.boolean().default(false),
    includeConflicts: z.boolean().default(true),
    includeAllOpenConflicts: z.boolean().default(false),
    entryId: NonEmptyStringSchema.optional(),
    limit: z.number().int().min(1).max(50).default(15),
    offset: z.number().int().min(0).default(0),
    tokenBudget: z.number().int().min(200).max(50000).default(6000),
  })
  .strict();
export type QueryMemoryInput = z.input<typeof QueryMemoryInputSchema>;
