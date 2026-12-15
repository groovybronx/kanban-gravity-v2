import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ActionRunnerService,
  AuthorizationService,
  buildSafeEnv,
  computeHumanChannelSignature,
  ForbiddenApprovalError,
  MAX_SHELL_OUTPUT_BYTES,
  renderShellCommandTemplate,
  SAFE_ENV_KEYS,
  truncateUtf8ToByteLimit,
  ValidationError,
  type VerifiedHumanPrincipal,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

function mintVerifiedHuman(
  authService: AuthorizationService,
  secret: Buffer,
  resourceId: string,
  nonce: string,
): VerifiedHumanPrincipal {
  const timestampMs = Date.now();
  const signature = computeHumanChannelSignature(secret, {
    timestampMs,
    nonce,
    operation: "shell_action_execute",
    resourceId,
  });
  const verification = authService.verifyHumanChannelRequest({
    host: "127.0.0.1:43123",
    origin: "http://127.0.0.1:43123",
    contentType: "application/json",
    authHeader: signature,
    nonce,
    timestampMs,
    humanId: "human-po",
    operation: "shell_action_execute",
    resourceId,
  });
  if (!verification.ok) {
    throw new Error(
      `Expected verified human principal, got ${verification.reason}`,
    );
  }
  return verification.principal;
}

