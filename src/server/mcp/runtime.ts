import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionRunnerService } from "../services/ActionRunnerService.js";
import {
  AuthorizationService,
  computeHumanChannelSignature,
  type AuthorizedOperation,
  type VerifiedHumanPrincipal,
} from "../services/AuthorizationService.js";
import { CheckpointFreshnessService } from "../services/CheckpointFreshnessService.js";
import { ContextAssembler } from "../services/ContextAssembler.js";
import { ConversationService } from "../services/ConversationService.js";
import { EntityLinkService } from "../services/EntityLinkService.js";
import { GitService } from "../services/GitService.js";
import { IdeaService } from "../services/IdeaService.js";
import { MemoryDedupService } from "../services/MemoryDedupService.js";
import { MemoryRetrievalService } from "../services/MemoryRetrievalService.js";
import { MemoryService } from "../services/MemoryService.js";
import { ProjectService } from "../services/ProjectService.js";
import { SessionService } from "../services/SessionService.js";
import { TaskService } from "../services/TaskService.js";
import { TimelineService } from "../services/TimelineService.js";
import { WorkflowService } from "../services/WorkflowService.js";
import { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { MigrationRunner } from "../storage/migrations/MigrationRunner.js";
import { LinkRepository } from "../storage/repositories/LinkRepository.js";
import { MemoryRepository } from "../storage/repositories/MemoryRepository.js";
import { MemoryThemeRepository } from "../storage/repositories/MemoryThemeRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { TaskRepository } from "../storage/repositories/TaskRepository.js";

export interface KanbanServerRuntime {
  readonly dbPath: string;
  readonly txManager: SqliteTransactionManager;
  readonly timelineService: TimelineService;
  readonly projectService: ProjectService;
  readonly workflowService: WorkflowService;
  readonly taskService: TaskService;
  readonly ideaService: IdeaService;
  readonly entityLinkService: EntityLinkService;
  readonly memoryService: MemoryService;
  readonly memoryRetrievalService: MemoryRetrievalService;
  readonly memoryThemeRepo: MemoryThemeRepository;
  readonly sessionService: SessionService;
  readonly contextAssembler: ContextAssembler;
  readonly gitService: GitService;
  readonly checkpointFreshnessService: CheckpointFreshnessService;
  readonly authorizationService: AuthorizationService;
  readonly internalUiAuthService: AuthorizationService;
  readonly uiActionRunnerService: ActionRunnerService;
  readonly conversationService: ConversationService;
  readonly mintAppUiPrincipal: (
    operation: AuthorizedOperation,
    resourceId: string,
    humanId?: string,
  ) => VerifiedHumanPrincipal;
  readonly getUiHtml: () => string;
  readonly close: () => void;
}

export function loadDefaultUiHtml(): string {
  const envHtmlPath = process.env["KANBAN_GRAVITY_UI_HTML"]?.trim();
  if (envHtmlPath !== undefined && envHtmlPath.length > 0) {
    const resolvedEnvPath = resolve(envHtmlPath);
    if (!existsSync(resolvedEnvPath)) {
      throw new Error(
        `KANBAN_GRAVITY_UI_HTML points to a missing file: ${resolvedEnvPath}`,
      );
    }
    return readFileSync(resolvedEnvPath, "utf8");
  }

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(currentDir, "ui/index.html"),
    resolve(currentDir, "../../../plugin/dist/ui/index.html"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return readFileSync(candidate, "utf8");
    }
  }
  throw new Error(
    `Kanban Gravity V2 UI bundle not found (checked: ${candidates.join(", ")}). Run "npm run build" to generate plugin/dist/ui/index.html.`,
  );
}

