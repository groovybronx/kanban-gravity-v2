import {
  extractPayloadFacets,
  type ContextAvailableCounts,
  type JsonValue,
  type MemoryEntry,
  type Task,
} from "../../shared/schemas/index.js";
import type { AssembledContextBundle } from "../services/ContextAssembler.js";
import { type McpOutputFormat, serializeToolPayload } from "./toolHelpers.js";

/**
 * Strict inline payload ceiling for default agent-facing MCP context responses.
 * Empirical Antigravity `output.txt` spill threshold was measured between
 * 8,796 bytes (inline) and 12,527 bytes (spilled), so 8,192 bytes keeps
 * default orientation strictly inline with safety margin.
 */
export const MAX_INLINE_CONTEXT_BYTES = 8_192;

export interface FlatContextSnapshotV2 {
  readonly snapshotId: string;
  readonly projectId: string;
  readonly project?: Record<string, unknown>;
  readonly checkpoint?: Record<string, unknown>;
  readonly focusedTask?: Record<string, unknown>;
  readonly memory?: ReadonlyArray<Record<string, unknown>>;
  readonly activeTasks?: ReadonlyArray<Record<string, unknown>>;
  readonly availableCounts: ContextAvailableCounts;
  readonly providedCount: number;
  readonly tokenEstimate: number;
  readonly tokenBudget: number;
  readonly truncated: boolean;
  readonly pendingInstructions?: ReadonlyArray<Record<string, unknown>>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recursively strips null, undefined, empty string, and empty array properties
 * to eliminate structural noise for LLM callers while preserving falsy booleans
 * and numeric zeroes.
 */
export function stripEmptyFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown): unknown =>
      stripEmptyFields(item),
    ) as unknown as T;
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === null || entry === undefined || entry === "") {
      continue;
    }
    if (Array.isArray(entry)) {
      if (entry.length === 0) {
        continue;
      }
      out[key] = entry.map((item: unknown): unknown => stripEmptyFields(item));
      continue;
    }
    if (isPlainRecord(entry)) {
      const cleaned = stripEmptyFields(entry);
      if (Object.keys(cleaned).length > 0) {
        out[key] = cleaned;
      }
      continue;
    }
    out[key] = entry;
  }
  return out as T;
}

