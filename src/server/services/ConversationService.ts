import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ArchivedProjectError,
  InvalidMemoryStateError,
  NotFoundError,
  ValidationError,
} from "../../shared/errors.js";
import {
  AcknowledgeInstructionInputSchema,
  PostConversationMessageInputSchema,
  QueueInstructionInputSchema,
  ReadConversationInputSchema,
  TransitionDispatchInputSchema,
  type AcknowledgeInstructionInput,
  type Conversation,
  type ConversationMessage,
  type InstructionDispatch,
  type PostConversationMessageInput,
  type QueueInstructionInput,
  type ReadConversationInput,
  type TransitionDispatchInput,
} from "../../shared/schemas/index.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { ConversationRepository } from "../storage/repositories/ConversationRepository.js";
import { IdeaRepository } from "../storage/repositories/IdeaRepository.js";
import { MemoryRepository } from "../storage/repositories/MemoryRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { TaskRepository } from "../storage/repositories/TaskRepository.js";
import { parseInput } from "./validation.js";

export class ConversationService {
  private readonly txManager: SqliteTransactionManager;
  private readonly convRepo: ConversationRepository;
  private readonly projectRepo: ProjectRepository;
  private readonly taskRepo: TaskRepository;
  private readonly ideaRepo: IdeaRepository;
  private readonly memoryRepo: MemoryRepository;

  public constructor(
    txManager: SqliteTransactionManager,
    options?: {
      readonly convRepo?: ConversationRepository;
      readonly projectRepo?: ProjectRepository;
      readonly taskRepo?: TaskRepository;
      readonly ideaRepo?: IdeaRepository;
      readonly memoryRepo?: MemoryRepository;
    },
  ) {
    this.txManager = txManager;
    this.convRepo = options?.convRepo ?? new ConversationRepository();
    this.projectRepo = options?.projectRepo ?? new ProjectRepository();
    this.taskRepo = options?.taskRepo ?? new TaskRepository();
    this.ideaRepo = options?.ideaRepo ?? new IdeaRepository();
    this.memoryRepo = options?.memoryRepo ?? new MemoryRepository();
  }

