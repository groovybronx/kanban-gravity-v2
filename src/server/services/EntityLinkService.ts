import { randomUUID } from "node:crypto";
import {
  CreateEntityLinkInputSchema,
  type CreateEntityLinkInput,
  type EntityLink,
  type EntityType,
} from "../../shared/schemas/index.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { LinkRepository } from "../storage/repositories/LinkRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { type TimelineService } from "./TimelineService.js";
import { assertProjectWritable, parseInput } from "./validation.js";

export class EntityLinkService {
  private readonly txManager: SqliteTransactionManager;
  private readonly timelineService: TimelineService;
  private readonly projectRepo: ProjectRepository;
  private readonly linkRepo: LinkRepository;

  public constructor(
    txManager: SqliteTransactionManager,
    timelineService: TimelineService,
    projectRepo: ProjectRepository = new ProjectRepository(),
    linkRepo: LinkRepository = new LinkRepository(),
  ) {
    this.txManager = txManager;
    this.timelineService = timelineService;
    this.projectRepo = projectRepo;
    this.linkRepo = linkRepo;
  }

  public async createLink(
    projectId: string,
    rawInput: CreateEntityLinkInput,
  ): Promise<EntityLink> {
    const input = parseInput(
      CreateEntityLinkInputSchema,
      rawInput,
      "CreateEntityLinkInput",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const link: EntityLink = {
        id: `lnk_${randomUUID()}`,
        projectId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        targetType: input.targetType,
        targetId: input.targetId,
        relation: input.relation,
        createdBy: input.actorId,
        createdAt: new Date().toISOString(),
      };

      this.linkRepo.insert(db, link);

      this.timelineService.recordInTx(db, {
        projectId,
        category:
          input.sourceType === "idea"
            ? "idea"
            : input.sourceType === "memory"
              ? "memory"
              : "task",
        eventType: "EntityLinkCreated",
        significance: "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Linked ${link.sourceType}:${link.sourceId} --[${link.relation}]--> ${link.targetType}:${link.targetId}.`,
        entityType: link.sourceType,
        entityId: link.sourceId,
        payload: {
          linkId: link.id,
          sourceType: link.sourceType,
          sourceId: link.sourceId,
          targetType: link.targetType,
          targetId: link.targetId,
          relation: link.relation,
        },
      });

      return link;
    });
  }

  public listLinksForEntity(
    projectId: string,
    entityType: EntityType,
    entityId: string,
  ): ReadonlyArray<EntityLink> {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      return this.linkRepo.listForEntity(db, projectId, entityType, entityId);
    });
  }

  public listLinksByProject(projectId: string): ReadonlyArray<EntityLink> {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      return this.linkRepo.listByProject(db, projectId);
    });
  }

  public async deleteLink(
    projectId: string,
    linkId: string,
    actor?: {
      readonly actorType?: "human" | "agent" | "system";
      readonly actorId?: string;
    },
  ): Promise<EntityLink> {
    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const removed = this.linkRepo.deleteById(db, projectId, linkId);

      this.timelineService.recordInTx(db, {
        projectId,
        category:
          removed.sourceType === "idea"
            ? "idea"
            : removed.sourceType === "memory"
              ? "memory"
              : "task",
        eventType: "EntityLinkDeleted",
        significance: "audit",
        actorType: actor?.actorType ?? "human",
        actorId: actor?.actorId ?? "human",
        summary: `Removed link ${removed.sourceType}:${removed.sourceId} --[${removed.relation}]--> ${removed.targetType}:${removed.targetId}.`,
        entityType: removed.sourceType,
        entityId: removed.sourceId,
        payload: {
          linkId: removed.id,
          relation: removed.relation,
        },
      });

      return removed;
    });
  }
}
