import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ApprovalRequiredError,
  CycleDetectedError,
  DuplicateOrConflictError,
  ForbiddenApprovalError,
  InvalidMemorySchemaError,
  InvalidMemoryStateError,
  ValidationError,
  VersionConflictError,
} from "../../shared/errors.js";
import {
  computeCanonicalKey,
  extractPayloadFacets,
  getBuiltInThemeDefinition,
  hasConcreteEvidence,
  MutateMemoryInputSchema,
  ProposeMemoryInputSchema,
  ReviewMemoryInputSchema,
  validateThemePayload,
  type JsonValue,
  type MemoryChangeType,
  type MemoryConflict,
  type MemoryEntry,
  type MemoryProvenance,
  type MemoryReliability,
  type MemoryRevision,
  type MemoryStatus,
  type MutateMemoryInput,
  type ProposeMemoryInput,
  type ReviewMemoryInput,
} from "../../shared/schemas/index.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import type { LinkRepository } from "../storage/repositories/LinkRepository.js";
import type { MemoryRepository } from "../storage/repositories/MemoryRepository.js";
import type { MemoryThemeRepository } from "../storage/repositories/MemoryThemeRepository.js";
import type { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import type { MemoryDedupService } from "./MemoryDedupService.js";
import type { TimelineService } from "./TimelineService.js";
import { assertProjectWritable, parseInput } from "./validation.js";

export interface MemoryMutationHooks {
  readonly onAfterEntryUpdatedInTx?: (
    db: DatabaseSync,
    entryId: string,
  ) => void;
}

export interface ProposeMemoryResult {
  readonly entry: MemoryEntry;
  readonly revision: MemoryRevision;
  readonly conflictsCreated: ReadonlyArray<MemoryConflict>;
  readonly relatedEntryIds: ReadonlyArray<string>;
}

export interface MutateMemoryResult {
  readonly outcome: "updated" | "staged_proposal";
  readonly entry: MemoryEntry;
  readonly revision: MemoryRevision;
  readonly targetEntry?: MemoryEntry;
}

export interface ReviewMemoryResult {
  readonly action: "approve" | "reject" | "deprecate" | "resolve_conflict";
  readonly entry?: MemoryEntry;
  readonly supersededEntry?: MemoryEntry;
  readonly conflict?: MemoryConflict;
}

/**
 * Enforces the registered JSON schema's `required` fields for project-defined
 * (non-built-in) themes. Built-in themes are validated by their Zod schemas.
 */
function assertCustomThemePayloadSchema(
  theme: { readonly themeId: string; readonly jsonSchema: string },
  payload: Record<string, JsonValue>,
): void {
  if (getBuiltInThemeDefinition(theme.themeId)) {
    return;
  }
  let schema: unknown;
  try {
    schema = JSON.parse(theme.jsonSchema);
  } catch {
    throw new InvalidMemorySchemaError(
      `Registered schema for custom theme "${theme.themeId}" is not valid JSON.`,
      { themeId: theme.themeId },
    );
  }
  const required =
    schema !== null &&
    typeof schema === "object" &&
    Array.isArray((schema as { required?: unknown }).required)
      ? (schema as { required: unknown[] }).required
      : [];
  const missing = required.filter(
    (key): key is string =>
      typeof key === "string" && payload[key] === undefined,
  );
  if (missing.length > 0) {
    throw new InvalidMemorySchemaError(
      `Payload for theme "${theme.themeId}" is missing required fields: ${missing.join(", ")}.`,
      { themeId: theme.themeId, missing },
    );
  }
}

function mergeStringArrays(
  existing: JsonValue | undefined,
  incoming: JsonValue | undefined,
): JsonValue[] {
  const base: ReadonlyArray<JsonValue> = Array.isArray(existing)
    ? (existing as ReadonlyArray<JsonValue>)
    : [];
  const added: ReadonlyArray<JsonValue> = Array.isArray(incoming)
    ? (incoming as ReadonlyArray<JsonValue>)
    : [];
  const seen = new Set<string>();
  const out: JsonValue[] = [];
  for (const item of [...base, ...added]) {
    const key = typeof item === "string" ? item : JSON.stringify(item);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export class MemoryService {
  public constructor(
    private readonly txManager: SqliteTransactionManager,
    private readonly projectRepo: ProjectRepository,
    private readonly themeRepo: MemoryThemeRepository,
    private readonly memoryRepo: MemoryRepository,
    private readonly dedupService: MemoryDedupService,
    private readonly timelineService: TimelineService,
    private readonly linkRepo?: LinkRepository,
  ) {}

  /**
   * Opens a semantic_contradiction conflict for each contradicting entry that
   * does not already have an open conflict with `entryId`.
   */
  private insertContradictionConflicts(
    db: DatabaseSync,
    projectId: string,
    entryId: string,
    contradictions: ReadonlyArray<{
      readonly entry: MemoryEntry;
      readonly reason: string;
    }>,
    now: string,
  ): void {
    for (const contradiction of contradictions) {
      if (
        this.memoryRepo.findOpenConflictBetween(
          db,
          projectId,
          entryId,
          contradiction.entry.id,
        )
      ) {
        continue;
      }
      this.memoryRepo.insertConflict(db, {
        id: `mconf_${randomUUID()}`,
        projectId,
        entryAId: contradiction.entry.id,
        entryBId: entryId,
        conflictType: "semantic_contradiction",
        reason: contradiction.reason,
        status: "open",
        resolutionNote: null,
        resolvedBy: null,
        createdAt: now,
        resolvedAt: null,
      });
    }
  }

  /**
   * Operation 1: create (`memory_propose`)
   */
  public async propose(
    projectId: string,
    rawInput: ProposeMemoryInput,
  ): Promise<ProposeMemoryResult> {
    const input = parseInput(
      ProposeMemoryInputSchema,
      rawInput,
      "memory.propose",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);

      if (input.idempotencyKey !== undefined) {
        const existing = this.memoryRepo.findByIdempotencyKey(
          db,
          projectId,
          input.idempotencyKey,
        );
        if (existing !== null) {
          const initialRevision =
            this.memoryRepo.findRevisionByNumber(
              db,
              projectId,
              existing.id,
              1,
            ) ??
            this.memoryRepo.findRevisionByNumber(
              db,
              projectId,
              existing.id,
              existing.currentRevision,
            );
          if (initialRevision !== null) {
            return {
              entry: existing,
              revision: initialRevision,
              conflictsCreated: [],
              relatedEntryIds: [],
            };
          }
        }
      }

      const theme = this.themeRepo.requireTheme(
        db,
        projectId,
        input.themeId,
        input.schemaVersion,
      );

      const validatedPayload = validateThemePayload(
        theme.themeId,
        theme.schemaVersion,
        input.payload,
      );
      assertCustomThemePayloadSchema(theme, validatedPayload);
      const canonicalKey = computeCanonicalKey(
        theme.themeId,
        validatedPayload,
        theme.canonicalKeyFields,
      );
      const facets = extractPayloadFacets(theme.themeId, validatedPayload);

      const dedup = this.dedupService.analyze(db, {
        projectId,
        themeId: theme.themeId,
        canonicalKey,
        title: input.title,
        payload: validatedPayload,
        tags: input.tags,
        excludeEntryId: input.replacesEntryId,
      });

      if (dedup.canonicalCollision !== null && !input.allowConflictCreation) {
        throw new DuplicateOrConflictError(
          `Memory entry with canonicalKey "${canonicalKey}" already exists ("${dedup.canonicalCollision.id}"). Use enrich/correct or set replacesEntryId/forceCreate.`,
          {
            canonicalKey,
            existingEntryId: dedup.canonicalCollision.id,
            existingTitle: dedup.canonicalCollision.title,
          },
        );
      }

      if (
        dedup.duplicateCandidates.length > 0 &&
        !input.allowConflictCreation
      ) {
        const top = dedup.duplicateCandidates[0]!;
        throw new DuplicateOrConflictError(
          `Potential duplicate memory entry detected ("${top.entry.id}": "${top.entry.title}"). Use enrich/correct or set forceCreate.`,
          {
            canonicalKey,
            existingEntryId: top.entry.id,
            existingTitle: top.entry.title,
          },
        );
      }

      const now = new Date().toISOString();
      const entryId = `mem_${randomUUID()}`;
      const isGoverned = theme.approvalPolicy === "approval_required";
      const evidencePresent = hasConcreteEvidence(input.provenance);

      // Replacement drafts stay out of default retrieval until reviewed.
      const status: MemoryStatus =
        isGoverned || input.replacesEntryId ? "proposed" : "active";
      const reliability: MemoryReliability = evidencePresent
        ? "verified"
        : "observed";

      const entry: MemoryEntry = {
        id: entryId,
        projectId,
        themeId: theme.themeId,
        schemaVersion: theme.schemaVersion,
        canonicalKey,
        title: input.title,
        payload: validatedPayload,
        tags: [...new Set(input.tags)],
        affectedPaths: [...facets.affectedPaths],
        status,
        reliability,
        approvedBy: null,
        approvedAt: null,
        supersededById: null,
        currentRevision: 1,
        pinned: input.pinned,
        legacyId: null,
        createdBy: input.actorId,
        updatedBy: input.actorId,
        createdAt: now,
        updatedAt: now,
      };

      const savedEntry = this.memoryRepo.insertEntry(
        db,
        entry,
        facets.payloadText,
        input.idempotencyKey ?? null,
      );

      const revision = this.memoryRepo.insertRevision(db, {
        id: `mrev_${randomUUID()}`,
        projectId,
        entryId: savedEntry.id,
        revisionNumber: 1,
        schemaVersion: savedEntry.schemaVersion,
        title: savedEntry.title,
        payload: savedEntry.payload,
        previousPayload: null,
        statusAtRevision: savedEntry.status,
        reliabilityAtRevision: savedEntry.reliability,
        changeType: "create",
        changeReason: input.changeReason,
        actorType: input.actorType,
        actorId: input.actorId,
        provenance: input.provenance,
        createdAt: now,
      });

      const conflictsCreated: MemoryConflict[] = [];
      for (const contradiction of dedup.contradictions) {
        const existingConflict = this.memoryRepo.findOpenConflictBetween(
          db,
          projectId,
          savedEntry.id,
          contradiction.entry.id,
        );
        if (!existingConflict) {
          conflictsCreated.push(
            this.memoryRepo.insertConflict(db, {
              id: `mconf_${randomUUID()}`,
              projectId,
              entryAId: contradiction.entry.id,
              entryBId: savedEntry.id,
              conflictType: "semantic_contradiction",
              reason: contradiction.reason,
              status: "open",
              resolutionNote: null,
              resolvedBy: null,
              createdAt: now,
              resolvedAt: null,
            }),
          );
        }
      }

      if (
        dedup.canonicalCollision !== null &&
        input.allowConflictCreation &&
        !this.memoryRepo.findOpenConflictBetween(
          db,
          projectId,
          dedup.canonicalCollision.id,
          savedEntry.id,
        )
      ) {
        conflictsCreated.push(
          this.memoryRepo.insertConflict(db, {
            id: `mconf_${randomUUID()}`,
            projectId,
            entryAId: dedup.canonicalCollision.id,
            entryBId: savedEntry.id,
            conflictType: "canonical_key_collision",
            reason: `Canonical key collision on "${canonicalKey}".`,
            status: "open",
            resolutionNote: null,
            resolvedBy: null,
            createdAt: now,
            resolvedAt: null,
          }),
        );
      }

      // Lexical duplicates admitted under allowConflictCreation must be queued
      // for human review, not silently stored.
      if (input.allowConflictCreation) {
        for (const candidate of dedup.duplicateCandidates) {
          if (candidate.entry.id === dedup.canonicalCollision?.id) {
            continue;
          }
          if (
            this.memoryRepo.findOpenConflictBetween(
              db,
              projectId,
              savedEntry.id,
              candidate.entry.id,
            )
          ) {
            continue;
          }
          conflictsCreated.push(
            this.memoryRepo.insertConflict(db, {
              id: `mconf_${randomUUID()}`,
              projectId,
              entryAId: candidate.entry.id,
              entryBId: savedEntry.id,
              conflictType: "duplicate_candidate",
              reason: `Lexical overlap ${candidate.overlapRatio.toFixed(2)} with "${candidate.entry.title}".`,
              status: "open",
              resolutionNote: null,
              resolvedBy: null,
              createdAt: now,
              resolvedAt: null,
            }),
          );
        }
      }

      if (input.replacesEntryId && this.linkRepo) {
        this.memoryRepo.requireById(db, projectId, input.replacesEntryId);
        this.linkRepo.insert(db, {
          id: `lnk_${randomUUID()}`,
          projectId,
          sourceType: "memory",
          sourceId: savedEntry.id,
          targetType: "memory",
          targetId: input.replacesEntryId,
          relation: "refines",
          createdBy: input.actorId,
          createdAt: now,
        });
      }

      this.timelineService.recordInTx(db, {
        projectId,
        category: "memory",
        eventType: "MemoryCreated",
        significance: isGoverned ? "normal" : "audit",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Proposed ${savedEntry.themeId} memory "${savedEntry.title}" (${savedEntry.status}/${savedEntry.reliability}).`,
        entityType: "memory",
        entityId: savedEntry.id,
        payload: {
          themeId: savedEntry.themeId,
          canonicalKey: savedEntry.canonicalKey,
          status: savedEntry.status,
          reliability: savedEntry.reliability,
          conflictCount: conflictsCreated.length,
        },
      });

      return {
        entry: savedEntry,
        revision,
        conflictsCreated,
        relatedEntryIds: dedup.relatedEntries.map((r) => r.id),
      };
    });
  }

  /**
   * Operations 2, 3, 6, 7, 8: enrich, correct, deprecate, supersede, restore (`memory_mutate`)
   */
  public async mutate(
    projectId: string,
    rawInput: MutateMemoryInput,
    hooks?: MemoryMutationHooks,
  ): Promise<MutateMemoryResult> {
    const input = parseInput(
      MutateMemoryInputSchema,
      rawInput,
      "memory.mutate",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const target = this.memoryRepo.requireById(db, projectId, input.entryId);
      // Operations on saved entries must resolve the exact stored schema
      // version even if it has since been retired.
      const theme = this.themeRepo.requireTheme(
        db,
        projectId,
        target.themeId,
        target.schemaVersion,
        { includeInactive: true },
      );

      if (
        input.expectedRevision !== undefined &&
        target.currentRevision !== input.expectedRevision
      ) {
        throw new VersionConflictError(
          target.id,
          input.expectedRevision,
          target.currentRevision,
        );
      }

      const isGoverned = theme.approvalPolicy === "approval_required";
      const isApproved = target.reliability === "approved";
      const isHumanUi = input.channel === "human_ui";
      const now = new Date().toISOString();

      switch (input.op) {
        case "enrich": {
          if (target.status !== "active" && target.status !== "proposed") {
            throw new InvalidMemoryStateError(
              `Cannot enrich memory entry "${target.id}" in status "${target.status}".`,
              { entryId: target.id, status: target.status },
            );
          }

          const patch = input.payloadPatch ?? {};
          const builtInDef = getBuiltInThemeDefinition(theme.themeId);
          const additiveSet = new Set(builtInDef?.additiveFields ?? []);
          const nextPayload: Record<string, JsonValue> = { ...target.payload };

          for (const [key, value] of Object.entries(patch)) {
            if (builtInDef && !additiveSet.has(key)) {
              throw new ApprovalRequiredError(
                `Field "${key}" is normative for theme "${theme.themeId}" and cannot be modified via enrich; use correct instead.`,
                { entryId: target.id, field: key, themeId: theme.themeId },
              );
            }
            const existingVal = nextPayload[key];
            if (Array.isArray(value) || Array.isArray(existingVal)) {
              nextPayload[key] = mergeStringArrays(
                existingVal,
                value as JsonValue,
              );
            } else if (existingVal === undefined || existingVal === null) {
              nextPayload[key] = value;
            } else if (existingVal !== value) {
              throw new ApprovalRequiredError(
                `Enrich cannot overwrite non-empty field "${key}"; use correct instead.`,
                { entryId: target.id, field: key },
              );
            }
          }

          const validated = validateThemePayload(
            theme.themeId,
            theme.schemaVersion,
            nextPayload,
          );
          assertCustomThemePayloadSchema(theme, validated);
          const facets = extractPayloadFacets(theme.themeId, validated);
          const nextTags = input.tags
            ? [...new Set([...target.tags, ...input.tags])]
            : target.tags;

          const nextReliability: MemoryReliability =
            target.reliability === "approved"
              ? "approved"
              : !isGoverned && hasConcreteEvidence(input.provenance)
                ? "verified"
                : target.reliability;

          const nextRevNum = target.currentRevision + 1;
          const updated = this.memoryRepo.updateEntry(
            db,
            {
              ...target,
              payload: validated,
              tags: nextTags,
              affectedPaths: [...facets.affectedPaths],
              reliability: nextReliability,
              currentRevision: nextRevNum,
              updatedBy: input.actorId,
              updatedAt: now,
            },
            facets.payloadText,
          );

          hooks?.onAfterEntryUpdatedInTx?.(db, updated.id);

          const revision = this.memoryRepo.insertRevision(db, {
            id: `mrev_${randomUUID()}`,
            projectId,
            entryId: updated.id,
            revisionNumber: nextRevNum,
            schemaVersion: updated.schemaVersion,
            title: updated.title,
            payload: updated.payload,
            previousPayload: target.payload,
            statusAtRevision: updated.status,
            reliabilityAtRevision: updated.reliability,
            changeType: "enrich",
            changeReason: input.changeReason,
            actorType: input.actorType,
            actorId: input.actorId,
            provenance: input.provenance,
            createdAt: now,
          });

          this.timelineService.recordInTx(db, {
            projectId,
            category: "memory",
            eventType: "MemoryEnriched",
            significance: "audit",
            actorType: input.actorType,
            actorId: input.actorId,
            summary: `Enriched memory "${updated.title}" to revision ${nextRevNum}.`,
            entityType: "memory",
            entityId: updated.id,
            payload: {
              revisionNumber: nextRevNum,
              reliability: updated.reliability,
            },
          });

          return { outcome: "updated", entry: updated, revision };
        }

        case "correct": {
          if (target.status === "superseded" || target.status === "rejected") {
            throw new InvalidMemoryStateError(
              `Cannot correct memory entry "${target.id}" in status "${target.status}".`,
              { entryId: target.id, status: target.status },
            );
          }

          const mergedPayload = {
            ...target.payload,
            ...(input.payloadPatch ?? {}),
          };
          const validated = validateThemePayload(
            theme.themeId,
            theme.schemaVersion,
            mergedPayload,
          );
          const nextTitle = input.title ?? target.title;
          const nextTags = input.tags ?? target.tags;
          const facets = extractPayloadFacets(theme.themeId, validated);
          const nextCanonicalKey = computeCanonicalKey(
            theme.themeId,
            validated,
            theme.canonicalKeyFields,
          );

          // Run the same duplicate/contradiction analysis as propose, excluding
          // only the entry being corrected.
          const correctionDedup = this.dedupService.analyze(db, {
            projectId,
            themeId: theme.themeId,
            canonicalKey: nextCanonicalKey,
            title: nextTitle,
            payload: validated,
            tags: nextTags,
            excludeEntryId: target.id,
          });
          if (
            correctionDedup.canonicalCollision !== null &&
            nextCanonicalKey !== target.canonicalKey
          ) {
            throw new DuplicateOrConflictError(
              `Correction would make canonicalKey "${nextCanonicalKey}" collide with existing entry "${correctionDedup.canonicalCollision.id}". Use enrich or supersede instead.`,
              {
                canonicalKey: nextCanonicalKey,
                existingEntryId: correctionDedup.canonicalCollision.id,
                existingTitle: correctionDedup.canonicalCollision.title,
              },
            );
          }

          if ((isGoverned || isApproved) && !isHumanUi) {
            if (!input.stageProposalIfApprovalRequired) {
              throw new ApprovalRequiredError(
                `Correcting ${isApproved ? "approved" : "governed"} memory "${target.id}" requires human approval.`,
                { entryId: target.id, themeId: target.themeId },
              );
            }

            const proposalId = `mem_${randomUUID()}`;
            const proposalReliability: MemoryReliability = hasConcreteEvidence(
              input.provenance,
            )
              ? "verified"
              : "observed";

            const proposalEntry = this.memoryRepo.insertEntry(
              db,
              {
                id: proposalId,
                projectId,
                themeId: target.themeId,
                schemaVersion: target.schemaVersion,
                canonicalKey: nextCanonicalKey,
                title: nextTitle,
                payload: validated,
                tags: [...new Set(nextTags)],
                affectedPaths: [...facets.affectedPaths],
                status: "proposed",
                reliability: proposalReliability,
                approvedBy: null,
                approvedAt: null,
                supersededById: null,
                currentRevision: 1,
                pinned: target.pinned,
                legacyId: null,
                createdBy: input.actorId,
                updatedBy: input.actorId,
                createdAt: now,
                updatedAt: now,
              },
              facets.payloadText,
            );

            const proposalRevision = this.memoryRepo.insertRevision(db, {
              id: `mrev_${randomUUID()}`,
              projectId,
              entryId: proposalEntry.id,
              revisionNumber: 1,
              schemaVersion: proposalEntry.schemaVersion,
              title: proposalEntry.title,
              payload: proposalEntry.payload,
              previousPayload: target.payload,
              statusAtRevision: proposalEntry.status,
              reliabilityAtRevision: proposalEntry.reliability,
              changeType: "create",
              changeReason: `Correction proposal for ${target.id}: ${input.changeReason}`,
              actorType: input.actorType,
              actorId: input.actorId,
              provenance: input.provenance,
              createdAt: now,
            });

            this.insertContradictionConflicts(
              db,
              projectId,
              proposalEntry.id,
              correctionDedup.contradictions,
              now,
            );

            if (this.linkRepo) {
              this.linkRepo.insert(db, {
                id: `lnk_${randomUUID()}`,
                projectId,
                sourceType: "memory",
                sourceId: proposalEntry.id,
                targetType: "memory",
                targetId: target.id,
                relation: "refines",
                createdBy: input.actorId,
                createdAt: now,
              });
            }

            this.timelineService.recordInTx(db, {
              projectId,
              category: "memory",
              eventType: "MemoryCorrectionProposed",
              significance: "normal",
              actorType: input.actorType,
              actorId: input.actorId,
              summary: `Staged correction proposal "${proposalEntry.title}" for "${target.id}".`,
              entityType: "memory",
              entityId: proposalEntry.id,
              payload: { targetEntryId: target.id },
            });

            return {
              outcome: "staged_proposal",
              entry: proposalEntry,
              revision: proposalRevision,
              targetEntry: target,
            };
          }

          const nextRevNum = target.currentRevision + 1;
          const nextReliability: MemoryReliability = isApproved
            ? "approved"
            : hasConcreteEvidence(input.provenance)
              ? "verified"
              : target.reliability;

          const updated = this.memoryRepo.updateEntry(
            db,
            {
              ...target,
              canonicalKey: nextCanonicalKey,
              title: nextTitle,
              payload: validated,
              tags: [...new Set(nextTags)],
              affectedPaths: [...facets.affectedPaths],
              reliability: nextReliability,
              currentRevision: nextRevNum,
              updatedBy: input.actorId,
              updatedAt: now,
            },
            facets.payloadText,
          );

          hooks?.onAfterEntryUpdatedInTx?.(db, updated.id);

          const revision = this.memoryRepo.insertRevision(db, {
            id: `mrev_${randomUUID()}`,
            projectId,
            entryId: updated.id,
            revisionNumber: nextRevNum,
            schemaVersion: updated.schemaVersion,
            title: updated.title,
            payload: updated.payload,
            previousPayload: target.payload,
            statusAtRevision: updated.status,
            reliabilityAtRevision: updated.reliability,
            changeType: "correct",
            changeReason: input.changeReason,
            actorType: input.actorType,
            actorId: input.actorId,
            provenance: input.provenance,
            createdAt: now,
          });

          this.insertContradictionConflicts(
            db,
            projectId,
            updated.id,
            correctionDedup.contradictions,
            now,
          );

          this.timelineService.recordInTx(db, {
            projectId,
            category: "memory",
            eventType: "MemoryCorrected",
            significance: "normal",
            actorType: input.actorType,
            actorId: input.actorId,
            summary: `Corrected memory "${updated.title}" to revision ${nextRevNum}.`,
            entityType: "memory",
            entityId: updated.id,
            payload: { revisionNumber: nextRevNum },
          });

          return { outcome: "updated", entry: updated, revision };
        }

        case "deprecate": {
          if (target.status !== "active") {
            throw new InvalidMemoryStateError(
              `Only active memory entries can be deprecated (current: "${target.status}").`,
              { entryId: target.id, status: target.status },
            );
          }
          if ((isGoverned || isApproved) && !isHumanUi) {
            throw new ApprovalRequiredError(
              `Deprecating ${isApproved ? "approved" : "governed"} memory "${target.id}" requires human approval.`,
              { entryId: target.id },
            );
          }

          const nextRevNum = target.currentRevision + 1;
          const facets = extractPayloadFacets(theme.themeId, target.payload);
          const updated = this.memoryRepo.updateEntry(
            db,
            {
              ...target,
              status: "deprecated",
              currentRevision: nextRevNum,
              updatedBy: input.actorId,
              updatedAt: now,
            },
            facets.payloadText,
          );

          hooks?.onAfterEntryUpdatedInTx?.(db, updated.id);

          const revision = this.memoryRepo.insertRevision(db, {
            id: `mrev_${randomUUID()}`,
            projectId,
            entryId: updated.id,
            revisionNumber: nextRevNum,
            schemaVersion: updated.schemaVersion,
            title: updated.title,
            payload: updated.payload,
            previousPayload: target.payload,
            statusAtRevision: updated.status,
            reliabilityAtRevision: updated.reliability,
            changeType: "deprecate",
            changeReason: input.changeReason,
            actorType: input.actorType,
            actorId: input.actorId,
            provenance: input.provenance,
            createdAt: now,
          });

          this.timelineService.recordInTx(db, {
            projectId,
            category: "memory",
            eventType: "MemoryDeprecated",
            significance: "normal",
            actorType: input.actorType,
            actorId: input.actorId,
            summary: `Deprecated memory "${updated.title}".`,
            entityType: "memory",
            entityId: updated.id,
            payload: { reason: input.changeReason },
          });

          return { outcome: "updated", entry: updated, revision };
        }

        case "supersede": {
          if (!input.supersededById) {
            throw new ValidationError(
              "supersededById is required for supersede operation.",
              { entryId: target.id },
            );
          }
          if (target.status !== "active" && target.status !== "proposed") {
            throw new InvalidMemoryStateError(
              `Cannot supersede memory "${target.id}" from status "${target.status}".`,
              { entryId: target.id, status: target.status },
            );
          }
          if ((isGoverned || isApproved) && !isHumanUi) {
            throw new ApprovalRequiredError(
              `Superseding ${isApproved ? "approved" : "governed"} memory "${target.id}" requires human approval.`,
              { entryId: target.id },
            );
          }
          if (target.reliability === "observed") {
            throw new InvalidMemoryStateError(
              `Cannot mark an "observed" memory entry as "superseded"; deprecate or verify it first.`,
              { entryId: target.id, reliability: target.reliability },
            );
          }

          const successor = this.memoryRepo.requireById(
            db,
            projectId,
            input.supersededById,
          );
          if (
            this.memoryRepo.isSupersededReachable(
              db,
              projectId,
              successor.id,
              target.id,
            )
          ) {
            throw new CycleDetectedError(target.id, successor.id, "supersedes");
          }
          if (
            successor.status !== "active" ||
            (successor.reliability !== "verified" &&
              successor.reliability !== "approved")
          ) {
            throw new InvalidMemoryStateError(
              `Successor "${successor.id}" must be active and verified or approved before it can replace "${target.id}" (current: ${successor.status}/${successor.reliability}).`,
              {
                entryId: target.id,
                successorId: successor.id,
                status: successor.status,
                reliability: successor.reliability,
              },
            );
          }

          const nextRevNum = target.currentRevision + 1;
          const facets = extractPayloadFacets(theme.themeId, target.payload);
          const updated = this.memoryRepo.updateEntry(
            db,
            {
              ...target,
              status: "superseded",
              supersededById: successor.id,
              currentRevision: nextRevNum,
              updatedBy: input.actorId,
              updatedAt: now,
            },
            facets.payloadText,
          );

          hooks?.onAfterEntryUpdatedInTx?.(db, updated.id);

          const revision = this.memoryRepo.insertRevision(db, {
            id: `mrev_${randomUUID()}`,
            projectId,
            entryId: updated.id,
            revisionNumber: nextRevNum,
            schemaVersion: updated.schemaVersion,
            title: updated.title,
            payload: updated.payload,
            previousPayload: target.payload,
            statusAtRevision: updated.status,
            reliabilityAtRevision: updated.reliability,
            changeType: "supersede",
            changeReason: input.changeReason,
            actorType: input.actorType,
            actorId: input.actorId,
            provenance: input.provenance,
            createdAt: now,
          });

          this.timelineService.recordInTx(db, {
            projectId,
            category: "memory",
            eventType: "MemorySuperseded",
            significance: "normal",
            actorType: input.actorType,
            actorId: input.actorId,
            summary: `Superseded memory "${updated.title}" by "${successor.id}".`,
            entityType: "memory",
            entityId: updated.id,
            payload: { supersededById: successor.id },
          });

          return { outcome: "updated", entry: updated, revision };
        }

        case "restore": {
          if (
            target.status !== "deprecated" &&
            target.status !== "rejected" &&
            target.status !== "active"
          ) {
            throw new InvalidMemoryStateError(
              `Cannot restore memory "${target.id}" from status "${target.status}".`,
              { entryId: target.id, status: target.status },
            );
          }
          if (
            (isGoverned || isApproved || target.status === "rejected") &&
            !isHumanUi
          ) {
            const qualification =
              target.status === "rejected"
                ? "rejected"
                : isApproved
                  ? "approved"
                  : "governed";
            throw new ApprovalRequiredError(
              `Restoring ${qualification} memory "${target.id}" requires human approval.`,
              { entryId: target.id, status: target.status },
            );
          }

          const revNumToRestore =
            input.targetRevision ?? target.currentRevision;
          const historicalRev = this.memoryRepo.requireRevision(
            db,
            projectId,
            target.id,
            revNumToRestore,
          );

          const validated = validateThemePayload(
            theme.themeId,
            historicalRev.schemaVersion,
            historicalRev.payload,
          );
          const facets = extractPayloadFacets(theme.themeId, validated);
          const restoredCanonicalKey = computeCanonicalKey(
            theme.themeId,
            validated,
            theme.canonicalKeyFields,
          );
          if (restoredCanonicalKey !== target.canonicalKey) {
            const collision =
              this.memoryRepo.findActiveOrProposedByCanonicalKey(
                db,
                projectId,
                theme.themeId,
                restoredCanonicalKey,
                target.id,
              );
            if (collision !== null) {
              throw new DuplicateOrConflictError(
                `Restored payload's canonicalKey "${restoredCanonicalKey}" collides with existing entry "${collision.id}".`,
                {
                  canonicalKey: restoredCanonicalKey,
                  existingEntryId: collision.id,
                },
              );
            }
          }
          const nextRevNum = target.currentRevision + 1;

          const updated = this.memoryRepo.updateEntry(
            db,
            {
              ...target,
              canonicalKey: restoredCanonicalKey,
              title: historicalRev.title,
              payload: validated,
              affectedPaths: [...facets.affectedPaths],
              status: "active",
              currentRevision: nextRevNum,
              updatedBy: input.actorId,
              updatedAt: now,
            },
            facets.payloadText,
          );

          hooks?.onAfterEntryUpdatedInTx?.(db, updated.id);

          const revision = this.memoryRepo.insertRevision(db, {
            id: `mrev_${randomUUID()}`,
            projectId,
            entryId: updated.id,
            revisionNumber: nextRevNum,
            schemaVersion: updated.schemaVersion,
            title: updated.title,
            payload: updated.payload,
            previousPayload: target.payload,
            statusAtRevision: updated.status,
            reliabilityAtRevision: updated.reliability,
            changeType: "restore",
            changeReason: input.changeReason,
            actorType: input.actorType,
            actorId: input.actorId,
            provenance: input.provenance,
            createdAt: now,
          });

          this.timelineService.recordInTx(db, {
            projectId,
            category: "memory",
            eventType: "MemoryRestored",
            significance: "normal",
            actorType: input.actorType,
            actorId: input.actorId,
            summary: `Restored memory "${updated.title}" from revision ${revNumToRestore} as revision ${nextRevNum}.`,
            entityType: "memory",
            entityId: updated.id,
            payload: {
              restoredFromRevision: revNumToRestore,
              revisionNumber: nextRevNum,
            },
          });

          return { outcome: "updated", entry: updated, revision };
        }
      }
    });
  }

  /**
   * Operations 4, 5, 9: approve, reject, resolve_conflict (`ui_memory_review`, human_ui only)
   */
  public async review(
    projectId: string,
    rawInput: ReviewMemoryInput,
  ): Promise<ReviewMemoryResult> {
    const input = parseInput(
      ReviewMemoryInputSchema,
      rawInput,
      "memory.review",
    );

    if (input.channel !== "human_ui") {
      throw new ForbiddenApprovalError(
        `Memory review action "${input.action}" is restricted to the privileged human UI channel.`,
        { action: input.action, channel: input.channel },
      );
    }

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const now = new Date().toISOString();
      const reviewProvenance: MemoryProvenance = {
        sourceType: "manual",
        sourceId: input.actorId,
        evidencePaths: [],
        excerpt: input.reason.slice(0, 500),
      };

      if (input.action === "approve") {
        if (!input.entryId) {
          throw new ValidationError("entryId is required for approve action.");
        }
        const entry = this.memoryRepo.requireById(db, projectId, input.entryId);
        if (entry.status !== "proposed" && entry.status !== "active") {
          throw new InvalidMemoryStateError(
            `Cannot approve memory "${entry.id}" in status "${entry.status}".`,
            { entryId: entry.id, status: entry.status },
          );
        }

        // The predecessor is bound when the proposal is staged (refines link).
        // Resolve it from storage and reject a mismatched caller-supplied ID.
        const storedPredecessorId =
          this.linkRepo
            ?.listForEntity(db, projectId, "memory", entry.id)
            .find(
              (link) =>
                link.relation === "refines" &&
                link.sourceType === "memory" &&
                link.sourceId === entry.id &&
                link.targetType === "memory",
            )?.targetId ?? null;
        if (
          input.replacesEntryId &&
          storedPredecessorId !== null &&
          input.replacesEntryId !== storedPredecessorId
        ) {
          throw new ValidationError(
            `replacesEntryId "${input.replacesEntryId}" does not match the predecessor "${storedPredecessorId}" bound to entry "${entry.id}".`,
            { entryId: entry.id, replacesEntryId: input.replacesEntryId },
          );
        }
        const predecessorId =
          storedPredecessorId ?? input.replacesEntryId ?? null;

        const nextRevNum = entry.currentRevision + 1;
        const facets = extractPayloadFacets(entry.themeId, entry.payload);
        const approved = this.memoryRepo.updateEntry(
          db,
          {
            ...entry,
            status: "active",
            reliability: "approved",
            approvedBy: input.actorId,
            approvedAt: now,
            currentRevision: nextRevNum,
            updatedBy: input.actorId,
            updatedAt: now,
          },
          facets.payloadText,
        );

        this.memoryRepo.insertRevision(db, {
          id: `mrev_${randomUUID()}`,
          projectId,
          entryId: approved.id,
          revisionNumber: nextRevNum,
          schemaVersion: approved.schemaVersion,
          title: approved.title,
          payload: approved.payload,
          previousPayload: entry.payload,
          statusAtRevision: approved.status,
          reliabilityAtRevision: approved.reliability,
          changeType: "approve",
          changeReason: input.reason,
          actorType: "human",
          actorId: input.actorId,
          provenance: reviewProvenance,
          createdAt: now,
        });

        let supersededEntry: MemoryEntry | undefined;
        if (predecessorId !== null) {
          const prev = this.memoryRepo.requireById(
            db,
            projectId,
            predecessorId,
          );
          if (
            this.memoryRepo.isSupersededReachable(
              db,
              projectId,
              approved.id,
              prev.id,
            )
          ) {
            throw new CycleDetectedError(prev.id, approved.id, "supersedes");
          }
          const prevFacets = extractPayloadFacets(prev.themeId, prev.payload);
          const prevNextRev = prev.currentRevision + 1;
          const nextPrevStatus: MemoryStatus =
            prev.reliability === "observed" ? "deprecated" : "superseded";
          const nextChangeType: MemoryChangeType =
            prev.reliability === "observed" ? "deprecate" : "supersede";

          supersededEntry = this.memoryRepo.updateEntry(
            db,
            {
              ...prev,
              status: nextPrevStatus,
              supersededById:
                nextPrevStatus === "superseded"
                  ? approved.id
                  : prev.supersededById,
              currentRevision: prevNextRev,
              updatedBy: input.actorId,
              updatedAt: now,
            },
            prevFacets.payloadText,
          );

          this.memoryRepo.insertRevision(db, {
            id: `mrev_${randomUUID()}`,
            projectId,
            entryId: supersededEntry.id,
            revisionNumber: prevNextRev,
            schemaVersion: supersededEntry.schemaVersion,
            title: supersededEntry.title,
            payload: supersededEntry.payload,
            previousPayload: prev.payload,
            statusAtRevision: supersededEntry.status,
            reliabilityAtRevision: supersededEntry.reliability,
            changeType: nextChangeType,
            changeReason: `Replaced by approved entry ${approved.id}: ${input.reason}`,
            actorType: "human",
            actorId: input.actorId,
            provenance: reviewProvenance,
            createdAt: now,
          });
        }

        this.timelineService.recordInTx(db, {
          projectId,
          category: "memory",
          eventType: "MemoryApproved",
          significance: "milestone",
          actorType: "human",
          actorId: input.actorId,
          summary: `Approved ${approved.themeId} memory "${approved.title}".`,
          entityType: "memory",
          entityId: approved.id,
          payload: {
            replacesEntryId: input.replacesEntryId ?? null,
          },
        });

        return { action: "approve", entry: approved, supersededEntry };
      }

      if (input.action === "reject") {
        if (!input.entryId) {
          throw new ValidationError("entryId is required for reject action.");
        }
        const entry = this.memoryRepo.requireById(db, projectId, input.entryId);
        if (entry.status !== "proposed") {
          throw new InvalidMemoryStateError(
            `Only proposed memory entries can be rejected (current: "${entry.status}").`,
            { entryId: entry.id, status: entry.status },
          );
        }

        const nextRevNum = entry.currentRevision + 1;
        const facets = extractPayloadFacets(entry.themeId, entry.payload);
        const rejected = this.memoryRepo.updateEntry(
          db,
          {
            ...entry,
            status: "rejected",
            currentRevision: nextRevNum,
            updatedBy: input.actorId,
            updatedAt: now,
          },
          facets.payloadText,
        );

        this.memoryRepo.insertRevision(db, {
          id: `mrev_${randomUUID()}`,
          projectId,
          entryId: rejected.id,
          revisionNumber: nextRevNum,
          schemaVersion: rejected.schemaVersion,
          title: rejected.title,
          payload: rejected.payload,
          previousPayload: entry.payload,
          statusAtRevision: rejected.status,
          reliabilityAtRevision: rejected.reliability,
          changeType: "reject",
          changeReason: input.reason,
          actorType: "human",
          actorId: input.actorId,
          provenance: reviewProvenance,
          createdAt: now,
        });

        this.timelineService.recordInTx(db, {
          projectId,
          category: "memory",
          eventType: "MemoryRejected",
          significance: "normal",
          actorType: "human",
          actorId: input.actorId,
          summary: `Rejected proposed memory "${rejected.title}".`,
          entityType: "memory",
          entityId: rejected.id,
          payload: { reason: input.reason },
        });

        return { action: "reject", entry: rejected };
      }

      if (input.action === "deprecate") {
        if (!input.entryId) {
          throw new ValidationError(
            "entryId is required for deprecate action.",
          );
        }
        const entry = this.memoryRepo.requireById(db, projectId, input.entryId);
        if (entry.status !== "active") {
          throw new InvalidMemoryStateError(
            `Only active memory entries can be deprecated (current: "${entry.status}"). Use "reject" for proposed drafts.`,
            { entryId: entry.id, status: entry.status },
          );
        }

        const nextRevNum = entry.currentRevision + 1;
        const facets = extractPayloadFacets(entry.themeId, entry.payload);
        const deprecated = this.memoryRepo.updateEntry(
          db,
          {
            ...entry,
            status: "deprecated",
            currentRevision: nextRevNum,
            updatedBy: input.actorId,
            updatedAt: now,
          },
          facets.payloadText,
        );

        this.memoryRepo.insertRevision(db, {
          id: `mrev_${randomUUID()}`,
          projectId,
          entryId: deprecated.id,
          revisionNumber: nextRevNum,
          schemaVersion: deprecated.schemaVersion,
          title: deprecated.title,
          payload: deprecated.payload,
          previousPayload: entry.payload,
          statusAtRevision: deprecated.status,
          reliabilityAtRevision: deprecated.reliability,
          changeType: "deprecate",
          changeReason: input.reason,
          actorType: "human",
          actorId: input.actorId,
          provenance: reviewProvenance,
          createdAt: now,
        });

        this.timelineService.recordInTx(db, {
          projectId,
          category: "memory",
          eventType: "MemoryDeprecated",
          significance: "normal",
          actorType: "human",
          actorId: input.actorId,
          summary: `Deprecated memory "${deprecated.title}".`,
          entityType: "memory",
          entityId: deprecated.id,
          payload: { reason: input.reason },
        });

        return { action: "deprecate", entry: deprecated };
      }

      // resolve_conflict
      if (!input.conflictId || !input.resolution) {
        throw new ValidationError(
          "conflictId and resolution are required for resolve_conflict action.",
        );
      }

      const conflict = this.memoryRepo.requireConflictById(
        db,
        projectId,
        input.conflictId,
      );
      if (conflict.status !== "open") {
        throw new InvalidMemoryStateError(
          `Memory conflict "${conflict.id}" is already "${conflict.status}".`,
          { conflictId: conflict.id, status: conflict.status },
        );
      }

      const entryA = this.memoryRepo.requireById(
        db,
        projectId,
        conflict.entryAId,
      );
      const entryB = this.memoryRepo.requireById(
        db,
        projectId,
        conflict.entryBId,
      );
      const conflictProvenance: MemoryProvenance = {
        sourceType: "conflict_resolution",
        sourceId: conflict.id,
        evidencePaths: [],
        excerpt: input.reason.slice(0, 500),
      };

      let resultingEntry: MemoryEntry | undefined;
      let supersededEntry: MemoryEntry | undefined;

      if (
        input.resolution === "supersede_a" ||
        input.resolution === "supersede_b"
      ) {
        const winner = input.resolution === "supersede_a" ? entryB : entryA;
        const loser = input.resolution === "supersede_a" ? entryA : entryB;
        if (
          loser.reliability !== "observed" &&
          this.memoryRepo.isSupersededReachable(
            db,
            projectId,
            winner.id,
            loser.id,
          )
        ) {
          throw new CycleDetectedError(loser.id, winner.id, "supersedes");
        }

        const winnerFacets = extractPayloadFacets(
          winner.themeId,
          winner.payload,
        );
        const winnerRev = winner.currentRevision + 1;
        resultingEntry = this.memoryRepo.updateEntry(
          db,
          {
            ...winner,
            status: "active",
            reliability: "approved",
            approvedBy: input.actorId,
            approvedAt: now,
            currentRevision: winnerRev,
            updatedBy: input.actorId,
            updatedAt: now,
          },
          winnerFacets.payloadText,
        );
        this.memoryRepo.insertRevision(db, {
          id: `mrev_${randomUUID()}`,
          projectId,
          entryId: resultingEntry.id,
          revisionNumber: winnerRev,
          schemaVersion: resultingEntry.schemaVersion,
          title: resultingEntry.title,
          payload: resultingEntry.payload,
          previousPayload: winner.payload,
          statusAtRevision: resultingEntry.status,
          reliabilityAtRevision: resultingEntry.reliability,
          changeType: "approve",
          changeReason: `Conflict ${conflict.id} resolved (${input.resolution}): ${input.reason}`,
          actorType: "human",
          actorId: input.actorId,
          provenance: conflictProvenance,
          createdAt: now,
        });

        const loserFacets = extractPayloadFacets(loser.themeId, loser.payload);
        const loserRev = loser.currentRevision + 1;
        const loserStatus: MemoryStatus =
          loser.reliability === "observed" ? "deprecated" : "superseded";
        const loserChangeType: MemoryChangeType =
          loser.reliability === "observed" ? "deprecate" : "supersede";

        supersededEntry = this.memoryRepo.updateEntry(
          db,
          {
            ...loser,
            status: loserStatus,
            supersededById:
              loserStatus === "superseded"
                ? resultingEntry.id
                : loser.supersededById,
            currentRevision: loserRev,
            updatedBy: input.actorId,
            updatedAt: now,
          },
          loserFacets.payloadText,
        );
        this.memoryRepo.insertRevision(db, {
          id: `mrev_${randomUUID()}`,
          projectId,
          entryId: supersededEntry.id,
          revisionNumber: loserRev,
          schemaVersion: supersededEntry.schemaVersion,
          title: supersededEntry.title,
          payload: supersededEntry.payload,
          previousPayload: loser.payload,
          statusAtRevision: supersededEntry.status,
          reliabilityAtRevision: supersededEntry.reliability,
          changeType: loserChangeType,
          changeReason: `Conflict ${conflict.id} resolved (${input.resolution}): ${input.reason}`,
          actorType: "human",
          actorId: input.actorId,
          provenance: conflictProvenance,
          createdAt: now,
        });
      } else if (input.resolution === "merge") {
        if (!input.mergedPayload) {
          throw new ValidationError(
            "mergedPayload is required when resolving conflict with merge.",
          );
        }
        const validated = validateThemePayload(
          entryA.themeId,
          entryA.schemaVersion,
          input.mergedPayload,
        );
        const facetsA = extractPayloadFacets(entryA.themeId, validated);
        const revA = entryA.currentRevision + 1;
        const mergeTheme = this.themeRepo.requireTheme(
          db,
          projectId,
          entryA.themeId,
          entryA.schemaVersion,
          { includeInactive: true },
        );
        const mergedCanonicalKey = computeCanonicalKey(
          entryA.themeId,
          validated,
          mergeTheme.canonicalKeyFields,
        );
        if (mergedCanonicalKey !== entryA.canonicalKey) {
          const collision = this.memoryRepo.findActiveOrProposedByCanonicalKey(
            db,
            projectId,
            entryA.themeId,
            mergedCanonicalKey,
            entryA.id,
          );
          if (collision !== null) {
            throw new DuplicateOrConflictError(
              `Merged payload's canonicalKey "${mergedCanonicalKey}" collides with existing entry "${collision.id}".`,
              {
                canonicalKey: mergedCanonicalKey,
                existingEntryId: collision.id,
              },
            );
          }
        }

        resultingEntry = this.memoryRepo.updateEntry(
          db,
          {
            ...entryA,
            payload: validated,
            canonicalKey: mergedCanonicalKey,
            supersededById: null,
            affectedPaths: [...facetsA.affectedPaths],
            status: "active",
            reliability: "approved",
            approvedBy: input.actorId,
            approvedAt: now,
            currentRevision: revA,
            updatedBy: input.actorId,
            updatedAt: now,
          },
          facetsA.payloadText,
        );
        this.memoryRepo.insertRevision(db, {
          id: `mrev_${randomUUID()}`,
          projectId,
          entryId: resultingEntry.id,
          revisionNumber: revA,
          schemaVersion: resultingEntry.schemaVersion,
          title: resultingEntry.title,
          payload: resultingEntry.payload,
          previousPayload: entryA.payload,
          statusAtRevision: resultingEntry.status,
          reliabilityAtRevision: resultingEntry.reliability,
          changeType: "correct",
          changeReason: `Merged with ${entryB.id} in conflict ${conflict.id}: ${input.reason}`,
          actorType: "human",
          actorId: input.actorId,
          provenance: conflictProvenance,
          createdAt: now,
        });

        const facetsB = extractPayloadFacets(entryB.themeId, entryB.payload);
        const revB = entryB.currentRevision + 1;
        const statusB: MemoryStatus =
          entryB.reliability === "observed" ? "deprecated" : "superseded";
        supersededEntry = this.memoryRepo.updateEntry(
          db,
          {
            ...entryB,
            status: statusB,
            supersededById:
              statusB === "superseded"
                ? resultingEntry.id
                : entryB.supersededById,
            currentRevision: revB,
            updatedBy: input.actorId,
            updatedAt: now,
          },
          facetsB.payloadText,
        );
        this.memoryRepo.insertRevision(db, {
          id: `mrev_${randomUUID()}`,
          projectId,
          entryId: supersededEntry.id,
          revisionNumber: revB,
          schemaVersion: supersededEntry.schemaVersion,
          title: supersededEntry.title,
          payload: supersededEntry.payload,
          previousPayload: entryB.payload,
          statusAtRevision: supersededEntry.status,
          reliabilityAtRevision: supersededEntry.reliability,
          changeType: statusB === "superseded" ? "supersede" : "deprecate",
          changeReason: `Merged into ${resultingEntry.id} in conflict ${conflict.id}: ${input.reason}`,
          actorType: "human",
          actorId: input.actorId,
          provenance: conflictProvenance,
          createdAt: now,
        });
      }

      const updatedConflict = this.memoryRepo.updateConflict(db, {
        ...conflict,
        status:
          input.resolution === "dismiss_false_positive"
            ? "dismissed"
            : "resolved",
        resolutionNote: input.reason,
        resolvedBy: input.actorId,
        resolvedAt: now,
      });

      this.timelineService.recordInTx(db, {
        projectId,
        category: "memory",
        eventType: "MemoryConflictResolved",
        significance: "milestone",
        actorType: "human",
        actorId: input.actorId,
        summary: `Resolved memory conflict "${conflict.id}" via "${input.resolution}".`,
        entityType: "memory",
        entityId: resultingEntry?.id ?? conflict.entryAId,
        payload: {
          conflictId: conflict.id,
          resolution: input.resolution,
        },
      });

      return {
        action: "resolve_conflict",
        entry: resultingEntry,
        supersededEntry,
        conflict: updatedConflict,
      };
    });
  }

  public getAttentionSummary(projectId: string): {
    readonly proposedCount: number;
    readonly openConflictCount: number;
    readonly proposedEntryIds: ReadonlyArray<string>;
    readonly openConflictIds: ReadonlyArray<string>;
  } {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM memory_entries
           WHERE project_id = ? AND status = 'proposed';`,
        )
        .get(projectId) as { cnt?: number } | undefined;
      const proposedCount =
        typeof countRow?.cnt === "number" ? countRow.cnt : 0;
      const proposed = this.memoryRepo.listEntries(db, projectId, {
        statuses: ["proposed"],
        limit: 100,
      });
      const openConflicts = this.memoryRepo.listConflicts(
        db,
        projectId,
        "open",
      );
      return {
        proposedCount,
        openConflictCount: openConflicts.length,
        proposedEntryIds: proposed.map((e) => e.id),
        openConflictIds: openConflicts.map((c) => c.id),
      };
    });
  }
}