  public async postMessage(
    projectId: string,
    rawInput: PostConversationMessageInput,
  ): Promise<{
    readonly conversation: Conversation;
    readonly message: ConversationMessage;
  }> {
    const input = parseInput(
      PostConversationMessageInputSchema,
      rawInput,
      "PostConversationMessage",
    );

    return this.txManager.runInTransaction((db) => {
      const project = this.projectRepo.findById(db, projectId);
      if (project === null) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }
      if (project.archivedAt !== null) {
        throw new ArchivedProjectError(projectId);
      }

      const scopeId =
        input.scopeType === "project" ? null : (input.scopeId ?? null);
      if (input.scopeType !== "project" && scopeId === null) {
        throw new ValidationError(
          `scopeId is required when scopeType is "${input.scopeType}".`,
          { scopeType: input.scopeType },
        );
      }
      this.assertScopeEntityExists(db, projectId, input.scopeType, scopeId);

      if (input.idempotencyKey !== undefined) {
        const existingMsg = this.convRepo.findMessageByIdempotencyKey(
          db,
          projectId,
          input.idempotencyKey,
        );
        if (existingMsg !== null) {
          const existingConv = this.convRepo.findConversationById(
            db,
            projectId,
            existingMsg.conversationId,
          );
          if (existingConv !== null) {
            return { conversation: existingConv, message: existingMsg };
          }
        }
      }

      const now = new Date().toISOString();
      let conversation = this.convRepo.findConversationByScope(
        db,
        projectId,
        input.scopeType,
        scopeId,
      );
      if (conversation === null) {
        conversation = {
          id: `conv_${randomUUID()}`,
          projectId,
          scopeType: input.scopeType,
          scopeId,
          title: null,
          createdAt: now,
          updatedAt: now,
        };
        this.convRepo.insertConversation(db, conversation);
      } else {
        this.convRepo.touchConversation(db, projectId, conversation.id, now);
        conversation = { ...conversation, updatedAt: now };
      }

      const message: ConversationMessage = {
        id: `msg_${randomUUID()}`,
        projectId,
        conversationId: conversation.id,
        authorType: input.authorType,
        authorId: input.authorId,
        content: input.content,
        metadataJson: JSON.stringify(input.metadata ?? {}),
        idempotencyKey: input.idempotencyKey ?? null,
        createdAt: now,
      };
      this.convRepo.insertMessage(db, message);
      return { conversation, message };
    });
  }

  public readMessages(
    projectId: string,
    rawInput: ReadConversationInput,
  ): {
    readonly conversation: Conversation | null;
    readonly total: number;
    readonly messages: ReadonlyArray<ConversationMessage>;
  } {
    const input = parseInput(
      ReadConversationInputSchema,
      rawInput,
      "ReadConversation",
    );

    return this.txManager.runReadOnly((db) => {
      const project = this.projectRepo.findById(db, projectId);
      if (project === null) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }

      let conversation: Conversation | null;
      if (input.conversationId !== undefined) {
        conversation = this.convRepo.findConversationById(
          db,
          projectId,
          input.conversationId,
        );
      } else if (input.scopeType !== undefined) {
        const scopeId =
          input.scopeType === "project" ? null : (input.scopeId ?? null);
        conversation = this.convRepo.findConversationByScope(
          db,
          projectId,
          input.scopeType,
          scopeId,
        );
      } else {
        conversation = this.convRepo.findConversationByScope(
          db,
          projectId,
          "project",
          null,
        );
      }

      if (conversation === null) {
        return { conversation: null, total: 0, messages: [] };
      }

      const total = this.convRepo.countMessages(db, projectId, conversation.id);
      const messages = this.convRepo.listMessages(
        db,
        projectId,
        conversation.id,
        input.limit,
        input.offset,
      );
      return { conversation, total, messages };
    });
  }

  public async queueInstruction(
    projectId: string,
    rawInput: QueueInstructionInput,
  ): Promise<InstructionDispatch> {
    const input = parseInput(
      QueueInstructionInputSchema,
      rawInput,
      "QueueInstruction",
    );

    return this.txManager.runInTransaction((db) => {
      const project = this.projectRepo.findById(db, projectId);
      if (project === null) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }
      if (project.archivedAt !== null) {
        throw new ArchivedProjectError(projectId);
      }
      let resolvedConv: Conversation;
      if (input.conversationId !== undefined) {
        const found = this.convRepo.findConversationById(
          db,
          projectId,
          input.conversationId,
        );
        if (found === null) {
          throw new NotFoundError(
            `Conversation "${input.conversationId}" not found.`,
            { projectId, conversationId: input.conversationId },
          );
        }
        resolvedConv = found;
      } else {
        const scopeType = input.scopeType ?? "project";
        const scopeId = input.scopeId ?? null;
        if (scopeType !== "project" && scopeId === null) {
          throw new ValidationError(
            `scopeId is required when scopeType is "${scopeType}".`,
            { scopeType },
          );
        }
        this.assertScopeEntityExists(db, projectId, scopeType, scopeId);
        const existingConv = this.convRepo.findConversationByScope(
          db,
          projectId,
          scopeType,
          scopeId,
        );
        if (existingConv !== null) {
          resolvedConv = existingConv;
        } else {
          const nowConv = new Date().toISOString();
          resolvedConv = {
            id: `conv_${randomUUID()}`,
            projectId,
            scopeType,
            scopeId,
            title: null,
            createdAt: nowConv,
            updatedAt: nowConv,
          };
          this.convRepo.insertConversation(db, resolvedConv);
        }
      }
      let taskId = input.taskId ?? null;
      if (resolvedConv.scopeType === "task" && resolvedConv.scopeId !== null) {
        if (taskId !== null && taskId !== resolvedConv.scopeId) {
          throw new ValidationError(
            `taskId "${taskId}" does not match task conversation scope "${resolvedConv.scopeId}".`,
            { taskId, conversationTaskId: resolvedConv.scopeId },
          );
        }
        taskId = resolvedConv.scopeId;
      }
      if (
        taskId !== null &&
        this.taskRepo.findById(db, projectId, taskId) === null
      ) {
        throw new NotFoundError(`Task "${taskId}" not found.`, {
          projectId,
          taskId,
        });
      }

      const now = new Date().toISOString();
      if (input.postHumanMessage) {
        const humanMsg: ConversationMessage = {
          id: `cmsg_${randomUUID()}`,
          projectId,
          conversationId: resolvedConv.id,
          authorType: "human",
          authorId: input.createdBy,
          content: input.content,
          metadataJson: JSON.stringify(taskId !== null ? { taskId } : {}),
          idempotencyKey: null,
          createdAt: now,
        };
        this.convRepo.insertMessage(db, humanMsg);
        this.convRepo.touchConversation(db, projectId, resolvedConv.id, now);
      }

      const instruction: InstructionDispatch = {
        id: `inst_${randomUUID()}`,
        projectId,
        conversationId: resolvedConv.id,
        taskId,
        sessionId: null,
        content: input.content,
        state: "queued",
        attemptCount: 0,
        lastError: null,
        createdBy: input.createdBy,
        acknowledgedBy: null,
        acknowledgedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      this.convRepo.insertInstruction(db, instruction);
      return instruction;
    });
  }

  public async transitionDispatch(
    projectId: string,
    rawInput: TransitionDispatchInput,
  ): Promise<InstructionDispatch> {
    const input = parseInput(
      TransitionDispatchInputSchema,
      rawInput,
      "TransitionDispatch",
    );

    return this.txManager.runInTransaction((db) => {
      const existing = this.convRepo.findInstructionById(
        db,
        projectId,
        input.instructionId,
      );
      if (existing === null) {
        throw new NotFoundError(
          `Instruction "${input.instructionId}" not found.`,
          { projectId, instructionId: input.instructionId },
        );
      }
      if (existing.state === "acknowledged") {
        throw new InvalidMemoryStateError(
          `Instruction "${existing.id}" is already acknowledged.`,
          { instructionId: existing.id, state: existing.state },
        );
      }
      if (
        existing.state === "delivery_unknown" &&
        input.state === "sending" &&
        !input.allowResendUnknown
      ) {
        throw new InvalidMemoryStateError(
          `Instruction "${existing.id}" is in delivery_unknown; set allowResendUnknown: true to resend.`,
          { instructionId: existing.id, state: existing.state },
        );
      }

      const now = new Date().toISOString();
      const updated: InstructionDispatch = {
        ...existing,
        state: input.state,
        attemptCount:
          input.state === "sending"
            ? existing.attemptCount + 1
            : existing.attemptCount,
        lastError: input.error ?? existing.lastError,
        acknowledgedBy:
          input.state === "acknowledged"
            ? (input.actorId ?? "human_ui")
            : existing.acknowledgedBy,
        acknowledgedAt:
          input.state === "acknowledged" ? now : existing.acknowledgedAt,
        updatedAt: now,
      };
      this.convRepo.updateInstruction(db, updated);
      return updated;
    });
  }

  public async acknowledgeInstruction(
    projectId: string,
    rawInput: AcknowledgeInstructionInput,
  ): Promise<InstructionDispatch> {
    const input = parseInput(
      AcknowledgeInstructionInputSchema,
      rawInput,
      "AcknowledgeInstruction",
    );

    return this.txManager.runInTransaction((db) => {
      const existing = this.convRepo.findInstructionById(
        db,
        projectId,
        input.instructionId,
      );
      if (existing === null) {
        throw new NotFoundError(
          `Instruction "${input.instructionId}" not found.`,
          { projectId, instructionId: input.instructionId },
        );
      }
      if (existing.state === "acknowledged") {
        return existing;
      }

      const now = new Date().toISOString();
      const updated: InstructionDispatch = {
        ...existing,
        sessionId: input.sessionId ?? existing.sessionId,
        state: "acknowledged",
        acknowledgedBy: input.actor,
        acknowledgedAt: now,
        updatedAt: now,
      };
      this.convRepo.updateInstruction(db, updated);
      return updated;
    });
  }

  public listPendingInstructions(
    projectId: string,
    taskId?: string | null,
  ): InstructionDispatch[] {
    return this.txManager.runReadOnly((db) =>
      this.convRepo.listPendingInstructions(db, projectId, taskId),
    );
  }

  public getConversationById(
    projectId: string,
    conversationId: string,
  ): Conversation {
    return this.txManager.runReadOnly((db) => {
      const project = this.projectRepo.findById(db, projectId);
      if (project === null) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }
      const conv = this.convRepo.findConversationById(
        db,
        projectId,
        conversationId,
      );
      if (conv === null) {
        throw new NotFoundError(`Conversation "${conversationId}" not found.`, {
          projectId,
          conversationId,
        });
      }
      return conv;
    });
  }

  public listConversations(projectId: string): ReadonlyArray<Conversation> {
    return this.txManager.runReadOnly((db) => {
      const project = this.projectRepo.findById(db, projectId);
      if (project === null) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }
      return this.convRepo.listConversations(db, projectId);
    });
  }

  public listInstructions(
    projectId: string,
    options?: {
      readonly conversationId?: string;
      readonly taskId?: string;
      readonly states?: ReadonlyArray<InstructionDispatch["state"]>;
      readonly limit?: number;
    },
  ): ReadonlyArray<InstructionDispatch> {
    return this.txManager.runReadOnly((db) => {
      const project = this.projectRepo.findById(db, projectId);
      if (project === null) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }
      return this.convRepo.listInstructions(db, projectId, options);
    });
  }

  private assertScopeEntityExists(
    db: DatabaseSync,
    projectId: string,
    scopeType: "project" | "task" | "idea" | "memory",
    scopeId: string | null,
  ): void {
    if (scopeType === "project" || scopeId === null) {
      return;
    }
    if (scopeType === "task") {
      if (this.taskRepo.findById(db, projectId, scopeId) === null) {
        throw new NotFoundError(`Task "${scopeId}" not found.`, {
          projectId,
          taskId: scopeId,
        });
      }
      return;
    }
    if (scopeType === "idea") {
      if (this.ideaRepo.findById(db, projectId, scopeId) === null) {
        throw new NotFoundError(`Idea "${scopeId}" not found.`, {
          projectId,
          ideaId: scopeId,
        });
      }
      return;
    }
    if (this.memoryRepo.findById(db, projectId, scopeId) === null) {
      throw new NotFoundError(`Memory entry "${scopeId}" not found.`, {
        projectId,
        entryId: scopeId,
      });
    }
  }
}