function parseSerializedRecord(
  raw: string,
  meta: {
    readonly section: string;
    readonly entityType: string;
    readonly entityId: string;
  },
): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      console.error(
        `[ContextSnapshotV2] Expected JSON object in serializedContent for ${meta.section} (${meta.entityType}:${meta.entityId}).`,
      );
      return null;
    }
    return parsed;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[ContextSnapshotV2] Failed to parse serializedContent for ${meta.section} (${meta.entityType}:${meta.entityId}): ${message}`,
    );
    return null;
  }
}

function compactMemoryForContext(
  entry: Record<string, unknown>,
  compactPayloadOnly: boolean,
): Record<string, unknown> {
  if (!compactPayloadOnly) {
    return stripEmptyFields(entry);
  }
  const themeId = typeof entry.themeId === "string" ? entry.themeId : "";
  const payload = isPlainRecord(entry.payload) ? entry.payload : null;
  let summaryCandidate: string | undefined;
  if (payload !== null) {
    const facets = extractPayloadFacets(
      themeId,
      payload as Record<string, JsonValue>,
    );
    if (facets.oneLineSummary.length > 0) {
      summaryCandidate = facets.oneLineSummary;
    } else {
      const fallbackFields = [
        payload.statement,
        payload.standard,
        payload.ruleStatement,
        payload.decision,
        payload.summary,
        payload.goal,
        payload.resolution,
      ];
      summaryCandidate = fallbackFields.find(
        (v): v is string => typeof v === "string" && v.trim().length > 0,
      );
    }
  }
  return stripEmptyFields({
    id: entry.id,
    themeId: entry.themeId,
    title: entry.title,
    reliability: entry.reliability,
    pinned: entry.pinned === true ? true : undefined,
    tags: entry.tags,
    summary:
      typeof summaryCandidate === "string" && summaryCandidate.length > 220
        ? `${summaryCandidate.slice(0, 217)}...`
        : summaryCandidate,
  });
}

function countProvided(snapshot: {
  readonly project?: Record<string, unknown>;
  readonly checkpoint?: Record<string, unknown>;
  readonly focusedTask?: Record<string, unknown>;
  readonly memory: ReadonlyArray<Record<string, unknown>>;
  readonly activeTasks: ReadonlyArray<Record<string, unknown>>;
}): number {
  return (
    (snapshot.project ? 1 : 0) +
    (snapshot.checkpoint ? 1 : 0) +
    (snapshot.focusedTask ? 1 : 0) +
    snapshot.memory.length +
    snapshot.activeTasks.length
  );
}

/**
 * Projects an `AssembledContextBundle` into a flat, non-escaped
 * `ContextSnapshot v2` payload bounded to `maxBytes` (default 8,192 UTF-8
 * bytes) when serialized in the target format.
 */
export function buildFlatContextSnapshotV2(params: {
  readonly snapshotId: string;
  readonly bundle: AssembledContextBundle;
  readonly pendingInstructions?: ReadonlyArray<unknown>;
  readonly checkpointOverride?: Record<string, unknown>;
  readonly omitCheckpoint?: boolean;
  readonly format: McpOutputFormat;
  readonly maxBytes?: number;
  readonly wrapForSizeCheck?: (snapshot: FlatContextSnapshotV2) => unknown;
}): FlatContextSnapshotV2 {
  const maxBytes = params.maxBytes ?? MAX_INLINE_CONTEXT_BYTES;

  let project: Record<string, unknown> | undefined;
  let checkpoint: Record<string, unknown> | undefined =
    params.checkpointOverride !== undefined
      ? stripEmptyFields(params.checkpointOverride)
      : undefined;
  let focusedTask: Record<string, unknown> | undefined;
  const rawMemory: Record<string, unknown>[] = [];
  const activeTasks: Record<string, unknown>[] = [];
  let truncated = params.bundle.truncated;

  for (const item of params.bundle.items) {
    const parsed = parseSerializedRecord(item.serializedContent, {
      section: item.section,
      entityType: item.entityType,
      entityId: item.entityId,
    });
    if (parsed === null) {
      truncated = true;
      continue;
    }
    const cleaned = stripEmptyFields(parsed);
    switch (item.section) {
      case "project_instructions":
        project = cleaned;
        break;
      case "session_checkpoint":
        if (params.checkpointOverride === undefined && !params.omitCheckpoint) {
          checkpoint = cleaned;
        }
        break;
      case "focused_task":
        focusedTask = cleaned;
        break;
      case "project_memory":
        rawMemory.push(cleaned);
        break;
      case "active_tasks":
        activeTasks.push(cleaned);
        break;
      default:
        break;
    }
  }

  let memory: Record<string, unknown>[] = rawMemory.map((entry) =>
    compactMemoryForContext(entry, false),
  );
  const cleanedPending: Record<string, unknown>[] =
    params.pendingInstructions && params.pendingInstructions.length > 0
      ? params.pendingInstructions
          .filter(isPlainRecord)
          .map((item) => stripEmptyFields(item))
      : [];

  const assemble = (): FlatContextSnapshotV2 => ({
    snapshotId: params.snapshotId,
    projectId: params.bundle.projectId,
    ...(project !== undefined ? { project } : {}),
    ...(checkpoint !== undefined ? { checkpoint } : {}),
    ...(focusedTask !== undefined ? { focusedTask } : {}),
    ...(memory.length > 0 ? { memory } : {}),
    ...(activeTasks.length > 0 ? { activeTasks } : {}),
    availableCounts: params.bundle.availableCounts,
    providedCount: countProvided({
      project,
      checkpoint,
      focusedTask,
      memory,
      activeTasks,
    }),
    tokenEstimate: params.bundle.tokenEstimate,
    tokenBudget: params.bundle.tokenBudget,
    truncated,
    ...(cleanedPending.length > 0
      ? { pendingInstructions: cleanedPending }
      : {}),
  });

  const measureBytes = (candidate: FlatContextSnapshotV2): number => {
    const wrapped = params.wrapForSizeCheck
      ? params.wrapForSizeCheck(candidate)
      : candidate;
    return Buffer.byteLength(
      serializeToolPayload(wrapped, params.format),
      "utf8",
    );
  };

  let current = assemble();
  if (measureBytes(current) <= maxBytes) {
    return current;
  }

  // Stage 1: Compact memory payloads to concise summaries before dropping entries.
  // Always mark truncated=true so callers know full memory payloads were compacted.
  if (memory.length > 0) {
    memory = rawMemory.map((entry) => compactMemoryForContext(entry, true));
    truncated = true;
    current = assemble();
    if (measureBytes(current) <= maxBytes) {
      return current;
    }
  }

  // Stage 2: Trim lowest-priority activeTasks (priority 5).
  while (activeTasks.length > 0 && measureBytes(current) > maxBytes) {
    activeTasks.pop();
    truncated = true;
    current = assemble();
  }

  // Stage 3: Trim lowest-priority memory entries (priority 4).
  while (memory.length > 0 && measureBytes(current) > maxBytes) {
    memory.pop();
    truncated = true;
    current = assemble();
  }

  // Stage 4: Bound only long historical lists (pendingInstructions and
  // checkpoint.recentActions) without ever slicing focusedTask.acceptanceCriteria
  // or checkpoint.nextAction/decisions/blockers.
  while (cleanedPending.length > 0 && measureBytes(current) > maxBytes) {
    cleanedPending.pop();
    truncated = true;
    current = assemble();
  }

  if (checkpoint !== undefined && Array.isArray(checkpoint.recentActions)) {
    const actions = [...(checkpoint.recentActions as unknown[])];
    while (actions.length > 0 && measureBytes(current) > maxBytes) {
      actions.pop();
      if (actions.length > 0) {
        checkpoint = { ...checkpoint, recentActions: actions };
      } else {
        const rest: Record<string, unknown> = { ...checkpoint };
        delete rest.recentActions;
        checkpoint = rest;
      }
      truncated = true;
      current = assemble();
    }
  }

  return current;
}

/**
 * Compact index projection for `task_search(detail: "index")`.
 */
export function projectTaskIndex(task: Task): Record<string, unknown> {
  const checklistTotal = task.checklist.length;
  const checklistDone = task.checklist.filter((item) => item.done).length;
  return stripEmptyFields({
    id: task.id,
    title: task.title,
    stageRole: task.stageRole,
    columnId: task.columnId,
    priority: task.priority,
    blocked: task.blocked ? true : undefined,
    tags: task.tags,
    checklistDone: checklistTotal > 0 ? checklistDone : undefined,
    checklistTotal: checklistTotal > 0 ? checklistTotal : undefined,
  });
}

/**
 * Compact agent projection for `memory_query(detail: "entry")` eliminating
 * duplicated metadata between root item and nested `entry.*`.
 */
export function projectFlatMemoryEntryItem(item: {
  readonly id: string;
  readonly themeId: string;
  readonly canonicalKey: string;
  readonly title: string;
  readonly status: string;
  readonly reliability: string;
  readonly tags: ReadonlyArray<string>;
  readonly affectedPaths: ReadonlyArray<string>;
  readonly currentRevision: number;
  readonly oneLineSummary: string;
  readonly openConflictCount: number;
  readonly pinned: boolean;
  readonly score: number;
  readonly entry?: MemoryEntry;
  readonly latestProvenance?: unknown;
}): Record<string, unknown> {
  if (!item.entry) {
    return stripEmptyFields(item);
  }
  return stripEmptyFields({
    id: item.entry.id,
    themeId: item.entry.themeId,
    schemaVersion: item.entry.schemaVersion,
    canonicalKey: item.entry.canonicalKey,
    title: item.entry.title,
    oneLineSummary: item.oneLineSummary,
    status: item.entry.status,
    reliability: item.entry.reliability,
    currentRevision: item.entry.currentRevision,
    pinned: item.entry.pinned ? true : undefined,
    tags: item.entry.tags,
    affectedPaths: item.entry.affectedPaths,
    openConflictCount:
      item.openConflictCount > 0 ? item.openConflictCount : undefined,
    score: item.score,
    payload: item.entry.payload,
    latestProvenance: item.latestProvenance ?? undefined,
    approvedBy: item.entry.approvedBy,
    approvedAt: item.entry.approvedAt,
    supersededById: item.entry.supersededById,
    createdBy: item.entry.createdBy,
    updatedBy: item.entry.updatedBy,
    createdAt: item.entry.createdAt,
    updatedAt: item.entry.updatedAt,
  });
}
