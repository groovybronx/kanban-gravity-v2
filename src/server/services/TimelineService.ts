import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ListTimelineInputSchema,
  RecordTimelineEventInputSchema,
  type ListTimelineInput,
  type ListTimelineResult,
  type RecordTimelineEventInput,
  type TimelineEvent,
} from "../../shared/schemas/index.js";
import { ValidationError } from "../../shared/errors.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { TimelineRepository } from "../storage/repositories/TimelineRepository.js";
import { parseInput } from "./validation.js";

export class TimelineService {
  private readonly txManager: SqliteTransactionManager;
  private readonly timelineRepo: TimelineRepository;
  private readonly projectRepo: ProjectRepository;

  public constructor(
    txManager: SqliteTransactionManager,
    timelineRepo: TimelineRepository = new TimelineRepository(),
    projectRepo: ProjectRepository = new ProjectRepository(),
  ) {
    this.txManager = txManager;
    this.timelineRepo = timelineRepo;
    this.projectRepo = projectRepo;
  }

  /**
   * Synchronous helper meant to be invoked inside an active BEGIN IMMEDIATE transaction
   * so domain mutations and their timeline audit events commit or roll back atomically.
   */
  public recordInTx(
    db: DatabaseSync,
    rawInput: RecordTimelineEventInput,
  ): TimelineEvent {
    const input = parseInput(
      RecordTimelineEventInputSchema,
      rawInput,
      "TimelineEvent",
    );
    const event: TimelineEvent = {
      id: `evt_${randomUUID()}`,
      projectId: input.projectId,
      category: input.category,
      eventType: input.eventType,
      significance: input.significance,
      actorType: input.actorType,
      actorId: input.actorId,
      summary: input.summary,
      entityType: input.entityType,
      entityId: input.entityId,
      legacyEntityId: input.legacyEntityId,
      sessionId: input.sessionId,
      runId: input.runId,
      payloadJson: JSON.stringify(input.payload),
      createdAt: new Date().toISOString(),
    };
    this.timelineRepo.insert(db, event);
    return event;
  }

  public async record(
    rawInput: RecordTimelineEventInput,
  ): Promise<TimelineEvent> {
    return this.txManager.runInTransaction((db) =>
      this.recordInTx(db, rawInput),
    );
  }

  public listEvents(
    projectId: string,
    rawQuery: ListTimelineInput = {},
  ): ListTimelineResult {
    const query = parseInput(
      ListTimelineInputSchema,
      rawQuery,
      "ListTimelineInput",
    );
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      return this.timelineRepo.list(db, projectId, query);
    });
  }

  public searchEvents(
    projectId: string,
    query: string,
    limit = 50,
  ): ReadonlyArray<TimelineEvent> {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      throw new ValidationError("Timeline search query must be non-empty.");
    }
    const clampedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      try {
        return this.timelineRepo.search(db, projectId, trimmed, clampedLimit);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/fts5|syntax error|unterminated|no such column/i.test(message)) {
          throw new ValidationError(
            `Invalid timeline search query "${trimmed}": ${message}`,
            { query: trimmed },
          );
        }
        throw err;
      }
    });
  }
}
