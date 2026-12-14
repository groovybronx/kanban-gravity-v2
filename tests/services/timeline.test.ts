import { afterEach, describe, expect, it } from "vitest";
import { NotFoundError, ValidationError } from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

describe("TimelineService (append-only pagination & FTS5 search)", () => {
  let env: TestWorkspaceEnv | null = null;

  afterEach(() => {
    env?.cleanup();
    env = null;
  });

  it("paginates events deterministically by cursor and searches via fts_timeline", async () => {
    env = await createTestWorkspaceEnv();
    const { project } = await env.projectService.createProject({
      slug: "timeline-test",
      name: "Timeline Test",
      keyPrefix: "TML",
    });

    await env.taskService.createTask(project.id, {
      title: "Implement FTS5 tokenizer",
    });
    await env.taskService.createTask(project.id, {
      title: "Configure WAL journal",
    });
    await env.ideaService.captureIdea(project.id, {
      title: "Explore telemetry retention",
    });

    // Cursor pagination (page size 2 across 4 total events: ProjectCreated + 2 tasks + 1 idea).
    const page1 = env.timelineService.listEvents(project.id, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = env.timelineService.listEvents(project.id, {
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).toBeNull();

    const allIds = [...page1.items, ...page2.items].map((e) => e.id);
    expect(new Set(allIds).size).toBe(4);

    // FTS5 search matches indexed summary text.
    const matches = env.timelineService.searchEvents(project.id, "tokenizer");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.eventType).toBe("TaskCreated");
    expect(matches[0]?.summary).toContain("tokenizer");

    // Missing project throws NotFoundError instead of returning empty list.
    expect(() => env?.timelineService.listEvents("prj_missing")).toThrow(
      NotFoundError,
    );
    expect(() =>
      env?.timelineService.searchEvents("prj_missing", "tokenizer"),
    ).toThrow(NotFoundError);

    // Malformed FTS5 query maps to ValidationError instead of raw SQLite error.
    expect(() =>
      env?.timelineService.searchEvents(project.id, "foo OR"),
    ).toThrow(ValidationError);
  });
});
