import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EntityLinkService,
  IdeaService,
  MigrationRunner,
  ProjectService,
  SqliteTransactionManager,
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
    cleanup: () => {
      txManager.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}
