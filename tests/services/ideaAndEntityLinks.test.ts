import { afterEach, describe, expect, it } from "vitest";
import {
  CycleDetectedError,
  OrphanEntityLinkError,
  UnsupportedEntityTypeError,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

describe("IdeaService & EntityLinkService (Lifecycle, Triggers, DFS Cycles & Acceptance #13)", () => {
  let env: TestWorkspaceEnv | null = null;

  afterEach(() => {
    env?.cleanup();
    env = null;
  });

  it("supports full Idea lifecycle, repeated promotion, and archived restore branching", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "idea-life",
      name: "Idea Lifecycle",
      keyPrefix: "IDL",
    });

    const idea = await env.ideaService.captureIdea(project.id, {
      title: "Add FTS5 project memory",
      summary: "Lexical retrieval for project rules",
    });
    expect(idea.id).toBe("IDL-I1");
    expect(idea.status).toBe("captured");

    // captured -> exploring on explorationNotes update.
    const exploring = await env.ideaService.updateIdea(project.id, idea.id, {
      explorationNotes: "Use SQLite FTS5 with bm25 ranking.",
    });
    expect(exploring.status).toBe("exploring");

    // Archive and restore before promotion -> returns to exploring.
    const archived1 = await env.ideaService.updateIdea(project.id, idea.id, {
      archived: true,
    });
    expect(archived1.status).toBe("archived");
    const restored1 = await env.ideaService.updateIdea(project.id, idea.id, {
      archived: false,
    });
    expect(restored1.status).toBe("exploring");

    // Promote into 2 tasks -> sets status = promoted + creates derived_from links.
    const promo1 = await env.ideaService.promoteIdea(project.id, idea.id, {
      tasks: [
        { title: "Create memory_entries schema" },
        { title: "Wire FTS5 triggers" },
      ],
    });
    expect(promo1.idea.status).toBe("promoted");
    expect(promo1.tasks.map((t) => t.id)).toEqual(["IDL-1", "IDL-2"]);
    expect(promo1.links).toHaveLength(2);
    expect(promo1.links.every((l) => l.relation === "derived_from")).toBe(true);

    // Repeated promotion (POD-05) appends a 3rd task without mutating previous links.
    const promo2 = await env.ideaService.promoteIdea(project.id, idea.id, {
      tasks: [{ title: "Add 6-metric FTS5 benchmark" }],
    });
    expect(promo2.idea.status).toBe("promoted");
    expect(promo2.tasks.map((t) => t.id)).toEqual(["IDL-3"]);
    expect(
      env.entityLinkService.listLinksForEntity(project.id, "idea", idea.id),
    ).toHaveLength(3);

    // Archive and restore after promotion -> returns to promoted (because derived_from tasks exist).
    await env.ideaService.updateIdea(project.id, idea.id, { archived: true });
    const restored2 = await env.ideaService.updateIdea(project.id, idea.id, {
      archived: false,
    });
    expect(restored2.status).toBe("promoted");
  });

  it("enforces polymorphic SQLite triggers (including M1 memory guard) and iterative DFS cycle prevention", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "links-test",
      name: "Links Test",
      keyPrefix: "LNK",
    });

    const t1 = await env.taskService.createTask(project.id, {
      title: "Task 1",
    });
    const t2 = await env.taskService.createTask(project.id, {
      title: "Task 2",
    });
    const t3 = await env.taskService.createTask(project.id, {
      title: "Task 3",
    });

    // Rejects missing endpoints and M1 memory endpoints at repository level.
    await expect(
      env.entityLinkService.createLink(project.id, {
        sourceType: "task",
        sourceId: t1.id,
        targetType: "task",
        targetId: "LNK-999",
        relation: "blocks",
      }),
    ).rejects.toBeInstanceOf(OrphanEntityLinkError);

    await expect(
      env.entityLinkService.createLink(project.id, {
        sourceType: "task",
        sourceId: t1.id,
        targetType: "memory",
        targetId: "mem_1",
        relation: "implements",
      }),
    ).rejects.toBeInstanceOf(UnsupportedEntityTypeError);

    // Verify SQLite BEFORE INSERT trigger ALSO enforces ORPHAN_ENTITY_LINK on direct SQL insert.
    await expect(
      env.txManager.runInTransaction((db) => {
        db.prepare(
          `INSERT INTO entity_links (
            id, project_id, source_type, source_id, target_type, target_id,
            relation, created_by, created_at
          ) VALUES ('raw_1', ?, 'task', ?, 'memory', 'mem_1', 'implements', 'test', '2026-12-14T00:00:00Z');`,
        ).run(project.id, t1.id);
      }),
    ).rejects.toThrow(/ORPHAN_ENTITY_LINK/);

    // Causal cycle detection: t1 -> t2 -> t3, then t3 -> t1 must throw CycleDetectedError.
    await env.entityLinkService.createLink(project.id, {
      sourceType: "task",
      sourceId: t1.id,
      targetType: "task",
      targetId: t2.id,
      relation: "depends_on",
    });
    await env.entityLinkService.createLink(project.id, {
      sourceType: "task",
      sourceId: t2.id,
      targetType: "task",
      targetId: t3.id,
      relation: "blocks",
    });

    await expect(
      env.entityLinkService.createLink(project.id, {
        sourceType: "task",
        sourceId: t3.id,
        targetType: "task",
        targetId: t1.id,
        relation: "derived_from",
      }),
    ).rejects.toBeInstanceOf(CycleDetectedError);

    // Non-causal relation (relates_to) is allowed even when reverse causal path exists.
    const nonCausal = await env.entityLinkService.createLink(project.id, {
      sourceType: "task",
      sourceId: t3.id,
      targetType: "task",
      targetId: t1.id,
      relation: "relates_to",
    });
    expect(nonCausal.relation).toBe("relates_to");
  });

  it("Acceptance #13 (M1 fault-injection): mid-transaction failure during idea_promote executes full ROLLBACK and leaves DB integrity clean", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "fault-inj",
      name: "Fault Injection",
      keyPrefix: "FLT",
    });

    const idea = await env.ideaService.captureIdea(project.id, {
      title: "Atomic promotion candidate",
    });

    await expect(
      env.ideaService.promoteIdea(
        project.id,
        idea.id,
        {
          tasks: [
            { title: "First task (should roll back)" },
            { title: "Second task (never reached)" },
          ],
        },
        {
          onAfterTaskCreatedInTx: (_task, index) => {
            if (index === 0) {
              throw new Error(
                "Simulated mid-transaction failure after first task",
              );
            }
          },
        },
      ),
    ).rejects.toThrow("Simulated mid-transaction failure after first task");

    // Verify zero partial state was committed.
    expect(
      env.taskService.listTasks(project.id, { includeArchived: true }),
    ).toHaveLength(0);
    expect(env.entityLinkService.listLinksByProject(project.id)).toHaveLength(
      0,
    );
    expect(env.ideaService.getIdea(project.id, idea.id).status).toBe(
      "captured",
    );
    expect(env.projectService.getProject(project.id).nextTaskNumber).toBe(1);

    // Verify SQLite integrity_check and foreign_key_check are completely clean.
    const integrity = env.txManager.checkIntegrity();
    expect(integrity.quickCheckOk).toBe(true);
    expect(integrity.foreignKeyViolations).toEqual([]);
  });
});
