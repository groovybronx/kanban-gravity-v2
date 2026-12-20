import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GitService,
  SessionCheckpointRepository,
  ValidationError,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

function initTempGitRepo(): {
  readonly repoDir: string;
  readonly outsideDir: string;
  readonly initialSha: string;
  readonly cleanup: () => void;
} {
  const parentDir = mkdtempSync(join(tmpdir(), "kanban-v2-git-test-"));
  const repoDir = join(parentDir, "repo");
  const outsideDir = join(parentDir, "outside");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const git = (args: ReadonlyArray<string>): string =>
    execFileSync("git", [...args], {
      cwd: repoDir,
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        GIT_AUTHOR_NAME: "Test Author",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test Committer",
        GIT_COMMITTER_EMAIL: "test@example.com",
        LC_ALL: "C",
      },
    }).trim();

  git(["init", "-b", "main"]);
  writeFileSync(join(repoDir, "src.ts"), "export const v = 1;\n", "utf8");
  writeFileSync(join(outsideDir, "secret.txt"), "top-secret\n", "utf8");
  git(["add", "src.ts"]);
  git(["commit", "-m", "initial commit"]);
  const initialSha = git(["rev-parse", "HEAD"]);

  return {
    repoDir,
    outsideDir,
    initialSha,
    cleanup: () => rmSync(parentDir, { recursive: true, force: true }),
  };
}

