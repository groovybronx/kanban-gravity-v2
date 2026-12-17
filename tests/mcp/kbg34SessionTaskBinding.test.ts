import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import {
  createKanbanServerRuntime,
  type KanbanServerRuntime,
} from "../../src/server/mcp/runtime.js";

interface TestHarness {
  readonly dir: string;
  readonly runtime: KanbanServerRuntime;
  readonly client: Client;
  readonly close: () => Promise<void>;
}

const activeHarnesses: TestHarness[] = [];

async function createHarness(): Promise<TestHarness> {
  const dir = mkdtempSync(join(tmpdir(), "kanban-kbg34-"));
  const dbPath = join(dir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({
    name: "kbg34-regression-client",
    version: "1.0.0",
  });
  await client.connect(clientTransport);

  const harness: TestHarness = {
    dir,
    runtime,
    client,
    close: async () => {
      await client.close();
      await server.close();
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

function parseJsonTool(result: CallToolResult): {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string };
} {
  const textBlock = result.content.find((c) => c.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Expected text content block");
  }
  const parsed = JSON.parse(textBlock.text) as Record<string, unknown>;
  if (result.isError) {
    const errObj =
      (parsed["error"] as
        { readonly code: string; readonly message: string } | undefined) ??
      (parsed as { readonly code: string; readonly message: string });
    return { ok: false, error: errObj };
  }
  return { ok: true, data: parsed };
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (h) {
      await h.close();
    }
  }
});

describe("KBG-34: Multi-task ExecutionRun & SessionCheckpoint task binding", () => {
  it("preserves the exact 37-tool MCP contract", async () => {
    const { client } = await createHarness();
    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(37);
  });

  it("chains multiple tasks in one AgentSession with keepSessionActive and populates task_get runs + latestCheckpoint for every task", async () => {
    const { client, runtime } = await createHarness();
    const { project } = await runtime.projectService.createProject({
      name: "KBG34 Wave Project",
      slug: "kbg34-wave",
      keyPrefix: "WAV",
    });
    const taskA = await runtime.taskService.createTask(project.id, {
      title: "Wave Task A",
    });
    const taskB = await runtime.taskService.createTask(project.id, {
      title: "Wave Task B",
    });

    // 1. Start session bound to Task A
    const startA = parseJsonTool(
      (await client.callTool({
        name: "session_start",
        arguments: {
          projectId: project.id,
          taskId: taskA.id,
          agentIdentity: "wave-agent",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(startA.ok).toBe(true);
    const sessionA = startA.data?.["session"] as Record<string, unknown>;
    const runA = startA.data?.["run"] as Record<string, unknown>;
    expect(sessionA["activeTaskId"]).toBe(taskA.id);
    expect(runA["taskId"]).toBe(taskA.id);
    expect(startA.data?.["warning"]).toBeUndefined();

    // 2. Checkpoint Task A WITHOUT passing runId -> auto-resolves active run,
    //    increments heartbeatSeq, records touchedFiles, and replays idempotently
    const chkA1 = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionA["id"]),
          objective: "Complete Wave Task A",
          currentState: "Implemented Task A logic",
          nextAction: "Move Task A to review",
          touchedFiles: ["src/a.ts"],
          idempotencyKey: "kbg34-chk-a-1",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(chkA1.ok).toBe(true);
    const checkpointA1 = chkA1.data?.["checkpoint"] as Record<string, unknown>;
    const updatedRunA = chkA1.data?.["run"] as Record<string, unknown>;
    expect(checkpointA1["taskId"]).toBe(taskA.id);
    expect(checkpointA1["runId"]).toBe(runA["id"]);
    expect(updatedRunA["id"]).toBe(runA["id"]);
    expect(updatedRunA["heartbeatSeq"]).toBe(2);
    expect(updatedRunA["touchedFiles"]).toEqual(["src/a.ts"]);

    // Idempotent replay without runId must return idempotentHit: true
    const chkA1Replay = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionA["id"]),
          objective: "Complete Wave Task A",
          currentState: "Implemented Task A logic",
          nextAction: "Move Task A to review",
          idempotencyKey: "kbg34-chk-a-1",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(chkA1Replay.ok).toBe(true);
    expect(chkA1Replay.data?.["idempotentHit"]).toBe(true);

    // 3. End Task A run as awaiting_review while keeping the AgentSession active
    const endA = parseJsonTool(
      (await client.callTool({
        name: "session_end",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionA["id"]),
          outcome: "awaiting_review",
          keepSessionActive: true,
          summary: "Task A ready for review",
          touchedFiles: ["src/a.ts", "tests/a.test.ts"],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(endA.ok).toBe(true);
    const endSessionA = endA.data?.["session"] as Record<string, unknown>;
    const endRunA = endA.data?.["run"] as Record<string, unknown>;
    const endChkA = endA.data?.["checkpoint"] as Record<string, unknown>;
    expect(endSessionA["status"]).toBe("active");
    expect(endSessionA["endedAt"]).toBeNull();
    expect(endSessionA["activeTaskId"]).toBeNull();
    expect(endRunA["status"]).toBe("awaiting_review");
    expect(endRunA["touchedFiles"]).toEqual(["src/a.ts", "tests/a.test.ts"]);
    expect(endChkA["taskId"]).toBe(taskA.id);
    expect(endChkA["runId"]).toBe(runA["id"]);

    // 3b. Retrying the identical no-runId Task A checkpoint immediately after
    //     ending Task A with keepSessionActive: true must still replay idempotently
    const chkA1ReplayAfterEnd = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionA["id"]),
          objective: "Complete Wave Task A",
          currentState: "Implemented Task A logic",
          nextAction: "Move Task A to review",
          idempotencyKey: "kbg34-chk-a-1",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(chkA1ReplayAfterEnd.ok).toBe(true);
    expect(chkA1ReplayAfterEnd.data?.["idempotentHit"]).toBe(true);
    expect(
      (chkA1ReplayAfterEnd.data?.["checkpoint"] as Record<string, unknown>)[
        "id"
      ],
    ).toBe(checkpointA1["id"]);
    expect(
      (chkA1ReplayAfterEnd.data?.["run"] as Record<string, unknown>)["id"],
    ).toBe(runA["id"]);

    // 4. Resume the SAME session on Task B
    const startB = parseJsonTool(
      (await client.callTool({
        name: "session_start",
        arguments: {
          projectId: project.id,
          resumeSessionId: String(sessionA["id"]),
          taskId: taskB.id,
          agentIdentity: "wave-agent",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(startB.ok).toBe(true);
    const sessionB = startB.data?.["session"] as Record<string, unknown>;
    const runB = startB.data?.["run"] as Record<string, unknown>;
    expect(sessionB["id"]).toBe(sessionA["id"]);
    expect(sessionB["activeTaskId"]).toBe(taskB.id);
    expect(runB["taskId"]).toBe(taskB.id);
    expect(runB["id"]).not.toBe(runA["id"]);

    // 4b. Retrying the identical no-runId Task A checkpoint after starting Task B
    //     must still replay idempotently, while explicit different runId/taskId conflict
    const chkA1ReplayOnTaskB = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionA["id"]),
          objective: "Complete Wave Task A",
          currentState: "Implemented Task A logic",
          nextAction: "Move Task A to review",
          idempotencyKey: "kbg34-chk-a-1",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(chkA1ReplayOnTaskB.ok).toBe(true);
    expect(chkA1ReplayOnTaskB.data?.["idempotentHit"]).toBe(true);
    expect(
      (chkA1ReplayOnTaskB.data?.["checkpoint"] as Record<string, unknown>)[
        "id"
      ],
    ).toBe(checkpointA1["id"]);

    const chkA1ConflictRun = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionA["id"]),
          runId: String(runB["id"]),
          objective: "Complete Wave Task A",
          currentState: "Implemented Task A logic",
          nextAction: "Move Task A to review",
          idempotencyKey: "kbg34-chk-a-1",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(chkA1ConflictRun.ok).toBe(false);
    expect(chkA1ConflictRun.error?.code).toBe("CONFLICT");

    const chkA1ConflictTask = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionA["id"]),
          taskId: taskB.id,
          objective: "Complete Wave Task A",
          currentState: "Implemented Task A logic",
          nextAction: "Move Task A to review",
          idempotencyKey: "kbg34-chk-a-1",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(chkA1ConflictTask.ok).toBe(false);
    expect(chkA1ConflictTask.error?.code).toBe("CONFLICT");

    // 5. End Task B and close the session (keepSessionActive omitted)
    const endB = parseJsonTool(
      (await client.callTool({
        name: "session_end",
        arguments: {
          projectId: project.id,
          sessionId: String(sessionB["id"]),
          outcome: "awaiting_review",
          summary: "Task B ready for review",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(endB.ok).toBe(true);
    const endSessionB = endB.data?.["session"] as Record<string, unknown>;
    expect(endSessionB["status"]).toBe("completed");
    expect(endSessionB["endedAt"]).not.toBeNull();

    // 6. Verify BOTH tasks have non-empty runs and latestCheckpoint via task_get
    const getA = parseJsonTool(
      (await client.callTool({
        name: "task_get",
        arguments: { projectId: project.id, taskId: taskA.id, format: "json" },
      })) as CallToolResult,
    );
    expect(getA.ok).toBe(true);
    const runsA = getA.data?.["runs"] as Array<Record<string, unknown>>;
    const latestChkA = getA.data?.["latestCheckpoint"] as Record<
      string,
      unknown
    >;
    expect(runsA).toHaveLength(1);
    expect(runsA[0]?.["id"]).toBe(runA["id"]);
    expect(runsA[0]?.["status"]).toBe("awaiting_review");
    expect(latestChkA["taskId"]).toBe(taskA.id);
    expect(latestChkA["runId"]).toBe(runA["id"]);
    expect(latestChkA["currentState"]).toBe("Task A ready for review");

    const getB = parseJsonTool(
      (await client.callTool({
        name: "task_get",
        arguments: { projectId: project.id, taskId: taskB.id, format: "json" },
      })) as CallToolResult,
    );
    expect(getB.ok).toBe(true);
    const runsB = getB.data?.["runs"] as Array<Record<string, unknown>>;
    const latestChkB = getB.data?.["latestCheckpoint"] as Record<
      string,
      unknown
    >;
    expect(runsB).toHaveLength(1);
    expect(runsB[0]?.["id"]).toBe(runB["id"]);
    expect(runsB[0]?.["status"]).toBe("awaiting_review");
    expect(latestChkB["taskId"]).toBe(taskB.id);
    expect(latestChkB["runId"]).toBe(runB["id"]);
    expect(latestChkB["currentState"]).toBe("Task B ready for review");

    // 7. Verify timeline events distinguish keepSessionActive: true vs full session end
    const timeline = runtime.timelineService.listEvents(project.id, {
      category: "session",
      limit: 20,
    });
    const runEndEvent = timeline.items.find(
      (ev) =>
        ev.runId === runA["id"] && ev.eventType === "run_ended_awaiting_review",
    );
    expect(runEndEvent).toBeDefined();
    expect(runEndEvent?.summary).toContain("session kept active");
    const runEndPayload = JSON.parse(
      runEndEvent?.payloadJson ?? "{}",
    ) as Record<string, unknown>;
    expect(runEndPayload["keepSessionActive"]).toBe(true);

    const sessionEndEvent = timeline.items.find(
      (ev) =>
        ev.runId === runB["id"] &&
        ev.eventType === "session_ended_awaiting_review",
    );
    expect(sessionEndEvent).toBeDefined();
    expect(sessionEndEvent?.summary).toContain(
      `Session ${String(sessionA["id"])} ended`,
    );
    const sessionEndPayload = JSON.parse(
      sessionEndEvent?.payloadJson ?? "{}",
    ) as Record<string, unknown>;
    expect(sessionEndPayload["keepSessionActive"]).toBeUndefined();
  });

  it("warns on unbound session_start, supports explicit taskId on session_checkpoint, and rejects invalid taskId or keepSessionActive without a run", async () => {
    const { client, runtime } = await createHarness();
    const { project } = await runtime.projectService.createProject({
      name: "KBG34 Guardrails",
      slug: "kbg34-guardrails",
      keyPrefix: "GRD",
    });
    const taskA = await runtime.taskService.createTask(project.id, {
      title: "Guardrail Task A",
    });
    const taskB = await runtime.taskService.createTask(project.id, {
      title: "Guardrail Task B",
    });

    // 1. Unbound session_start emits non-blocking warning
    const unboundStart = parseJsonTool(
      (await client.callTool({
        name: "session_start",
        arguments: {
          projectId: project.id,
          agentIdentity: "unbound-agent",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(unboundStart.ok).toBe(true);
    expect(unboundStart.data?.["run"]).toBeNull();
    expect(unboundStart.data?.["warning"]).toEqual(
      expect.stringContaining("without taskId"),
    );
    expect(unboundStart.data?.["warning"]).toEqual(
      expect.stringContaining("session_checkpoint"),
    );
    const sessionId = String(
      (unboundStart.data?.["session"] as Record<string, unknown>)["id"],
    );

    // 2. session_checkpoint with explicit taskId on unbound session binds checkpoint
    const explicitChk = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId,
          taskId: taskA.id,
          objective: "Record triage note for Task A",
          currentState: "Scoped Task A",
          nextAction: "Bind run on Task A",
          idempotencyKey: "kbg34-runless-task-a",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(explicitChk.ok).toBe(true);
    expect(
      (explicitChk.data?.["checkpoint"] as Record<string, unknown>)["taskId"],
    ).toBe(taskA.id);

    // 2b. Replaying the runless task-bound checkpoint with the same taskId hits idempotently,
    //     while a taskless request reusing the same key must fail with CONFLICT
    const explicitChkReplay = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId,
          taskId: taskA.id,
          objective: "Record triage note for Task A",
          currentState: "Scoped Task A",
          nextAction: "Bind run on Task A",
          idempotencyKey: "kbg34-runless-task-a",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(explicitChkReplay.ok).toBe(true);
    expect(explicitChkReplay.data?.["idempotentHit"]).toBe(true);

    const tasklessReplayConflict = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId,
          objective: "Unrelated taskless checkpoint",
          currentState: "No task",
          nextAction: "Should conflict",
          idempotencyKey: "kbg34-runless-task-a",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(tasklessReplayConflict.ok).toBe(false);
    expect(tasklessReplayConflict.error?.code).toBe("CONFLICT");

    // 3. Unknown taskId on session_checkpoint fails loudly with NOT_FOUND
    const badTaskChk = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId,
          taskId: "GRD-999",
          nextAction: "Should fail",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(badTaskChk.ok).toBe(false);
    expect(badTaskChk.error?.code).toBe("NOT_FOUND");

    // 4. keepSessionActive: true without an active run fails loudly with INVALID_STATE
    const badKeepActive = parseJsonTool(
      (await client.callTool({
        name: "session_end",
        arguments: {
          projectId: project.id,
          sessionId,
          outcome: "awaiting_review",
          keepSessionActive: true,
          summary: "Should fail without run",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(badKeepActive.ok).toBe(false);
    expect(badKeepActive.error?.code).toBe("INVALID_STATE");

    // 5. Bind session to Task A, then pass conflicting taskId=Task B to session_checkpoint -> VALIDATION_ERROR
    const bound = parseJsonTool(
      (await client.callTool({
        name: "session_start",
        arguments: {
          projectId: project.id,
          resumeSessionId: sessionId,
          taskId: taskA.id,
          agentIdentity: "unbound-agent",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(bound.ok).toBe(true);

    const mismatchedChk = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId,
          taskId: taskB.id,
          nextAction: "Should fail due to mismatch",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(mismatchedChk.ok).toBe(false);
    expect(mismatchedChk.error?.code).toBe("VALIDATION_ERROR");

    // 5b. Even after binding the session to Task A, a taskless retry of the earlier
    //     runless task-bound checkpoint key must still conflict (session.activeTaskId
    //     is not treated as proof of the original request scope)
    const tasklessReplayAfterBind = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId,
          nextAction: "Should still conflict",
          idempotencyKey: "kbg34-runless-task-a",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(tasklessReplayAfterBind.ok).toBe(false);
    expect(tasklessReplayAfterBind.error?.code).toBe("CONFLICT");

    // 6. When activeTaskId is set but its active run is not "running" (e.g. blocked),
    //    omitting runId on session_checkpoint saves an unbound checkpoint and emits a warning
    const blockedEnd = parseJsonTool(
      (await client.callTool({
        name: "session_end",
        arguments: {
          projectId: project.id,
          sessionId,
          outcome: "blocked",
          summary: "Waiting on external dependency",
          blockerReason: "External API down",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(blockedEnd.ok).toBe(true);

    const unboundActiveTaskChk = parseJsonTool(
      (await client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId: project.id,
          sessionId,
          objective: "Follow-up note while run is blocked",
          currentState: "Still waiting",
          nextAction: "Retry once dependency recovers",
          touchedFiles: ["src/ignored.ts"],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(unboundActiveTaskChk.ok).toBe(true);
    expect(unboundActiveTaskChk.data?.["run"]).toBeNull();
    expect(
      (unboundActiveTaskChk.data?.["checkpoint"] as Record<string, unknown>)[
        "runId"
      ],
    ).toBeNull();
    expect(
      (unboundActiveTaskChk.data?.["checkpoint"] as Record<string, unknown>)[
        "taskId"
      ],
    ).toBe(taskA.id);
    expect(unboundActiveTaskChk.data?.["warning"]).toEqual(
      expect.stringContaining("without run binding"),
    );
    expect(unboundActiveTaskChk.data?.["warning"]).toEqual(
      expect.stringContaining("blocked"),
    );
  });
});
