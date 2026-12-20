import {
  extractPayloadFacets,
  isGovernedThemeId,
  QueryMemoryInputSchema,
  upcastPayload,
  type MemoryConflict,
  type MemoryEntry,
  type MemoryProvenance,
  type MemoryReliability,
  type MemoryRevision,
  type MemoryStatus,
  type QueryMemoryInput,
} from "../../shared/schemas/index.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import type { LinkRepository } from "../storage/repositories/LinkRepository.js";
import type { MemoryRepository } from "../storage/repositories/MemoryRepository.js";
import type { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import type { TaskRepository } from "../storage/repositories/TaskRepository.js";
import { parseInput } from "./validation.js";

export interface MemoryIndexItem {
  readonly id: string;
  readonly themeId: string;
  readonly canonicalKey: string;
  readonly title: string;
  readonly status: MemoryStatus;
  readonly reliability: MemoryReliability;
  readonly tags: ReadonlyArray<string>;
  readonly affectedPaths: ReadonlyArray<string>;
  readonly currentRevision: number;
  readonly oneLineSummary: string;
  readonly openConflictCount: number;
  readonly pinned: boolean;
  readonly score: number;
}

export interface MemoryFullItem extends MemoryIndexItem {
  readonly entry: MemoryEntry;
  readonly latestProvenance: MemoryProvenance | null;
}

export interface MemoryQueryResult {
  readonly detail: "index" | "entry";
  readonly items: ReadonlyArray<MemoryIndexItem | MemoryFullItem>;
  readonly revisions?: ReadonlyArray<MemoryRevision>;
  readonly openConflicts: ReadonlyArray<MemoryConflict>;
  readonly totalMatched: number;
  readonly estimatedTokens: number;
  readonly truncated: boolean;
}

function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

export class MemoryRetrievalService {
  public constructor(
    private readonly txManager: SqliteTransactionManager,
    private readonly projectRepo: ProjectRepository,
    private readonly memoryRepo: MemoryRepository,
    private readonly linkRepo: LinkRepository,
    private readonly taskRepo: TaskRepository,
  ) {}

  public query(
    projectId: string,
    rawInput: QueryMemoryInput = {},
  ): MemoryQueryResult {
    const input = parseInput(QueryMemoryInputSchema, rawInput, "memory.query");

    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);

      // Tier 2/3: Direct lookup by entryId (with optional revision history)
      if (input.entryId) {
        const entry = this.memoryRepo.requireById(db, projectId, input.entryId);
        const revisions = this.memoryRepo.listRevisions(
          db,
          projectId,
          entry.id,
        );
        const conflicts = input.includeConflicts
          ? this.memoryRepo
              .listConflicts(db, projectId, "open")
              .filter((c) => c.entryAId === entry.id || c.entryBId === entry.id)
          : [];
        const facets = extractPayloadFacets(entry.themeId, entry.payload);
        const latestRev = revisions[revisions.length - 1];
        const fullItem: MemoryFullItem = {
          id: entry.id,
          themeId: entry.themeId,
          canonicalKey: entry.canonicalKey,
          title: entry.title,
          status: entry.status,
          reliability: entry.reliability,
          tags: entry.tags,
          affectedPaths: entry.affectedPaths,
          currentRevision: entry.currentRevision,
          oneLineSummary: facets.oneLineSummary,
          openConflictCount: conflicts.length,
          pinned: entry.pinned,
          score: 1,
          entry: {
            ...entry,
            payload: upcastPayload(
              entry.themeId,
              entry.schemaVersion,
              entry.schemaVersion,
              entry.payload,
            ),
          },
          latestProvenance: latestRev?.provenance ?? null,
        };
        // Pack under the shared token budget: the item first, then conflicts,
        // then revisions newest-first (when includeRevisions is requested).
        const itemTokens = estimateTokens(fullItem);
        const itemFits = itemTokens <= input.tokenBudget;
        let estimatedTokens = itemFits ? itemTokens : 0;
        let truncated = !itemFits;
        const keptConflicts: MemoryConflict[] = [];
        const keptRevisions: MemoryRevision[] = [];
        if (itemFits) {
          for (const conflict of conflicts) {
            const tokens = estimateTokens(conflict);
            if (estimatedTokens + tokens > input.tokenBudget) {
              truncated = true;
              continue;
            }
            keptConflicts.push(conflict);
            estimatedTokens += tokens;
          }
          if (input.includeRevisions) {
            for (const rev of [...revisions].reverse()) {
              const tokens = estimateTokens(rev);
              if (estimatedTokens + tokens > input.tokenBudget) {
                truncated = true;
                continue;
              }
              keptRevisions.unshift(rev);
              estimatedTokens += tokens;
            }
          }
        }
        return {
          detail: "entry",
          items: itemFits ? [fullItem] : [],
          ...(input.includeRevisions ? { revisions: keptRevisions } : {}),
          openConflicts: keptConflicts,
          totalMatched: 1,
          estimatedTokens,
          truncated,
        };
      }

      const statuses: ReadonlyArray<MemoryStatus> =
        input.statuses && input.statuses.length > 0
          ? input.statuses
          : ["active"];

      const explicitReliabilities = input.reliabilities;

      const candidateLimit = Math.max(500, input.offset + input.limit + 100);
      let scoredCandidates: Array<{ entry: MemoryEntry; score: number }>;
      if (input.query && input.query.trim().length > 0) {
        const ftsHits = this.memoryRepo.searchFts(db, projectId, input.query, {
          themes: input.themes,
          statuses,
          reliabilities: explicitReliabilities,
          limit: candidateLimit,
        });
        scoredCandidates = ftsHits.map((hit) => ({
          entry: hit.entry,
          score: hit.score,
        }));
      } else {
        const listed = this.memoryRepo.listEntries(db, projectId, {
          themes: input.themes,
          statuses,
          reliabilities: explicitReliabilities,
          canonicalKey: input.canonicalKey,
          pinned: input.pinned,
          limit: candidateLimit,
        });
        scoredCandidates = listed.map((entry, idx) => ({
          entry,
          score: Math.max(0.1, 1 - idx * 0.005),
        }));
      }

      // Filter governed-observed unless explicitly requested
      scoredCandidates = scoredCandidates.filter(({ entry }) => {
        if (
          !input.includeObserved &&
          explicitReliabilities === undefined &&
          entry.reliability === "observed" &&
          isGovernedThemeId(entry.themeId)
        ) {
          return false;
        }
        if (input.canonicalKey && entry.canonicalKey !== input.canonicalKey) {
          return false;
        }
        if (input.pinned !== undefined && entry.pinned !== input.pinned) {
          return false;
        }
        if (input.component) {
          const comp = entry.payload["component"];
          if (
            typeof comp !== "string" ||
            comp.toLowerCase() !== input.component.toLowerCase()
          ) {
            return false;
          }
        }
        if (input.affectedPath) {
          const needle = input.affectedPath.toLowerCase();
          if (
            !entry.affectedPaths.some((p) => p.toLowerCase().includes(needle))
          ) {
            return false;
          }
        }
        if (
          input.affectedPaths !== undefined &&
          input.affectedPaths.length > 0
        ) {
          const needles = input.affectedPaths.map((p) => p.toLowerCase());
          const matched = needles.some((needle) =>
            entry.affectedPaths.some((p) => p.toLowerCase().includes(needle)),
          );
          if (!matched) {
            return false;
          }
        }
        if (input.tags !== undefined && input.tags.length > 0) {
          const entryTags = new Set(entry.tags.map((t) => t.toLowerCase()));
          if (!input.tags.every((t) => entryTags.has(t.toLowerCase()))) {
            return false;
          }
        }
        return true;
      });

      // Task-aware boosting via EntityLink & linkedFiles/tags
      const linkedMemoryIds = new Set<string>();
      let taskFiles = new Set<string>();
      let taskTags = new Set<string>();

      if (input.taskId) {
        const task = this.taskRepo.findById(db, projectId, input.taskId);
        if (task) {
          taskFiles = new Set(task.linkedFiles.map((f) => f.toLowerCase()));
          taskTags = new Set(task.tags.map((t) => t.toLowerCase()));
        }
        const links = this.linkRepo.listForEntity(
          db,
          projectId,
          "task",
          input.taskId,
        );
        for (const link of links) {
          if (link.sourceType === "memory") {
            linkedMemoryIds.add(link.sourceId);
          }
          if (link.targetType === "memory") {
            linkedMemoryIds.add(link.targetId);
          }
        }
      }

      const boosted = scoredCandidates
        .map(({ entry, score }) => {
          let finalScore = score;
          if (entry.pinned) {
            finalScore += 0.5;
          }
          if (entry.reliability === "approved") {
            finalScore += 0.3;
          }
          if (linkedMemoryIds.has(entry.id)) {
            finalScore += 5.0;
          }
          if (
            taskFiles.size > 0 &&
            entry.affectedPaths.some((p) => taskFiles.has(p.toLowerCase()))
          ) {
            finalScore += 2.5;
          }
          if (
            taskTags.size > 0 &&
            entry.tags.some((t) => taskTags.has(t.toLowerCase()))
          ) {
            finalScore += 1.0;
          }
          return { entry, score: finalScore };
        })
        .sort((a, b) => b.score - a.score);

      const totalMatched = boosted.length;
      const sliced = boosted.slice(input.offset, input.offset + input.limit);
      const conflictCounts = this.memoryRepo.countOpenConflictsByEntryIds(
        db,
        projectId,
        sliced.map((s) => s.entry.id),
      );
      const allOpenConflicts = input.includeConflicts
        ? this.memoryRepo.listConflicts(db, projectId, "open")
        : [];
      const slicedIds = new Set(sliced.map((s) => s.entry.id));
      const relevantConflicts = input.includeAllOpenConflicts
        ? allOpenConflicts
        : allOpenConflicts.filter(
            (c) => slicedIds.has(c.entryAId) || slicedIds.has(c.entryBId),
          );

      const items: Array<MemoryIndexItem | MemoryFullItem> = [];
      let estimatedTokens = 0;
      let truncated = false;

      for (const { entry, score } of sliced) {
        const facets = extractPayloadFacets(entry.themeId, entry.payload);
        const indexItem: MemoryIndexItem = {
          id: entry.id,
          themeId: entry.themeId,
          canonicalKey: entry.canonicalKey,
          title: entry.title,
          status: entry.status,
          reliability: entry.reliability,
          tags: entry.tags,
          affectedPaths: entry.affectedPaths,
          currentRevision: entry.currentRevision,
          oneLineSummary: facets.oneLineSummary,
          openConflictCount: conflictCounts.get(entry.id) ?? 0,
          pinned: entry.pinned,
          score,
        };

        let item: MemoryIndexItem | MemoryFullItem = indexItem;
        if (input.detail === "entry") {
          const revs = this.memoryRepo.listRevisions(db, projectId, entry.id);
          const latestRev = revs[revs.length - 1];
          item = {
            ...indexItem,
            entry: {
              ...entry,
              payload: upcastPayload(
                entry.themeId,
                entry.schemaVersion,
                entry.schemaVersion,
                entry.payload,
              ),
            },
            latestProvenance: latestRev?.provenance ?? null,
          };
        }

        const itemTokens = estimateTokens(item);
        if (
          items.length > 0 &&
          estimatedTokens + itemTokens > input.tokenBudget
        ) {
          truncated = true;
          break;
        }
        items.push(item);
        estimatedTokens += itemTokens;
      }

      const emittedIds = new Set(items.map((item) => item.id));
      const emittedConflicts: MemoryConflict[] = [];
      for (const conflict of relevantConflicts) {
        if (
          !input.includeAllOpenConflicts &&
          !emittedIds.has(conflict.entryAId) &&
          !emittedIds.has(conflict.entryBId)
        ) {
          continue;
        }
        const conflictTokens = estimateTokens(conflict);
        if (estimatedTokens + conflictTokens > input.tokenBudget) {
          truncated = true;
          continue;
        }
        emittedConflicts.push(conflict);
        estimatedTokens += conflictTokens;
      }

      return {
        detail: input.detail,
        items,
        openConflicts: emittedConflicts,
        totalMatched,
        estimatedTokens,
        truncated,
      };
    });
  }
}