describe("M3 Phase 4 — Read-only GitService & CheckpointFreshnessService", () => {
  const envs: TestWorkspaceEnv[] = [];
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  describe("GitService read-only & workspace confinement", () => {
    it("reads branch, HEAD SHA, and file digest/mtime strictly read-only", () => {
      const repo = initTempGitRepo();
      cleanups.push(repo.cleanup);
      const gitService = new GitService();

      const snapshot = gitService.getWorkspaceSnapshot(repo.repoDir);
      expect(snapshot.workspaceAccessible).toBe(true);
      expect(snapshot.isGitRepo).toBe(true);
      expect(snapshot.branch).toBe("main");
      expect(snapshot.headSha).toBe(repo.initialSha);
      expect(snapshot.error).toBeNull();

      const fileInfo = gitService.inspectPath(repo.repoDir, "src.ts", {
        computeSha256: true,
      });
      expect(fileInfo.exists).toBe(true);
      expect(fileInfo.isFile).toBe(true);
      expect(fileInfo.accessible).toBe(true);
      expect(fileInfo.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(fileInfo.mtimeMs).toBeGreaterThan(0);

      // Verify git status is still completely clean (zero writes performed)
      const status = execFileSync("git", ["status", "--porcelain"], {
        cwd: repo.repoDir,
        encoding: "utf8",
      }).trim();
      expect(status).toBe("");
    });

    it("rejects path traversal, absolute paths, NUL bytes, and symlink escapes", () => {
      const repo = initTempGitRepo();
      cleanups.push(repo.cleanup);
      const gitService = new GitService();

      // Create direct file symlink and symlinked directory escaping workspace
      symlinkSync(
        join(repo.outsideDir, "secret.txt"),
        join(repo.repoDir, "escape-link.txt"),
      );
      symlinkSync(repo.outsideDir, join(repo.repoDir, "escape-dir"));

      expect(() =>
        gitService.inspectPath(repo.repoDir, "../outside/secret.txt"),
      ).toThrow(ValidationError);
      expect(() =>
        gitService.inspectPath(repo.repoDir, "sub/../../outside/secret.txt"),
      ).toThrow(ValidationError);
      expect(() => gitService.inspectPath(repo.repoDir, "/etc/passwd")).toThrow(
        ValidationError,
      );
      expect(() =>
        gitService.inspectPath(repo.repoDir, join(repo.repoDir, "src.ts")),
      ).toThrow(ValidationError);
      expect(() =>
        gitService.inspectPath(repo.repoDir, "src.ts\0.bak"),
      ).toThrow(ValidationError);
      expect(() => gitService.inspectPath(repo.repoDir, "   ")).toThrow(
        ValidationError,
      );
      expect(() =>
        gitService.inspectPath(repo.repoDir, "escape-link.txt"),
      ).toThrow(ValidationError);
      expect(() =>
        gitService.inspectPath(repo.repoDir, "escape-dir/secret.txt"),
      ).toThrow(ValidationError);
    });

    it("reports non-git and inaccessible workspaces safely without throwing", () => {
      const repo = initTempGitRepo();
      cleanups.push(repo.cleanup);
      const gitService = new GitService();

      const nonGit = gitService.getWorkspaceSnapshot(repo.outsideDir);
      expect(nonGit.workspaceAccessible).toBe(true);
      expect(nonGit.isGitRepo).toBe(false);
      expect(nonGit.headSha).toBeNull();

      const missing = gitService.getWorkspaceSnapshot(
        join(repo.outsideDir, "does-not-exist"),
      );
      expect(missing.workspaceAccessible).toBe(false);
      expect(missing.isGitRepo).toBe(false);
      expect(missing.headSha).toBeNull();
    });
  });

  describe("CheckpointFreshnessService drift detection", () => {
    async function setupWithGitCheckpoint() {
      const repo = initTempGitRepo();
      cleanups.push(repo.cleanup);
      const env = await createTestWorkspaceEnv();
      envs.push(env);

      const created = await env.projectService.createProject({
        name: "Freshness Project",
        slug: "freshness-project",
        keyPrefix: "FRS",
        workspacePath: repo.repoDir,
      });
      const projectId = created.project.id;
      const task = await env.taskService.createTask(projectId, {
        title: "Verify checkpoint freshness",
      });
      const mem = await env.memoryService.propose(projectId, {
        themeId: "reference",
        title: "Freshness Spec",
        payload: {
          topic: "freshness",
          summary: "Checkpoints must be validated before resume",
          references: ["src.ts"],
        },
        provenance: {
          sourceType: "session",
          sourceId: "sess-fresh-init",
          evidencePaths: ["src.ts"],
        },
        actorType: "agent",
        actorId: "agent-fresh",
        channel: "agent_tool",
      });

      const fileInfo = env.gitService.inspectPath(repo.repoDir, "src.ts", {
        computeSha256: true,
      });

      const started = await env.sessionService.startSession(projectId, {
        agentIdentity: "agent-fresh",
        taskId: task.id,
      });
      const saved = await env.sessionService.checkpoint(projectId, {
        sessionId: started.session.id,
        runId: started.run!.id,
        objective: "Maintain fresh checkpoint",
        currentState: "Baseline captured",
        memoryRefs: [{ entryId: mem.entry.id, revisionNumber: 1 }],
        nextAction: "Continue implementation",
        gitBranch: "main",
        gitHeadSha: repo.initialSha,
        staleIfPaths: [
          {
            path: "src.ts",
            mtimeMs: fileInfo.mtimeMs!,
            sha256: fileInfo.sha256!,
          },
        ],
      });

      return {
        repo,
        env,
        projectId,
        columns: created.columns,
        task,
        mem: mem.entry,
        checkpoint: saved.checkpoint,
      };
    }

    it("marks an unchanged checkpoint valid and returns a safe resume instruction", async () => {
      const { env, projectId, checkpoint } = await setupWithGitCheckpoint();

      const result = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );

      expect(result.freshness).toBe("valid");
      expect(result.stalenessReasons).toEqual([]);
      expect(result.diagnostics).toEqual([]);
      expect(result.resumeInstruction).toContain("Safe to resume");
      expect(result.checkpoint.freshness).toBe("valid");

      // Persisted in SQLite
      const repo = new SessionCheckpointRepository();
      const stored = env.txManager.runReadOnly((db) =>
        repo.findById(db, checkpoint.id),
      );
      expect(stored?.freshness).toBe("valid");
    });

    it("detects git_head_changed independently", async () => {
      const { repo, env, projectId, checkpoint } =
        await setupWithGitCheckpoint();

      // Advance Git HEAD without changing src.ts
      writeFileSync(join(repo.repoDir, "other.ts"), "export const x = 2;\n");
      execFileSync("git", ["add", "other.ts"], { cwd: repo.repoDir });
      execFileSync("git", ["commit", "-m", "advance head"], {
        cwd: repo.repoDir,
        env: {
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });

      const result = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );
      expect(result.freshness).toBe("stale");
      expect(result.stalenessReasons).toEqual(["git_head_changed"]);
      expect(result.resumeInstruction).toContain("STALE CHECKPOINT");
      expect(result.resumeInstruction).toContain("Re-verify");
    });

    it("detects stale_path_modified and stale_path_missing independently", async () => {
      const { repo, env, projectId, checkpoint } =
        await setupWithGitCheckpoint();

      // 1. Modify src.ts
      writeFileSync(join(repo.repoDir, "src.ts"), "export const v = 999;\n");
      const modified = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );
      expect(modified.freshness).toBe("stale");
      expect(modified.stalenessReasons).toEqual(["stale_path_modified"]);

      // 2. Delete src.ts
      unlinkSync(join(repo.repoDir, "src.ts"));
      const missing = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );
      expect(missing.freshness).toBe("stale");
      expect(missing.stalenessReasons).toEqual(["stale_path_missing"]);
    });

    it("detects task_column_changed, task_blocked, and task_archived independently", async () => {
      const { env, projectId, columns, task, checkpoint } =
        await setupWithGitCheckpoint();

      // 1. Move task to another column
      const activeCol = columns.find((c) => c.role === "active")!;
      await env.taskService.moveTask(projectId, task.id, {
        targetColumnId: activeCol.id,
      });

      const moved = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
        { expectedTaskColumnId: task.columnId },
      );
      expect(moved.freshness).toBe("stale");
      expect(moved.stalenessReasons).toContain("task_column_changed");

      // 2. Block task
      await env.txManager.runInTransaction((db) => {
        db.prepare(
          "UPDATE tasks SET blocked = 1, blocker_reason = ? WHERE id = ?;",
        ).run("Waiting on API review", task.id);
      });
      const blocked = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );
      expect(blocked.stalenessReasons).toContain("task_blocked");

      // 3. Archive task
      await env.taskService.setArchived(projectId, task.id, true);
      const archived = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );
      expect(archived.stalenessReasons).toContain("task_archived");
    });

    it("detects memory_revision_changed when a referenced memory entry advances", async () => {
      const { env, projectId, mem, checkpoint } =
        await setupWithGitCheckpoint();

      await env.memoryService.mutate(projectId, {
        entryId: mem.id,
        op: "enrich",
        expectedRevision: 1,
        payloadPatch: {
          references: ["src.ts", "src/server/services/GitService.ts"],
        },
        changeReason: "Clarify rule",
        provenance: {
          sourceType: "session",
          sourceId: "sess-fresh-enrich",
          evidencePaths: ["src.ts"],
        },
        actorType: "agent",
        actorId: "agent-fresh",
        channel: "agent_tool",
      });

      const result = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );
      expect(result.freshness).toBe("stale");
      expect(result.stalenessReasons).toEqual(["memory_revision_changed"]);
    });

    it("detects workspace_inaccessible when workspace cannot be read", async () => {
      const { env, projectId, checkpoint } = await setupWithGitCheckpoint();

      const result = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
        { workspacePath: "/nonexistent-kanban-workspace-dir-for-test" },
      );
      expect(result.freshness).toBe("stale");
      expect(result.stalenessReasons).toEqual(["workspace_inaccessible"]);
    });

    it("detects task_column_changed via timeline events (TaskMoved and TaskReopened) without expectedTaskColumnId", async () => {
      const { env, projectId, columns, task, checkpoint } =
        await setupWithGitCheckpoint();

      // Advance wall clock by > 1 ms so the move event strictly follows checkpoint.createdAt
      await new Promise((resolve) => setTimeout(resolve, 10));

      const activeCol = columns.find((c) => c.role === "active")!;
      await env.taskService.moveTask(projectId, task.id, {
        targetColumnId: activeCol.id,
      });

      const moved = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        checkpoint.id,
      );
      expect(moved.freshness).toBe("stale");
      expect(moved.stalenessReasons).toContain("task_column_changed");

      // Move to done, create a new checkpoint while in done, then reopen to active
      const doneCol = columns.find((c) => c.role === "done")!;
      await env.taskService.moveTask(projectId, task.id, {
        targetColumnId: doneCol.id,
        actorType: "human",
        confirmDoneMove: true,
      });
      const doneCheckpoint = await env.sessionService.checkpoint(projectId, {
        sessionId: checkpoint.sessionId,
        runId: checkpoint.runId ?? undefined,
        objective: "Verify TaskReopened drift",
        currentState: "Task in done column",
        nextAction: "Wait for reopen",
      });
      await new Promise((resolve) => setTimeout(resolve, 10));

      await env.taskService.moveTask(projectId, task.id, {
        targetColumnId: activeCol.id,
        actorType: "human",
        confirmDoneMove: true,
      });

      const reopened = await env.checkpointFreshnessService.validateCheckpoint(
        projectId,
        doneCheckpoint.checkpoint.id,
      );
      expect(reopened.freshness).toBe("stale");
      expect(reopened.stalenessReasons).toContain("task_column_changed");
    });
  });
});
