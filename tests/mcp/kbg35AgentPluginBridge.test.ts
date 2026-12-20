import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  handleHookEvent,
  handlePreInvocationHook,
  handleSessionStartHook,
  handleStopHook,
} from "../../src/server/hooks/hookHandlers.js";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import {
  createKanbanServerRuntime,
  type KanbanServerRuntime,
} from "../../src/server/mcp/runtime.js";
import {
  findExactWorkspaceMatch,
  normalizeWorkspacePath,
} from "../../src/server/services/workspaceMatcher.js";

interface ConnectedHarness {
  readonly dir: string;
  readonly dbPath: string;
  readonly runtime: KanbanServerRuntime;
  readonly client: Client;
  readonly cleanup: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }
});

async function createHarness(): Promise<ConnectedHarness> {
  const dir = mkdtempSync(join(tmpdir(), "kanban-kbg35-"));
  const dbPath = join(dir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({
    dbPath,
    uiHtmlProvider: () => "<!doctype html><title>KBG-35 Test</title>",
  });
  const server = createKanbanMcpServer(runtime);
  const client = new Client({
    name: "kbg35-test-client",
    version: "1.0.0",
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  const cleanup = async (): Promise<void> => {
    await client.close();
    await server.close();
    runtime.close();
    rmSync(dir, { recursive: true, force: true });
  };
  cleanups.push(cleanup);

  return { dir, dbPath, runtime, client, cleanup };
}

function parseToolJson(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null || !("content" in result)) {
    throw new Error("Expected MCP tool result with content.");
  }
  const content = (
    result as {
      readonly content?: ReadonlyArray<{
        readonly type: string;
        readonly text?: string;
      }>;
    }
  ).content;
  const first = content?.[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error("Expected text tool result.");
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("KBG-35: Autonomous Agent <-> Plugin Bridge", () => {
  it("matches workspacePath strictly by exact normalized path (no parent/subdirectory false positives)", () => {
    const root = mkdtempSync(join(tmpdir(), "kanban-ws-match-"));
    cleanups.push(async () => {
      rmSync(root, { recursive: true, force: true });
    });

    const repoA = join(root, "repo-a");
    const repoANested = join(repoA, "packages", "sub");
    const repoB = join(root, "repo-b");
    const repoALink = join(root, "repo-a-link");
    mkdirSync(repoANested, { recursive: true });
    mkdirSync(repoB, { recursive: true });
    symlinkSync(repoA, repoALink, "dir");

    const projects = [
      { id: "prj_a", workspacePath: repoA },
      { id: "prj_b", workspacePath: repoB },
    ];

    expect(findExactWorkspaceMatch(projects, `${repoA}/`)?.id).toBe("prj_a");
    expect(findExactWorkspaceMatch(projects, repoALink)?.id).toBe("prj_a");
    expect(findExactWorkspaceMatch(projects, [repoANested, repoB])?.id).toBe(
      "prj_b",
    );
    // Strict exact match: nested directory and parent root MUST NOT match.
    expect(findExactWorkspaceMatch(projects, repoANested)).toBeNull();
    expect(findExactWorkspaceMatch(projects, root)).toBeNull();
    expect(() =>
      findExactWorkspaceMatch(
        [...projects, { id: "prj_a_duplicate", workspacePath: repoA }],
        repoA,
      ),
    ).toThrow(/matches multiple active projects/);
    expect(normalizeWorkspacePath(`${repoA}/`)).toBe(
      normalizeWorkspacePath(repoALink),
    );
  });

  it("omits duplicate MCP server instructions in favor of plugin/rules/AGENTS.md", async () => {
    const { client } = await createHarness();
    expect(client.getInstructions()).toBeUndefined();
  });

  it("resolves single project automatically, matches exact workspacePath, and fails loudly on multi-project ambiguity", async () => {
    const { dir, runtime, client } = await createHarness();
    const wsAlpha = join(dir, "alpha");
    const wsBeta = join(dir, "beta");
    const wsAlphaSub = join(wsAlpha, "src");
    mkdirSync(wsAlphaSub, { recursive: true });
    mkdirSync(wsBeta, { recursive: true });

    const { project: alpha } = await runtime.projectService.createProject({
      slug: "alpha",
      name: "Alpha",
      keyPrefix: "ALP",
      workspacePath: wsAlpha,
    });

    // Single active project resolves cleanly even when projectId is omitted.
    const singleRes = await client.callTool({
      name: "project_open",
      arguments: { format: "json" },
    });
    expect(singleRes.isError).not.toBe(true);
    const singlePayload = parseToolJson(singleRes);
    expect((singlePayload["project"] as { id: string }).id).toBe(alpha.id);

    // Add a second active project -> omitting both projectId and workspacePath must fail loudly.
    const { project: beta } = await runtime.projectService.createProject({
      slug: "beta",
      name: "Beta",
      keyPrefix: "BET",
      workspacePath: wsBeta,
    });

    const ambiguousRes = await client.callTool({
      name: "project_get_context",
      arguments: { format: "json" },
    });
    expect(ambiguousRes.isError).toBe(true);
    const ambiguousErr = parseToolJson(ambiguousRes)["error"] as {
      code: string;
      message: string;
      details: { availableProjects: ReadonlyArray<string> };
    };
    expect(ambiguousErr.code).toBe("VALIDATION_ERROR");
    expect(ambiguousErr.details.availableProjects).toHaveLength(2);

    // Passing exact workspacePath resolves Beta cleanly across project_list, project_open, project_get_context, session_start.
    const listRes = await client.callTool({
      name: "project_list",
      arguments: { workspacePath: wsBeta, format: "json" },
    });
    expect(listRes.isError).not.toBe(true);
    const listPayload = parseToolJson(listRes);
    expect(listPayload["matchedProjectId"]).toBe(beta.id);
    expect(listPayload["activeProjectId"]).toBe(beta.id);

    const ctxRes = await client.callTool({
      name: "project_get_context",
      arguments: { workspacePath: `${wsBeta}/`, format: "json" },
    });
    expect(ctxRes.isError).not.toBe(true);
    expect(parseToolJson(ctxRes)["projectId"]).toBe(beta.id);

    const sessionRes = await client.callTool({
      name: "session_start",
      arguments: {
        workspacePath: wsBeta,
        agentIdentity: "agent:test-kbg35",
        format: "json",
      },
    });
    expect(sessionRes.isError).not.toBe(true);
    const sessionPayload = parseToolJson(sessionRes);
    expect((sessionPayload["session"] as { projectId: string }).projectId).toBe(
      beta.id,
    );

    // Nested subdirectory must NOT match parent project Alpha.
    const nestedRes = await client.callTool({
      name: "project_open",
      arguments: { workspacePath: wsAlphaSub, format: "json" },
    });
    expect(nestedRes.isError).toBe(true);
    expect((parseToolJson(nestedRes)["error"] as { code: string }).code).toBe(
      "NOT_FOUND",
    );

    // Omitting agentIdentity defaults deterministically to Antigravity_AI (or agent:<externalConversationId>).
    const defaultIdRes = await client.callTool({
      name: "session_start",
      arguments: {
        projectId: alpha.id,
        format: "json",
      },
    });
    expect(defaultIdRes.isError).not.toBe(true);
    expect(
      (parseToolJson(defaultIdRes)["session"] as { agentIdentity: string })
        .agentIdentity,
    ).toBe("Antigravity_AI");

    const convDerivedIdRes = await client.callTool({
      name: "session_start",
      arguments: {
        projectId: beta.id,
        externalConversationId: "conv-auto-99",
        format: "json",
      },
    });
    expect(convDerivedIdRes.isError).not.toBe(true);
    expect(
      (parseToolJson(convDerivedIdRes)["session"] as { agentIdentity: string })
        .agentIdentity,
    ).toBe("agent:conv-auto-99");
  });

  it("SessionStart hook emits {} for untracked workspaces/missing DB and injects concise context for tracked workspaces", async () => {
    const { dir, dbPath, runtime } = await createHarness();
    const wsTracked = join(dir, "tracked");
    const wsUntracked = join(dir, "untracked");
    mkdirSync(wsTracked, { recursive: true });
    mkdirSync(wsUntracked, { recursive: true });

    const { project } = await runtime.projectService.createProject({
      slug: "tracked",
      name: "Tracked App",
      keyPrefix: "TRK",
      workspacePath: wsTracked,
    });
    const task = await runtime.taskService.createTask(project.id, {
      title: "Ship hooks",
    });
    const started = await runtime.sessionService.startSession(project.id, {
      agentIdentity: "agent:conv-1",
      taskId: task.id,
      externalConversationId: "conv-1",
    });
    await runtime.sessionService.checkpoint(project.id, {
      sessionId: started.session.id,
      runId: started.run?.id,
      taskId: task.id,
      objective: "Build hooks",
      currentState: "In progress",
      nextAction: "Run validation",
    });
    await runtime.conversationService.queueInstruction(project.id, {
      scopeType: "task",
      scopeId: task.id,
      content: "Please prioritize hook tests",
    });

    // Missing DB fails open with empty object.
    expect(
      handleSessionStartHook(
        {
          hookEventName: "SessionStart",
          workspacePaths: [wsTracked],
        },
        { dbPath: join(dir, "does-not-exist.db") },
      ),
    ).toEqual({});

    // Untracked workspace emits zero tokens.
    expect(
      handleSessionStartHook(
        {
          hookEventName: "SessionStart",
          workspacePaths: [wsUntracked],
        },
        { dbPath },
      ),
    ).toEqual({});

    // Tracked workspace injects projectId, counts, checkpoint, and pending instruction.
    const out = handleHookEvent(
      {
        hookEventName: "SessionStart",
        conversationId: "conv-2",
        workspacePaths: [wsTracked],
      },
      { dbPath },
    );
    expect("injectSteps" in out && out.injectSteps?.length === 1).toBe(true);
    const msg =
      "injectSteps" in out
        ? (out.injectSteps?.[0]?.systemMessage.systemMessage ?? "")
        : "";
    expect(msg).toContain(project.id);
    expect(msg).toContain("Tracked App");
    expect(msg).not.toContain("Run validation");
    expect(msg).not.toContain("Please prioritize hook tests");
    expect(msg).toContain('agentIdentity: "agent:conv-2"');
    expect(msg).toContain('externalConversationId: "conv-2"');

    // Without conversationId, SessionStart emits the deterministic Antigravity_AI fallback.
    const noConvOut = handleSessionStartHook(
      {
        hookEventName: "SessionStart",
        workspacePaths: [wsTracked],
      },
      { dbPath },
    );
    const noConvMsg =
      noConvOut.injectSteps?.[0]?.systemMessage.systemMessage ?? "";
    expect(noConvMsg).toContain('agentIdentity: "Antigravity_AI"');
    expect(noConvMsg).not.toContain("externalConversationId");

    const sameTaskOut = handleSessionStartHook(
      {
        hookEventName: "SessionStart",
        conversationId: "conv-1",
        workspacePaths: [wsTracked],
      },
      { dbPath },
    );
    const sameTaskMsg =
      sameTaskOut.injectSteps?.[0]?.systemMessage.systemMessage ?? "";
    expect(sameTaskMsg).toContain("Please prioritize hook tests");
    expect(sameTaskMsg).toContain("Run validation");
  });

  it("PreInvocation hook gates on invocationNum === 0, debounces, and surfaces new UI instructions & memory reviews", async () => {
    const { dir, dbPath, runtime } = await createHarness();
    const wsTracked = join(dir, "tracked-pre");
    const artifactDir = join(dir, "artifacts");
    mkdirSync(wsTracked, { recursive: true });
    mkdirSync(artifactDir, { recursive: true });

    const { project } = await runtime.projectService.createProject({
      slug: "tracked-pre",
      name: "Tracked Pre",
      keyPrefix: "TPR",
      workspacePath: wsTracked,
    });

    // Ignored when invocationNum !== 0.
    expect(
      handlePreInvocationHook(
        {
          hookEventName: "PreInvocation",
          invocationNum: 1,
          conversationId: "conv-pre",
          artifactDirectoryPath: artifactDir,
          workspacePaths: [wsTracked],
        },
        { dbPath, nowIso: "2020-01-01T00:00:00.000Z" },
      ),
    ).toEqual({});

    // First turn seeds baseline watermark silently (no duplicate of SessionStart).
    expect(
      handlePreInvocationHook(
        {
          hookEventName: "PreInvocation",
          invocationNum: 0,
          conversationId: "conv-pre",
          artifactDirectoryPath: artifactDir,
          workspacePaths: [wsTracked],
        },
        { dbPath, nowIso: "2020-01-01T00:00:00.000Z" },
      ),
    ).toEqual({});

    // Second turn with no changes emits {}.
    expect(
      handlePreInvocationHook(
        {
          hookEventName: "PreInvocation",
          invocationNum: 0,
          conversationId: "conv-pre",
          artifactDirectoryPath: artifactDir,
          workspacePaths: [wsTracked],
        },
        { dbPath, nowIso: "2020-01-01T00:01:00.000Z" },
      ),
    ).toEqual({});

    // Queue a new human UI instruction + approve a memory entry.
    await runtime.conversationService.queueInstruction(project.id, {
      scopeType: "project",
      content: "Switch to strict mode",
    });
    for (let index = 0; index < 12; index += 1) {
      await runtime.conversationService.queueInstruction(project.id, {
        scopeType: "project",
        content: `Queued instruction ${index + 1}`,
      });
    }
    const proposed = await runtime.memoryService.propose(project.id, {
      themeId: "convention",
      title: "Use exact path matching",
      payload: {
        area: "mcp",
        topic: "workspace-resolution",
        standard: "Exact normalized path match only",
        rationale: "Avoid nested repository false positives",
      },
      provenance: {
        sourceType: "manual",
        sourceId: "kbg-35-test",
        evidencePaths: ["src/server/services/workspaceMatcher.ts"],
      },
    });
    await runtime.memoryService.review(project.id, {
      entryId: proposed.entry.id,
      action: "approve",
      actorId: "human_ui",
      channel: "human_ui",
    });
    // Next turn detects both updates once.
    const updateOut = handlePreInvocationHook(
      {
        hookEventName: "PreInvocation",
        invocationNum: 0,
        conversationId: "conv-pre",
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsTracked],
      },
      { dbPath, nowIso: "2099-01-01T00:00:00.000Z" },
    );
    const updateMsg =
      updateOut.injectSteps?.[0]?.systemMessage.systemMessage ?? "";
    expect(updateMsg).toContain("Switch to strict mode");
    expect(updateMsg).toContain("Queued instruction 12");
    expect(updateMsg).toContain("New human UI instructions (13)");
    expect(updateMsg).toContain("Use exact path matching");
    expect(updateMsg).toContain("<untrusted-json>");

    // Subsequent turn is debounced and emits {}.
    expect(
      handlePreInvocationHook(
        {
          hookEventName: "PreInvocation",
          invocationNum: 0,
          conversationId: "conv-pre",
          artifactDirectoryPath: artifactDir,
          workspacePaths: [wsTracked],
        },
        { dbPath, nowIso: "2099-01-01T00:01:00.000Z" },
      ),
    ).toEqual({});
  });

  it("Stop hook prompts once for uncheckpointed active run on matching conversationId and never loops", async () => {
    const { dir, dbPath, runtime } = await createHarness();
    const ws = join(dir, "stop-ws");
    mkdirSync(ws, { recursive: true });

    const { project } = await runtime.projectService.createProject({
      slug: "stop-ws",
      name: "Stop WS",
      keyPrefix: "STP",
      workspacePath: ws,
    });
    const task = await runtime.taskService.createTask(project.id, {
      title: "Uncheckpointed task",
    });

    const started = await runtime.sessionService.startSession(project.id, {
      agentIdentity: "agent:conv-stop",
      taskId: task.id,
      externalConversationId: "conv-stop",
    });

    // Non-matching conversationId emits {}.
    expect(
      handleStopHook(
        {
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          continuationActive: false,
          conversationId: "conv-other",
        },
        { dbPath },
      ),
    ).toEqual({});

    // Matching conversationId with 0 checkpoints prompts once with decision: "continue".
    const remind = handleStopHook(
      {
        hookEventName: "Stop",
        terminationReason: "NO_TOOL_CALL",
        continuationActive: false,
        conversationId: "conv-stop",
      },
      { dbPath },
    );
    expect(remind.decision).toBe("continue");
    expect(remind.reason).toContain(started.session.id);
    expect(remind.reason).toContain(task.id);

    // When continuationActive is true, never loops.
    expect(
      handleStopHook(
        {
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          continuationActive: true,
          conversationId: "conv-stop",
        },
        { dbPath },
      ),
    ).toEqual({});

    // Once a checkpoint is saved for the run, Stop hook emits {}.
    await runtime.sessionService.checkpoint(project.id, {
      sessionId: started.session.id,
      runId: started.run?.id,
      taskId: task.id,
      objective: "Save progress",
      currentState: "Done",
      nextAction: "Review",
    });
    expect(
      handleStopHook(
        {
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          continuationActive: false,
          conversationId: "conv-stop",
        },
        { dbPath },
      ),
    ).toEqual({});

    await new Promise((resolve) => setTimeout(resolve, 5));
    await runtime.sessionService.heartbeat(project.id, {
      sessionId: started.session.id,
      runId: started.run?.id,
    });
    expect(
      handleStopHook(
        {
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          continuationActive: false,
          conversationId: "conv-stop",
        },
        { dbPath },
      ).decision,
    ).toBe("continue");
  });

  it("keeps governance cursors across SessionStart reviews and resets them when a conversation changes projects", async () => {
    const { dir, dbPath, runtime } = await createHarness();
    const wsA = join(dir, "cursor-a");
    const wsB = join(dir, "cursor-b");
    const artifactDir = join(dir, "cursor-artifacts");
    mkdirSync(wsA, { recursive: true });
    mkdirSync(wsB, { recursive: true });
    mkdirSync(artifactDir, { recursive: true });
    const { project: projectA } = await runtime.projectService.createProject({
      slug: "cursor-a",
      name: "Cursor A",
      keyPrefix: "CRA",
      workspacePath: wsA,
    });
    const { project: projectB } = await runtime.projectService.createProject({
      slug: "cursor-b",
      name: "Cursor B",
      keyPrefix: "CRB",
      workspacePath: wsB,
    });

    handleSessionStartHook(
      {
        hookEventName: "SessionStart",
        conversationId: "cursor-conversation",
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsA],
      },
      { dbPath },
    );

    const createApprovedMemory = async (
      projectId: string,
      title: string,
      topic: string,
    ): Promise<void> => {
      const proposed = await runtime.memoryService.propose(projectId, {
        themeId: "convention",
        title,
        payload: {
          area: "hooks",
          topic,
          standard: `${topic} standard`,
          rationale: "Exercise per-conversation governance cursors",
        },
        provenance: {
          sourceType: "manual",
          sourceId: "kbg-35-test",
          evidencePaths: ["src/server/hooks/hookHandlers.ts"],
        },
      });
      await runtime.memoryService.review(projectId, {
        entryId: proposed.entry.id,
        action: "approve",
        actorId: "human_ui",
        channel: "human_ui",
      });
    };

    await createApprovedMemory(
      projectA.id,
      "Approved after session start",
      "cursor-a-topic",
    );
    const firstUpdate = handlePreInvocationHook(
      {
        hookEventName: "PreInvocation",
        invocationNum: 0,
        conversationId: "cursor-conversation",
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsA],
      },
      { dbPath },
    );
    expect(firstUpdate.injectSteps?.[0]?.systemMessage.systemMessage).toContain(
      "Approved after session start",
    );

    await createApprovedMemory(
      projectB.id,
      "Review after workspace switch",
      "cursor-b-topic",
    );
    const switchedUpdate = handlePreInvocationHook(
      {
        hookEventName: "PreInvocation",
        invocationNum: 0,
        conversationId: "cursor-conversation",
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsB],
      },
      { dbPath },
    );
    expect(
      switchedUpdate.injectSteps?.[0]?.systemMessage.systemMessage,
    ).toContain("Review after workspace switch");
  });

  it("auto-detects active workspace from MCP roots/list and cwd without trusting shared hook hints", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbg35-host-roots-"));
    const dbPath = join(dir, "kanban-v2.db");
    const wsAlpha = join(dir, "alpha");
    const wsBeta = join(dir, "beta");
    const wsGamma = join(dir, "gamma");
    mkdirSync(wsAlpha, { recursive: true });
    mkdirSync(wsBeta, { recursive: true });
    mkdirSync(wsGamma, { recursive: true });

    const runtime = await createKanbanServerRuntime({
      dbPath,
      uiHtmlProvider: () => "<html><body>ok</body></html>",
    });

    const { project: alpha } = await runtime.projectService.createProject({
      name: "Alpha",
      slug: "alpha",
      keyPrefix: "ALP",
      workspacePath: wsAlpha,
    });
    const { project: beta } = await runtime.projectService.createProject({
      name: "Beta",
      slug: "beta",
      keyPrefix: "BET",
      workspacePath: wsBeta,
    });
    const { project: gamma } = await runtime.projectService.createProject({
      name: "Gamma",
      slug: "gamma",
      keyPrefix: "GAM",
      workspacePath: wsGamma,
    });

    let currentRoots: Array<{ uri: string; name?: string }> = [
      { uri: pathToFileURL(wsBeta).href, name: "beta" },
    ];
    let rootsFailuresRemaining = 1;
    let currentCwd = join(dir, "unrelated-cwd");

    const server = createKanbanMcpServer(runtime, {
      getCwd: () => currentCwd,
    });
    const client = new Client(
      { name: "kbg35-roots-client", version: "1.0.0" },
      { capabilities: { roots: { listChanged: true } } },
    );
    client.setRequestHandler(ListRootsRequestSchema, () => {
      if (rootsFailuresRemaining > 0) {
        rootsFailuresRemaining -= 1;
        throw new Error("Temporary roots/list failure");
      }
      return { roots: currentRoots };
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    cleanups.push(async () => {
      await Promise.allSettled([client.close(), server.close()]);
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // 1. Failed roots/list remains dirty and succeeds on the next project_list call.
    const listDuringFailure = await client.callTool({
      name: "project_list",
      arguments: { format: "json" },
    });
    expect(parseToolJson(listDuringFailure)["activeProjectId"]).toBeNull();

    // 2. MCP roots/list resolves Beta automatically without passing workspacePath.
    const listFromRoots = await client.callTool({
      name: "project_list",
      arguments: { format: "json" },
    });
    const rootsData = parseToolJson(listFromRoots);
    expect(rootsData["activeProjectId"]).toBe(beta.id);
    expect(rootsData["matchedProjectId"]).toBe(beta.id);

    // 3. notifications/roots/list_changed updates cached roots to Gamma.
    currentRoots = [{ uri: pathToFileURL(wsGamma).href, name: "gamma" }];
    await client.notification({ method: "notifications/roots/list_changed" });
    const listAfterRootsChange = await client.callTool({
      name: "project_list",
      arguments: { format: "json" },
    });
    const changedData = parseToolJson(listAfterRootsChange);
    expect(changedData["activeProjectId"]).toBe(gamma.id);
    expect(changedData["matchedProjectId"]).toBe(gamma.id);

    // 4. When roots are empty, falls back to server cwd if it matches an active project.
    currentRoots = [];
    currentCwd = wsBeta;
    await client.notification({ method: "notifications/roots/list_changed" });
    const listFromCwd = await client.callTool({
      name: "project_list",
      arguments: { format: "json" },
    });
    const cwdData = parseToolJson(listFromCwd);
    expect(cwdData["activeProjectId"]).toBe(beta.id);
    expect(cwdData["matchedProjectId"]).toBe(beta.id);

    // 5. A workspace from another client is not shared as selection authority.
    currentCwd = join(dir, "unrelated-cwd");
    handleSessionStartHook(
      {
        hookEventName: "SessionStart",
        workspacePaths: [wsGamma],
      },
      { dbPath },
    );
    const listFromHookHint = await client.callTool({
      name: "project_list",
      arguments: { format: "json" },
    });
    const hintData = parseToolJson(listFromHookHint);
    expect(hintData["activeProjectId"]).toBeNull();
    expect(hintData["matchedProjectId"]).toBeUndefined();

    // 6. Explicit workspacePath still overrides host auto-detection.
    const listExplicit = await client.callTool({
      name: "project_list",
      arguments: { workspacePath: wsAlpha, format: "json" },
    });
    const explicitData = parseToolJson(listExplicit);
    expect(explicitData["activeProjectId"]).toBe(alpha.id);
    expect(explicitData["matchedProjectId"]).toBe(alpha.id);
  });
});