export async function createKanbanServerRuntime(options: {
  readonly dbPath: string;
  readonly bootId?: string;
  readonly ownerPid?: number;
  readonly leaseMs?: number;
  readonly uiHtmlProvider?: () => string;
}): Promise<KanbanServerRuntime> {
  const txManager = await SqliteTransactionManager.open({
    dbPath: options.dbPath,
  });
  const migrationRunner = new MigrationRunner(txManager);
  await migrationRunner.run();

  const timelineService = new TimelineService(txManager);
  const projectService = new ProjectService(txManager, timelineService);
  const workflowService = new WorkflowService(txManager, timelineService);
  const entityLinkService = new EntityLinkService(txManager, timelineService);
  const taskService = new TaskService(
    txManager,
    timelineService,
    undefined,
    undefined,
    undefined,
    undefined,
    entityLinkService,
  );
  const ideaService = new IdeaService(txManager, timelineService, taskService);

  const projectRepo = new ProjectRepository();
  const taskRepo = new TaskRepository();
  const linkRepo = new LinkRepository();
  const memoryThemeRepo = new MemoryThemeRepository();
  const memoryRepo = new MemoryRepository();
  const memoryDedupService = new MemoryDedupService(memoryRepo);

  const memoryService = new MemoryService(
    txManager,
    projectRepo,
    memoryThemeRepo,
    memoryRepo,
    memoryDedupService,
    timelineService,
    linkRepo,
  );
  const memoryRetrievalService = new MemoryRetrievalService(
    txManager,
    projectRepo,
    memoryRepo,
    linkRepo,
    taskRepo,
  );
  const sessionService = new SessionService(txManager, timelineService, {
    bootId: options.bootId,
    ownerPid: options.ownerPid,
    leaseMs: options.leaseMs,
  });
  const contextAssembler = new ContextAssembler(txManager);
  const gitService = new GitService();
  const checkpointFreshnessService = new CheckpointFreshnessService(txManager, {
    projectRepo,
    taskRepo,
    memoryRepo,
    gitService,
  });

  // Model-facing authorization remains strictly fail-closed for privileged operations.
  const authorizationService = new AuthorizationService({
    timelineService,
  });

  // Internal server-only human channel for ["app"]-isolated ui_* handlers (TU-1 + POD-09).
  const internalUiSecret = randomBytes(32);
  const internalUiAuthService = new AuthorizationService({
    timelineService,
    humanChannel: {
      enabled: true,
      expectedHost: "antigravity-app-ui",
      allowedOrigins: ["https://antigravity-app-ui.local"],
      secret: internalUiSecret,
    },
  });
  const uiActionRunnerService = new ActionRunnerService(
    txManager,
    internalUiAuthService,
    timelineService,
  );
  const conversationService = new ConversationService(txManager);

  const mintAppUiPrincipal = (
    operation: AuthorizedOperation,
    resourceId: string,
    humanId: string = "human_ui",
  ): VerifiedHumanPrincipal => {
    const timestampMs = Date.now();
    const nonce = `app_${randomUUID()}`;
    const signature = computeHumanChannelSignature(internalUiSecret, {
      timestampMs,
      nonce,
      operation,
      resourceId,
    });
    const verified = internalUiAuthService.verifyHumanChannelRequest({
      host: "antigravity-app-ui",
      origin: "https://antigravity-app-ui.local",
      contentType: "application/json",
      authHeader: signature,
      nonce,
      timestampMs,
      humanId,
      operation,
      resourceId,
    });
    if (!verified.ok) {
      throw new Error(`Internal UI principal mint failed: ${verified.reason}`);
    }
    return verified.principal;
  };

  return {
    dbPath: options.dbPath,
    txManager,
    timelineService,
    projectService,
    workflowService,
    taskService,
    ideaService,
    entityLinkService,
    memoryService,
    memoryRetrievalService,
    memoryThemeRepo,
    sessionService,
    contextAssembler,
    gitService,
    checkpointFreshnessService,
    authorizationService,
    internalUiAuthService,
    uiActionRunnerService,
    conversationService,
    mintAppUiPrincipal,
    getUiHtml: options.uiHtmlProvider ?? loadDefaultUiHtml,
    close: () => {
      txManager.close();
    },
  };
}
