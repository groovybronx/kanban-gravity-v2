import { afterEach, describe, expect, it } from "vitest";
import {
  ArchivedProjectError,
  ColumnNotEmptyError,
  DoneGateViolationError,
  InvariantViolationError,
  RoleChangeConfirmationRequiredError,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

describe("ProjectService & WorkflowService (POD-03 Option A)", () => {
  let env: TestWorkspaceEnv | null = null;

  afterEach(() => {
    env?.cleanup();
    env = null;
  });

  it("seeds default 4-column POD-03 workflow and enforces minimum roles on update and delete", async () => {
    env = await createTestWorkspaceEnv();
    const { project, columns } = await env.projectService.createProject({
      slug: "kanban-v2",
      name: "Kanban Gravity V2",
      keyPrefix: "KBG",
    });

    expect(columns.map((c) => `${c.title}:${c.role}`)).toEqual([
      "To Do:backlog",
      "In Progress:active",
      "Review:review",
      "Done:done",
    ]);

    // Review column is optional -> can be deleted cleanly.
    await env.workflowService.deleteColumn(project.id, "col_review");
    expect(env.workflowService.listColumns(project.id)).toHaveLength(3);

    // Deleting the sole backlog, active, or done column must be rejected.
    await expect(
      env.workflowService.deleteColumn(project.id, "col_todo"),
    ).rejects.toBeInstanceOf(InvariantViolationError);
    await expect(
      env.workflowService.deleteColumn(project.id, "col_in_progress"),
    ).rejects.toBeInstanceOf(InvariantViolationError);
    await expect(
      env.workflowService.deleteColumn(project.id, "col_done"),
    ).rejects.toBeInstanceOf(InvariantViolationError);
  });

  it("requires explicit confirmRoleChange and emits WorkflowColumnRoleChanged on role change", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "role-test",
      name: "Role Test",
      keyPrefix: "RLT",
    });

    const qaCol = await env.workflowService.addColumn(project.id, {
      title: "QA",
      role: "review",
      wipLimit: 3,
    });

    // Title rename does not require role-change confirmation.
    const renamed = await env.workflowService.updateColumn(
      project.id,
      qaCol.id,
      {
        title: "QA Verification",
      },
    );
    expect(renamed.title).toBe("QA Verification");

    // Changing role without confirmRoleChange fails explicitly.
    await expect(
      env.workflowService.updateColumn(project.id, qaCol.id, {
        role: "active",
      }),
    ).rejects.toBeInstanceOf(RoleChangeConfirmationRequiredError);

    // Changing role with confirmRoleChange succeeds and logs WorkflowColumnRoleChanged.
    const changed = await env.workflowService.updateColumn(
      project.id,
      qaCol.id,
      {
        role: "active",
        confirmRoleChange: true,
      },
    );
    expect(changed.role).toBe("active");

    const events = env.timelineService.listEvents(project.id, { limit: 20 });
    expect(
      events.items.some((e) => e.eventType === "WorkflowColumnRoleChanged"),
    ).toBe(true);
  });

  it("blocks deleting a column with active tasks unless reassignToColumnId is provided, and preserves legacy metadata for archived tasks", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "col-del",
      name: "Column Deletion",
      keyPrefix: "CDL",
    });

    const secondActive = await env.workflowService.addColumn(project.id, {
      title: "Pairing",
      role: "active",
    });

    const activeTask = await env.taskService.createTask(project.id, {
      columnId: secondActive.id,
      title: "Active task in Pairing",
    });
    const archivedTask = await env.taskService.createTask(project.id, {
      columnId: secondActive.id,
      title: "Archived task in Pairing",
    });
    await env.taskService.setArchived(project.id, archivedTask.id, true);

    await expect(
      env.workflowService.deleteColumn(project.id, secondActive.id),
    ).rejects.toBeInstanceOf(ColumnNotEmptyError);

    await env.workflowService.deleteColumn(project.id, secondActive.id, {
      reassignToColumnId: "col_in_progress",
    });

    const movedActive = env.taskService.getTask(project.id, activeTask.id);
    expect(movedActive.columnId).toBe("col_in_progress");
    expect(movedActive.stageRole).toBe("active");

    const reassignedArchived = env.taskService.getTask(
      project.id,
      archivedTask.id,
    );
    expect(reassignedArchived.columnId).toBe("col_in_progress");
    expect(reassignedArchived.legacyColumnTitle).toBe("Pairing");
    expect(reassignedArchived.legacyColumnRole).toBe("active");
  });

  it("prevents archiving the last active project and makes archived projects read-only", async () => {
    env = await createTestWorkspaceEnv();
    const { project: p1 } = await env.projectService.createProject({
      slug: "p1",
      name: "Project One",
      keyPrefix: "PONE",
    });

    await expect(
      env.projectService.archiveProject(p1.id),
    ).rejects.toBeInstanceOf(InvariantViolationError);

    const { project: p2 } = await env.projectService.createProject({
      slug: "p2",
      name: "Project Two",
      keyPrefix: "PTWO",
    });

    const archived = await env.projectService.archiveProject(p1.id);
    expect(archived.status).toBe("archived");
    expect(env.projectService.listProjects().map((p) => p.id)).toEqual([p2.id]);
    expect(
      env.projectService.listProjects({ includeArchived: true }),
    ).toHaveLength(2);

    // Mutating an archived project fails loudly.
    await expect(
      env.taskService.createTask(p1.id, { title: "Should fail" }),
    ).rejects.toBeInstanceOf(ArchivedProjectError);
  });

  it("deletes a project and all dependent records while preserving other projects and enforcing Option A", async () => {
    env = await createTestWorkspaceEnv();
    const { project: p1 } = await env.projectService.createProject({
      slug: "del-p1",
      name: "Delete Target",
      keyPrefix: "DEL1",
    });

    // Cannot delete the last remaining active project.
    await expect(
      env.projectService.deleteProject(p1.id),
    ).rejects.toBeInstanceOf(InvariantViolationError);

    const { project: p2 } = await env.projectService.createProject({
      slug: "keep-p2",
      name: "Keep Me",
      keyPrefix: "KEEP",
    });

    const p1Task = await env.taskService.createTask(p1.id, {
      title: "Task to remove",
    });
    const p2Task = await env.taskService.createTask(p2.id, {
      title: "Task to keep",
    });
    await env.ideaService.captureIdea(p1.id, { title: "Idea to remove" });

    // Direct deletes on append-only timeline_events must still fail while project exists.
    await expect(
      env.txManager.runInTransaction((db) => {
        db.prepare("DELETE FROM timeline_events WHERE project_id = ?;").run(
          p1.id,
        );
      }),
    ).rejects.toThrow();

    const deleted = await env.projectService.deleteProject(p1.id);
    expect(deleted.deletedProjectId).toBe(p1.id);
    expect(deleted.deletedProjectName).toBe("Delete Target");

    expect(env.projectService.listProjects().map((p) => p.id)).toEqual([p2.id]);
    expect(env.taskService.listTasks(p2.id).map((t) => t.id)).toEqual([
      p2Task.id,
    ]);
    expect(() => env!.taskService.getTask(p1.id, p1Task.id)).toThrow();

    const integrity = env.txManager.checkIntegrity();
    expect(integrity.quickCheckOk).toBe(true);
    expect(integrity.foreignKeyViolations).toEqual([]);

    const markerRows = env.txManager.runReadOnly((db) =>
      db.prepare("SELECT project_id FROM _project_deletions;").all(),
    );
    expect(markerRows).toHaveLength(0);

    // Deleting the remaining active project must still be rejected.
    await expect(
      env.projectService.deleteProject(p2.id),
    ).rejects.toBeInstanceOf(InvariantViolationError);
  });

  it("blocks non-human actors from bypassing Done Gate via column role change or column deletion reassignment", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "col-gate",
      name: "Column Gate",
      keyPrefix: "CGT",
    });

    const extraReview = await env.workflowService.addColumn(project.id, {
      title: "QA",
      role: "review",
    });
    await env.taskService.createTask(project.id, {
      columnId: extraReview.id,
      title: "Waiting QA",
    });

    await expect(
      env.workflowService.updateColumn(project.id, extraReview.id, {
        role: "done",
        confirmRoleChange: true,
        actorType: "agent",
        actorId: "agent-1",
      }),
    ).rejects.toBeInstanceOf(DoneGateViolationError);

    await expect(
      env.workflowService.deleteColumn(project.id, extraReview.id, {
        reassignToColumnId: "col_done",
        actorType: "agent",
        actorId: "agent-1",
      }),
    ).rejects.toBeInstanceOf(DoneGateViolationError);
  });
});
