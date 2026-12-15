import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ActionRunnerService,
  AuthorizationService,
  CheckpointFreshnessService,
  ContextAssembler,
  EntityLinkService,
  GitService,
  IdeaService,
  LinkRepository,
  MemoryDedupService,
  MemoryRepository,
  MemoryRetrievalService,
  MemoryService,
  MemoryThemeRepository,
  MigrationRunner,
  ProjectRepository,
  ProjectService,
  SessionService,
  SqliteTransactionManager,
  TaskRepository,
  TaskService,
  TimelineService,
  WorkflowService,
} from "../../src/server/index.js";

export interface TestWorkspaceEnv {
  readonly tempDir: string;
  readonly dbPath: string;
  readonly txManager: SqliteTransactionManager;
  readonly migrationRunner: MigrationRunner;
  readonly timelineService: TimelineService;
  readonly projectService: ProjectService;
  readonly workflowService: WorkflowService;
  readonly taskService: TaskService;
  readonly ideaService: IdeaService;
  readonly entityLinkService: EntityLinkService;
  readonly memoryThemeRepo: MemoryThemeRepository;
  readonly memoryRepo: MemoryRepository;
  readonly memoryService: MemoryService;
  readonly memoryRetrievalService: MemoryRetrievalService;
  readonly sessionService: SessionService;
  readonly contextAssembler: ContextAssembler;
  readonly gitService: GitService;
  readonly checkpointFreshnessService: CheckpointFreshnessService;
  readonly authorizationService: AuthorizationService;
  readonly actionRunnerService: ActionRunnerService;
  readonly cleanup: () => void;
}

export async function createTestWorkspaceEnv(options?: {
  readonly inMemory?: boolean;
  readonly runMigrations?: boolean;
}): Promise<TestWorkspaceEnv> {
  const tempDir = mkdtempSync(join(tmpdir(), "kanban-v2-m1-test-"));
  const dbPath = options?.inMemory ? ":memory:" : join(tempDir, "kanban.db");
  const txManager = await SqliteTransactionManager.open({ dbPath });
  const migrationRunner = new MigrationRunner(txManager);

  if (options?.runMigrations !== false) {
    await migrationRunner.run();
  }

  const timelineService = new TimelineService(txManager);
  const projectService = new ProjectService(txManager, timelineService);
  const workflowService = new WorkflowService(txManager, timelineService);
  const taskService = new TaskService(txManager, timelineService);
  const ideaService = new IdeaService(txManager, timelineService, taskService);
  const entityLinkService = new EntityLinkService(txManager, timelineService);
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
  const sessionService = new SessionService(txManager, timelineService);
  const contextAssembler = new ContextAssembler(txManager);
  const gitService = new GitService();
  const checkpointFreshnessService = new CheckpointFreshnessService(txManager, {
    projectRepo,
    taskRepo,
    memoryRepo,
    gitService,
  });
  const authorizationService = new AuthorizationService({
    timelineService,
  });
  const actionRunnerService = new ActionRunnerService(
    txManager,
    authorizationService,
    timelineService,
  );

  return {
    tempDir,
    dbPath,
    txManager,
    migrationRunner,
    timelineService,
    projectService,
    workflowService,
    taskService,
    ideaService,
    entityLinkService,
    memoryThemeRepo,
    memoryRepo,
    memoryService,
    memoryRetrievalService,
    sessionService,
    contextAssembler,
    gitService,
    checkpointFreshnessService,
    authorizationService,
    actionRunnerService,
    cleanup: () => {
      txManager.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}
