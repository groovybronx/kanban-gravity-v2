import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuthorizationService,
  computeHumanChannelSignature,
  DoneGateViolationError,
  ForbiddenApprovalError,
  type AuthorizedOperation,
  type VerifiedHumanPrincipal,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

const PRIVILEGED_OPERATIONS: ReadonlyArray<AuthorizedOperation> = [
  "task_move_to_done",
  "memory_governed_approve",
  "memory_governed_reject",
  "memory_governed_deprecate",
  "memory_approved_overwrite",
  "run_approve",
  "entity_hard_delete",
  "shell_action_execute",
  "project_admin",
  "workflow_admin",
];

const AUTONOMOUS_AND_SUPERVISED_OPERATIONS: ReadonlyArray<AuthorizedOperation> =
  [
    "context_read",
    "task_progress_update",
    "task_checklist_update",
    "idea_mutate",
    "memory_operational_write",
    "session_lifecycle",
    "checkpoint_save",
    "timeline_record",
    "memory_governed_propose",
    "memory_conflict_flag",
    "task_move_to_review",
    "run_submit_for_review",
  ];

describe("M3 Phase 5 — Server-Side AuthorizationService & Negative Security Tests", () => {
  const envs: TestWorkspaceEnv[] = [];

  afterEach(() => {
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
  });

  it("enforces POD-08 Option A tiers and denies ALL privileged operations fail-closed by default in M3", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);
    const { project } = await env.projectService.createProject({
      name: "Auth Project",
      slug: "auth-project",
      keyPrefix: "AUT",
    });

    expect(env.authorizationService.isHumanChannelEnabled()).toBe(false);
    const agent = env.authorizationService.createAgentPrincipal(
      "agent-stdio",
      "mcp_stdio",
      { ui: { visibility: ["app"] } },
    );

    // Autonomous & supervised operations are allowed for agents
    for (const operation of AUTONOMOUS_AND_SUPERVISED_OPERATIONS) {
      const decision = env.authorizationService.assertAuthorized({
        projectId: project.id,
        caller: agent,
        operation,
        resourceType: "task",
        resourceId: "res-1",
      });
      expect(decision.allowed).toBe(true);
    }

    // Every approval_required operation is unconditionally denied — even with forged human/UI claims
    for (const operation of PRIVILEGED_OPERATIONS) {
      expect(() =>
        env.authorizationService.assertAuthorized({
          projectId: project.id,
          caller: agent,
          operation,
          resourceType: "resource",
          resourceId: `res-${operation}`,
          claimedActorType: "human",
          claimedVisibility: ["app"],
        }),
      ).toThrow(ForbiddenApprovalError);
    }

    // Denials are audited in TimelineService without leaking credentials
    const timeline = env.timelineService.listEvents(project.id, {
      category: "decision",
      limit: 50,
    });
    const denialEvents = timeline.items.filter(
      (event) => event.eventType === "authorization_denied",
    );
    expect(denialEvents).toHaveLength(PRIVILEGED_OPERATIONS.length);
  });

  it("rejects forged VerifiedHumanPrincipal objects and refuses human channel requests when disabled", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);
    const { project } = await env.projectService.createProject({
      name: "Forge Test",
      slug: "forge-test",
      keyPrefix: "FRG",
    });

    const secret = randomBytes(32);
    const nowMs = 1_700_000_000_000;
    const enabledAuth = new AuthorizationService({
      timelineService: env.timelineService,
      now: () => new Date(nowMs),
      humanChannel: {
        enabled: true,
        expectedHost: "127.0.0.1:43123",
        allowedOrigins: ["vscode-webview://kanban-ui"],
        secret,
        requestTtlMs: 30_000,
      },
    });

    // Forged plain object pretending to be a VerifiedHumanPrincipal MUST be rejected
    const forgedPrincipal: VerifiedHumanPrincipal = {
      kind: "verified_human",
      humanId: "attacker",
      channel: "verified_human_channel",
      proofId: "forged-proof",
      verifiedAt: new Date(nowMs).toISOString(),
    };

    const decision = enabledAuth.authorize({
      projectId: project.id,
      caller: forgedPrincipal,
      operation: "shell_action_execute",
      resourceType: "column",
      resourceId: "col-1",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("unverified_human_principal");

    // Disabled M3 default channel rejects even a structurally valid signed request
    const validSig = computeHumanChannelSignature(secret, {
      timestampMs: nowMs,
      nonce: "nonce-disabled-1",
      operation: "task_move_to_done",
      resourceId: "task-1",
    });
    const disabledCheck = env.authorizationService.verifyHumanChannelRequest({
      host: "127.0.0.1:43123",
      origin: "vscode-webview://kanban-ui",
      contentType: "application/json",
      authHeader: validSig,
      nonce: "nonce-disabled-1",
      timestampMs: nowMs,
      operation: "task_move_to_done",
      resourceId: "task-1",
    });
    expect(disabledCheck).toEqual({
      ok: false,
      reason: "human_channel_disabled",
    });
  });

  it("enforces Host, Origin, Content-Type, TTL, anti-replay nonce, and constant-time HMAC on the human channel without leaking secrets", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);
    const { project } = await env.projectService.createProject({
      name: "Channel Hardening",
      slug: "channel-hardening",
      keyPrefix: "CHN",
    });

    const secret = randomBytes(32);
    const nowMs = 1_700_000_000_000;
    const auth = new AuthorizationService({
      timelineService: env.timelineService,
      now: () => new Date(nowMs),
      humanChannel: {
        enabled: true,
        expectedHost: "127.0.0.1:43123",
        allowedOrigins: ["vscode-webview://kanban-ui", "*"], // '*' must be ignored
        secret,
        requestTtlMs: 30_000,
      },
    });

    const sign = (nonce: string, timestampMs = nowMs) =>
      computeHumanChannelSignature(secret, {
        timestampMs,
        nonce,
        operation: "run_approve",
        resourceId: "run-99",
      });

    // Wrong Host
    expect(
      auth.verifyHumanChannelRequest({
        host: "evil.example:43123",
        origin: "vscode-webview://kanban-ui",
        contentType: "application/json",
        authHeader: sign("n-host"),
        nonce: "n-host",
        timestampMs: nowMs,
        operation: "run_approve",
        resourceId: "run-99",
      }),
    ).toEqual({ ok: false, reason: "invalid_host" });

    // Wrong / wildcard Origin
    expect(
      auth.verifyHumanChannelRequest({
        host: "127.0.0.1:43123",
        origin: "*",
        contentType: "application/json",
        authHeader: sign("n-origin"),
        nonce: "n-origin",
        timestampMs: nowMs,
        operation: "run_approve",
        resourceId: "run-99",
      }),
    ).toEqual({ ok: false, reason: "invalid_origin" });

    // Non-JSON Content-Type (CSRF simple form request)
    expect(
      auth.verifyHumanChannelRequest({
        host: "127.0.0.1:43123",
        origin: "vscode-webview://kanban-ui",
        contentType: "text/plain",
        authHeader: sign("n-ct"),
        nonce: "n-ct",
        timestampMs: nowMs,
        operation: "run_approve",
        resourceId: "run-99",
      }),
    ).toEqual({ ok: false, reason: "invalid_content_type" });

    // Missing credentials
    expect(
      auth.verifyHumanChannelRequest({
        host: "127.0.0.1:43123",
        origin: "vscode-webview://kanban-ui",
        contentType: "application/json",
        nonce: "n-missing",
        timestampMs: nowMs,
        operation: "run_approve",
        resourceId: "run-99",
      }),
    ).toEqual({ ok: false, reason: "missing_credentials" });

    // Expired timestamp
    expect(
      auth.verifyHumanChannelRequest({
        host: "127.0.0.1:43123",
        origin: "vscode-webview://kanban-ui",
        contentType: "application/json",
        authHeader: sign("n-expired", nowMs - 60_000),
        nonce: "n-expired",
        timestampMs: nowMs - 60_000,
        operation: "run_approve",
        resourceId: "run-99",
      }),
    ).toEqual({ ok: false, reason: "expired_request" });

    // Invalid signature
    expect(
      auth.verifyHumanChannelRequest({
        host: "127.0.0.1:43123",
        origin: "vscode-webview://kanban-ui",
        contentType: "application/json",
        authHeader: "0".repeat(64),
        nonce: "n-badsig",
        timestampMs: nowMs,
        operation: "run_approve",
        resourceId: "run-99",
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Valid signed request succeeds once
    const nonce = "n-valid-unique-1";
    const sig = sign(nonce);
    const verified = auth.verifyHumanChannelRequest({
      host: "127.0.0.1:43123",
      origin: "vscode-webview://kanban-ui",
      contentType: "application/json; charset=utf-8",
      authHeader: sig,
      nonce,
      timestampMs: nowMs,
      humanId: "owner-david",
      operation: "run_approve",
      resourceId: "run-99",
    });
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;

    const allowed = auth.assertAuthorized({
      projectId: project.id,
      caller: verified.principal,
      operation: "run_approve",
      resourceType: "run",
      resourceId: "run-99",
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.reason).toBe("allowed_verified_human");

    // Replaying the same nonce MUST be rejected
    expect(
      auth.verifyHumanChannelRequest({
        host: "127.0.0.1:43123",
        origin: "vscode-webview://kanban-ui",
        contentType: "application/json",
        authHeader: sig,
        nonce,
        timestampMs: nowMs,
        humanId: "owner-david",
        operation: "run_approve",
        resourceId: "run-99",
      }),
    ).toEqual({ ok: false, reason: "replayed_nonce" });

    // Audit trail records approval without leaking signature or nonce
    const timeline = env.timelineService.listEvents(project.id, {
      category: "decision",
      limit: 10,
    });
    const rawAuditJson = JSON.stringify(timeline.items);
    expect(rawAuditJson).toContain("authorization_approved");
    expect(rawAuditJson).not.toContain(sig);
    expect(rawAuditJson).not.toContain(nonce);
    expect(rawAuditJson).not.toContain(secret.toString("hex"));
  });

  it("verifies existing service-layer unconditional domain guards on direct service calls", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);
    const { project, columns } = await env.projectService.createProject({
      name: "Direct Guard Project",
      slug: "direct-guard-project",
      keyPrefix: "DGD",
    });
    const task = await env.taskService.createTask(project.id, {
      title: "Protected task",
    });
    const doneCol = columns.find((c) => c.role === "done")!;

    // Direct service call without human confirmation cannot move a task into Done
    await expect(
      env.taskService.moveTask(project.id, task.id, {
        targetColumnId: doneCol.id,
        actorType: "agent",
      }),
    ).rejects.toBeInstanceOf(DoneGateViolationError);

    // Direct service call from an agent cannot approve governed memory
    const proposed = await env.memoryService.propose(project.id, {
      themeId: "architecture",
      title: "Strict Auth Boundary",
      payload: {
        component: "authorization-service",
        decision: "Enforce server-side authorization fail-closed",
      },
      provenance: {
        sourceType: "session",
        sourceId: "sess-auth-1",
        evidencePaths: ["src/server/services/AuthorizationService.ts"],
      },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });

    await expect(
      env.memoryService.review(project.id, {
        entryId: proposed.entry.id,
        action: "approve",
        actorId: "agent-1",
        channel: "agent_tool",
      }),
    ).rejects.toThrow(ForbiddenApprovalError);
  });
});