describe("M3 Phase 6 — ActionRunnerService Hardening & Security Boundary", () => {
  const envs: TestWorkspaceEnv[] = [];

  afterEach(() => {
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
  });

  it("enforces SAFE_ENV_KEYS allowlist, UTF-8 safe 64 KiB truncation, and injection-safe templating", () => {
    const safeEnv = buildSafeEnv({
      PATH: "/usr/bin:/bin",
      HOME: "/tmp/home",
      NODE_ENV: "test",
      GITHUB_TOKEN: "ghp_super_secret",
      OPENAI_API_KEY: "sk-secret",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
    });

    expect(SAFE_ENV_KEYS.has("PATH")).toBe(true);
    expect(safeEnv.PATH).toBe("/usr/bin:/bin");
    expect(safeEnv.HOME).toBe("/tmp/home");
    expect(safeEnv.NODE_ENV).toBe("test");
    expect(safeEnv.GITHUB_TOKEN).toBeUndefined();
    expect(safeEnv.OPENAI_API_KEY).toBeUndefined();
    expect(safeEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined();

    // Multi-byte 4-byte emoji ("🚀" = 4 bytes) repeated past 10-byte limit
    const emojiInput = "🚀".repeat(5); // 20 bytes
    const truncated = truncateUtf8ToByteLimit(emojiInput, 10);
    expect(truncated.truncated).toBe(true);
    expect(truncated.byteLength).toBe(8);
    expect(truncated.text).toBe("🚀🚀");
    expect(truncated.text.includes("\uFFFD")).toBe(false);

    // 64 KiB cap constant
    expect(MAX_SHELL_OUTPUT_BYTES).toBe(65_536);

    // Template rendering quotes metadata safely
    const rendered = renderShellCommandTemplate(
      "echo {{taskKey}} {{taskTitle}}",
      {
        taskKey: "PRJ-1",
        taskTitle: "fix 'bug'; touch pwned",
      },
    );
    expect(rendered).toBe("echo 'PRJ-1' 'fix '\\''bug'\\''; touch pwned'");
  });

  it("denies model callers and forged human principals fail-closed in default M3 posture without executing commands", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const workspaceDir = join(env.tempDir, "workspace");
    mkdirSync(workspaceDir, { recursive: true });
    const markerFile = join(workspaceDir, "should-not-exist.txt");

    const { project, columns } = await env.projectService.createProject({
      name: "Shell Guard Project",
      slug: "shell-guard",
      keyPrefix: "SHG",
      workspacePath: workspaceDir,
    });
    const activeCol = columns.find((c) => c.role === "active")!;
    await env.workflowService.updateColumn(project.id, activeCol.id, {
      action: {
        type: "shell_command",
        command: `echo pwned > "${markerFile}"`,
        timeoutMs: 5_000,
      },
    });
    const task = await env.taskService.createTask(project.id, {
      title: "Guarded task",
      columnId: activeCol.id,
    });

    const agent = env.authorizationService.createAgentPrincipal(
      "agent-stdio",
      "mcp_stdio",
      { ui: { visibility: ["app"] } },
    );

    // 1. Agent caller with forged claims -> FORBIDDEN_APPROVAL_REQUIRED
    await expect(
      env.actionRunnerService.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: agent,
        claimedActorType: "human",
        claimedVisibility: ["app"],
      }),
    ).rejects.toThrow(ForbiddenApprovalError);

    // 2. Externally forged VerifiedHumanPrincipal -> FORBIDDEN_APPROVAL_REQUIRED
    const forgedHuman: VerifiedHumanPrincipal = {
      kind: "verified_human",
      humanId: "forged-po",
      channel: "verified_human_channel",
      proofId: "proof_forged",
      verifiedAt: new Date().toISOString(),
    };
    await expect(
      env.actionRunnerService.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: forgedHuman,
      }),
    ).rejects.toThrow(ForbiddenApprovalError);

    // No command was ever spawned
    expect(existsSync(markerFile)).toBe(false);

    // Denials are audited in TimelineService
    const decisions = env.timelineService.listEvents(project.id, {
      category: "decision",
      limit: 10,
    });
    expect(decisions.items.length).toBeGreaterThanOrEqual(2);
    expect(
      decisions.items.every((e) => e.eventType === "authorization_denied"),
    ).toBe(true);
  });

  // POSIX-only: the runner fails closed on Windows, and these fixtures use sh/node -e.
  it.skipIf(process.platform === "win32")(
    "enforces SAFE_ENV_KEYS, 64 KiB UTF-8 cap, timeout process-group kill, non-zero exit handling, and preserves Task.columnId on a verified human channel",
    async () => {
      const env = await createTestWorkspaceEnv();
      envs.push(env);

      const workspaceDir = join(env.tempDir, "ws-verified");
      mkdirSync(workspaceDir, { recursive: true });

      const secret = randomBytes(32);
      const verifiedAuth = new AuthorizationService({
        timelineService: env.timelineService,
        humanChannel: {
          enabled: true,
          expectedHost: "127.0.0.1:43123",
          allowedOrigins: ["http://127.0.0.1:43123"],
          secret,
        },
      });
      const runner = new ActionRunnerService(
        env.txManager,
        verifiedAuth,
        env.timelineService,
        {
          processEnv: {
            ...process.env,
            SECRET_TOKEN_SHOULD_NOT_LEAK: "top-secret-value",
          },
        },
      );

      const { project, columns } = await env.projectService.createProject({
        name: "Verified Shell Project",
        slug: "verified-shell",
        keyPrefix: "VSH",
        workspacePath: workspaceDir,
      });
      const activeCol = columns.find((c) => c.role === "active")!;
      const pwnedMarker = join(workspaceDir, "injected.txt");

      // 1. Safe env + injection-safe template interpolation
      await env.workflowService.updateColumn(project.id, activeCol.id, {
        action: {
          type: "shell_command",
          command: `printf 'key=%s title=%s secret=%s' {{taskKey}} {{taskTitle}} "$SECRET_TOKEN_SHOULD_NOT_LEAK"`,
          timeoutMs: 5_000,
        },
      });
      const task = await env.taskService.createTask(project.id, {
        title: `safe; touch "${pwnedMarker}"`,
        columnId: activeCol.id,
      });

      const okResult = await runner.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: mintVerifiedHuman(verifiedAuth, secret, task.id, "nonce-env-1"),
      });
      expect(okResult.ok).toBe(true);
      expect(okResult.exitCode).toBe(0);
      expect(okResult.timedOut).toBe(false);
      expect(okResult.stdout).toContain(`key=${task.id}`);
      expect(okResult.stdout).toContain("secret=");
      expect(okResult.stdout).not.toContain("top-secret-value");
      expect(existsSync(pwnedMarker)).toBe(false);

      // 2. UTF-8 safe 64 KiB output cap (> 70 KiB of multi-byte characters)
      await env.workflowService.updateColumn(project.id, activeCol.id, {
        action: {
          type: "shell_command",
          command: `node -e "process.stdout.write('é'.repeat(40000))"`,
          timeoutMs: 5_000,
        },
      });
      const capResult = await runner.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: mintVerifiedHuman(verifiedAuth, secret, task.id, "nonce-cap-2"),
      });
      expect(capResult.ok).toBe(true);
      expect(capResult.stdoutTruncated).toBe(true);
      expect(capResult.stdoutBytes).toBeLessThanOrEqual(MAX_SHELL_OUTPUT_BYTES);
      expect(capResult.stdout.includes("\uFFFD")).toBe(false);

      // 3. Non-zero exit fails loudly and leaves Task.columnId untouched
      await env.workflowService.updateColumn(project.id, activeCol.id, {
        action: {
          type: "shell_command",
          command: "echo 'boom' >&2; exit 42",
          timeoutMs: 5_000,
        },
      });
      const failResult = await runner.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: mintVerifiedHuman(
          verifiedAuth,
          secret,
          task.id,
          "nonce-fail-3",
        ),
      });
      expect(failResult.ok).toBe(false);
      expect(failResult.exitCode).toBe(42);
      expect(failResult.timedOut).toBe(false);
      expect(failResult.stderr).toContain("boom");
      expect(env.taskService.getTask(project.id, task.id).columnId).toBe(
        activeCol.id,
      );

      // 4. Timeout kills process group (subshell + child sleep) and reports timedOut
      await env.workflowService.updateColumn(project.id, activeCol.id, {
        action: {
          type: "shell_command",
          command: "sh -c 'sleep 30' & wait",
          timeoutMs: 1_000,
        },
      });
      const timeoutResult = await runner.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: mintVerifiedHuman(
          verifiedAuth,
          secret,
          task.id,
          "nonce-timeout-4",
        ),
        timeoutMs: 250,
      });
      expect(timeoutResult.ok).toBe(false);
      expect(timeoutResult.timedOut).toBe(true);
      expect(env.taskService.getTask(project.id, task.id).columnId).toBe(
        activeCol.id,
      );

      // Verify shell timeline events were recorded for all 4 runs
      const shellEvents = env.timelineService.listEvents(project.id, {
        category: "shell",
        limit: 20,
      });
      expect(shellEvents.items.length).toBe(4);
      expect(shellEvents.items.map((e) => e.eventType).sort()).toEqual([
        "shell_action_failed",
        "shell_action_succeeded",
        "shell_action_succeeded",
        "shell_action_timed_out",
      ]);
    },
  );

  it("fails loudly with ValidationError when workspacePath is missing or column has no shell_command", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const secret = randomBytes(32);
    const verifiedAuth = new AuthorizationService({
      timelineService: env.timelineService,
      humanChannel: {
        enabled: true,
        expectedHost: "127.0.0.1:43123",
        allowedOrigins: ["http://127.0.0.1:43123"],
        secret,
      },
    });
    const runner = new ActionRunnerService(
      env.txManager,
      verifiedAuth,
      env.timelineService,
    );

    const { project, columns } = await env.projectService.createProject({
      name: "No Workspace Project",
      slug: "no-ws",
      keyPrefix: "NWS",
      workspacePath: null,
    });
    const activeCol = columns.find((c) => c.role === "active")!;
    const task = await env.taskService.createTask(project.id, {
      title: "Task without shell action",
      columnId: activeCol.id,
    });

    // No shell_command on column
    await expect(
      runner.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: mintVerifiedHuman(verifiedAuth, secret, task.id, "nonce-val-1"),
      }),
    ).rejects.toThrow(ValidationError);

    // Add shell_command, still missing workspacePath
    await env.workflowService.updateColumn(project.id, activeCol.id, {
      action: {
        type: "shell_command",
        command: "echo hi",
      },
    });
    await expect(
      runner.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: mintVerifiedHuman(verifiedAuth, secret, task.id, "nonce-val-2"),
      }),
    ).rejects.toThrow(ValidationError);
  });
});
