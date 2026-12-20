import { afterEach, describe, expect, it } from "vitest";
import {
  DoneGateViolationError,
  InvariantViolationError,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

describe("TaskService & Checklist (Acceptance #1 M1 scope + Done Gate + WIP warning)", () => {
  let env: TestWorkspaceEnv | null = null;

  afterEach(() => {
    env?.cleanup();
    env = null;
  });

  it("Acceptance #1 (M1 work-domain): assigns <PREFIX>-<N> in non-done column, derives stageRole, and supports incremental checklist toggle + tag append without clobbering arrays", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "acc-1",
      name: "Acceptance One",
      keyPrefix: "KBG",
    });

    // Rejects direct creation in a terminal done column.
    await expect(
      env.taskService.createTask(project.id, {
        columnId: "col_done",
        title: "Invalid direct done task",
      }),
    ).rejects.toBeInstanceOf(InvariantViolationError);

    const created = await env.taskService.createTask(project.id, {
      title: "Build SQLite storage engine",
      tags: ["m1", "storage"],
      linkedFiles: ["src/server/storage/SqliteTransactionManager.ts"],
      checklist: [
        { text: "Configure WAL + busy_timeout", done: false },
        { text: "Add retry clamping", done: false },
      ],
      actorType: "agent",
      actorId: "agent-1",
    });

    expect(created.id).toBe("KBG-1");
    expect(created.columnId).toBe("col_todo");
    expect(created.stageRole).toBe("backlog");
    expect(created.checklist).toHaveLength(2);

    const firstItemId = created.checklist[0]?.id;
    const secondItemId = created.checklist[1]?.id;
    expect(firstItemId).toBeDefined();
    expect(secondItemId).toBeDefined();

    // Incremental checklist toggle + tag append must NOT clobber linkedFiles or untouched checklist items.
    const updated = await env.taskService.updateTask(project.id, created.id, {
      addTags: ["sqlite", "m1"],
      checklistOps: [
        { op: "toggle", itemId: firstItemId ?? "" },
        { op: "add", text: "Verify PRAGMA foreign_key_check" },
      ],
      actorType: "agent",
      actorId: "agent-1",
    });

    expect(updated.tags).toEqual(["m1", "storage", "sqlite"]);
    expect(updated.linkedFiles).toEqual([
      "src/server/storage/SqliteTransactionManager.ts",
    ]);
    expect(updated.checklist).toHaveLength(3);
    expect(updated.checklist[0]?.done).toBe(true);
    expect(updated.checklist[1]?.done).toBe(false);
    expect(updated.checklist[2]?.text).toBe("Verify PRAGMA foreign_key_check");

    // Moving column dynamically updates derived stageRole (no stored taskStatus).
    const moved = await env.taskService.moveTask(project.id, created.id, {
      targetColumnId: "col_in_progress",
      actorType: "agent",
      actorId: "agent-1",
    });
    expect(moved.task.stageRole).toBe("active");
    expect(moved.wipWarning).toBeNull();
  });

  it("emits advisory wipWarning without blocking moveTask and enforces Done Gate against agent moves", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "wip-done",
      name: "WIP and Done Gate",
      keyPrefix: "WPD",
    });

    await env.workflowService.updateColumn(project.id, "col_in_progress", {
      wipLimit: 1,
    });

    const t1 = await env.taskService.createTask(project.id, {
      title: "Task 1",
    });
    const t2 = await env.taskService.createTask(project.id, {
      title: "Task 2",
    });

    const move1 = await env.taskService.moveTask(project.id, t1.id, {
      targetColumnId: "col_in_progress",
      actorType: "human",
    });
    expect(move1.wipWarning).toBeNull();

    const move2 = await env.taskService.moveTask(project.id, t2.id, {
      targetColumnId: "col_in_progress",
      actorType: "human",
    });
    expect(move2.task.columnId).toBe("col_in_progress");
    expect(move2.wipWarning).toEqual({
      columnId: "col_in_progress",
      columnTitle: "In Progress",
      currentCount: 2,
      wipLimit: 1,
    });

    // Agent can move to review, but NEVER directly into done.
    const toReview = await env.taskService.moveTask(project.id, t1.id, {
      targetColumnId: "col_review",
      actorType: "agent",
      actorId: "agent-1",
    });
    expect(toReview.task.stageRole).toBe("review");

    await expect(
      env.taskService.moveTask(project.id, t1.id, {
        targetColumnId: "col_done",
        actorType: "agent",
        actorId: "agent-1",
      }),
    ).rejects.toBeInstanceOf(DoneGateViolationError);

    // Human without confirmDoneMove: true and system actor are also blocked by Done Gate.
    await expect(
      env.taskService.moveTask(project.id, t1.id, {
        targetColumnId: "col_done",
        actorType: "human",
        actorId: "human",
      }),
    ).rejects.toBeInstanceOf(DoneGateViolationError);

    await expect(
      env.taskService.moveTask(project.id, t1.id, {
        targetColumnId: "col_done",
        actorType: "system",
        actorId: "system",
        confirmDoneMove: true,
      }),
    ).rejects.toBeInstanceOf(DoneGateViolationError);

    // Human with explicit confirmDoneMove: true can move to done.
    const toDone = await env.taskService.moveTask(project.id, t1.id, {
      targetColumnId: "col_done",
      actorType: "human",
      actorId: "human",
      confirmDoneMove: true,
    });
    expect(toDone.task.stageRole).toBe("done");
  });

  it("rejects edits/blocking on archived tasks, enforces dense task ordering on move, and rejects invalid dueDate / unknown keys", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "dense-order",
      name: "Dense Order",
      keyPrefix: "DNS",
    });

    const t1 = await env.taskService.createTask(project.id, { title: "First" });
    const t2 = await env.taskService.createTask(project.id, {
      title: "Second",
    });
    const t3 = await env.taskService.createTask(project.id, { title: "Third" });

    // Moving t3 to sortOrder 0 must shift t1 and t2 cleanly with zero ties.
    await env.taskService.moveTask(project.id, t3.id, {
      targetColumnId: "col_todo",
      sortOrder: 0,
    });
    const ordered = env.taskService.listTasks(project.id, {
      columnId: "col_todo",
    });
    expect(ordered.map((t) => [t.id, t.sortOrder])).toEqual([
      [t3.id, 0],
      [t1.id, 1],
      [t2.id, 2],
    ]);

    // Invalid ISO timestamp and unknown keys are rejected.
    await expect(
      env.taskService.createTask(project.id, {
        title: "Bad date",
        dueDate: "tomorrow",
      }),
    ).rejects.toThrow(/ISO-8601/i);

    await expect(
      env.workflowService.updateColumn(project.id, "col_todo", {
        sortOrderTypo: 1,
      } as unknown as Record<string, unknown>),
    ).rejects.toThrow(/Unrecognized key/i);

    // Archived tasks reject updateTask and setBlocked.
    await env.taskService.setArchived(project.id, t1.id, true);
    await expect(
      env.taskService.updateTask(project.id, t1.id, {
        title: "Mutated while archived",
      }),
    ).rejects.toBeInstanceOf(InvariantViolationError);
    await expect(
      env.taskService.setBlocked(
        project.id,
        t1.id,
        true,
        "Blocked while archived",
      ),
    ).rejects.toBeInstanceOf(InvariantViolationError);
  });

  it("handles blockers, archive/restore (preserving links), and hard delete (cleaning up links + audit event)", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "life-test",
      name: "Lifecycle Test",
      keyPrefix: "LFT",
    });

    const t1 = await env.taskService.createTask(project.id, {
      title: "Task A",
    });
    const t2 = await env.taskService.createTask(project.id, {
      title: "Task B",
    });
    const link = await env.entityLinkService.createLink(project.id, {
      sourceType: "task",
      sourceId: t2.id,
      targetType: "task",
      targetId: t1.id,
      relation: "depends_on",
    });

    const blocked = await env.taskService.setBlocked(
      project.id,
      t2.id,
      true,
      "Waiting on Task A",
    );
    expect(blocked.blocked).toBe(true);
    expect(blocked.blockerReason).toBe("Waiting on Task A");

    const unblocked = await env.taskService.setBlocked(
      project.id,
      t2.id,
      false,
      null,
    );
    expect(unblocked.blocked).toBe(false);
    expect(unblocked.blockerReason).toBeNull();

    // Archiving keeps EntityLinks intact and prevents column moves.
    await env.taskService.setArchived(project.id, t1.id, true);
    expect(
      env.entityLinkService.listLinksForEntity(project.id, "task", t1.id),
    ).toHaveLength(1);
    await expect(
      env.taskService.moveTask(project.id, t1.id, {
        targetColumnId: "col_in_progress",
      }),
    ).rejects.toBeInstanceOf(InvariantViolationError);

    await env.taskService.setArchived(project.id, t1.id, false);

    // Hard delete removes links and logs audit event with removedLinkIds.
    const deleted = await env.taskService.deleteTask(project.id, t1.id, {
      actorType: "human",
      actorId: "human_test",
    });
    expect(deleted.removedLinkIds).toEqual([link.id]);
    expect(env.entityLinkService.listLinksByProject(project.id)).toHaveLength(
      0,
    );

    const events = env.timelineService.listEvents(project.id, { limit: 20 });
    const deleteEvt = events.items.find((e) => e.eventType === "TaskDeleted");
    expect(deleteEvt?.significance).toBe("audit");
    expect(deleteEvt?.payloadJson).toContain(link.id);
  });

  it("replays createTask on matching idempotencyKey and rejects non-human deleteTask (P1)", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      name: "Idem Project",
      slug: "idem-project",
      keyPrefix: "IDM",
    });

    const first = await env.taskService.createTask(project.id, {
      title: "Idempotent Task",
      idempotencyKey: "task-idem-1",
      actorType: "agent",
      actorId: "agent-1",
    });
    const replay = await env.taskService.createTask(project.id, {
      title: "Idempotent Task",
      idempotencyKey: "task-idem-1",
      actorType: "agent",
      actorId: "agent-1",
    });
    expect(replay.id).toBe(first.id);
    expect(env.taskService.listTasks(project.id)).toHaveLength(1);

    await expect(
      env.taskService.deleteTask(project.id, first.id),
    ).rejects.toThrow(/requires an explicit human actor/);
    await expect(
      env.taskService.deleteTask(project.id, first.id, {
        actorType: "agent",
        actorId: "agent-1",
      }),
    ).rejects.toThrow(/requires an explicit human actor/);
  });
});
