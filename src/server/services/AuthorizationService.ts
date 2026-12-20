import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { ForbiddenApprovalError } from "../../shared/errors.js";
import type { TimelineService } from "./TimelineService.js";

export type SupervisionLevel =
  "autonomous" | "supervised" | "approval_required";

export type AuthorizedOperation =
  // Autonomous (POD-08 Option A)
  | "context_read"
  | "task_progress_update"
  | "task_checklist_update"
  | "idea_mutate"
  | "memory_operational_write"
  | "session_lifecycle"
  | "checkpoint_save"
  | "timeline_record"
  // Supervised (POD-08 Option A)
  | "memory_governed_propose"
  | "memory_conflict_flag"
  | "task_move_to_review"
  | "run_submit_for_review"
  // Approval Required — Privileged Human-Only (POD-08 Option A + TU-1 fail-closed)
  | "task_move_to_done"
  | "memory_governed_approve"
  | "memory_governed_reject"
  | "memory_governed_deprecate"
  | "memory_approved_overwrite"
  | "run_approve"
  | "entity_hard_delete"
  | "shell_action_execute"
  | "project_admin"
  | "workflow_admin";

export const OPERATION_SUPERVISION_POLICY: Readonly<
  Record<AuthorizedOperation, SupervisionLevel>
> = {
  context_read: "autonomous",
  task_progress_update: "autonomous",
  task_checklist_update: "autonomous",
  idea_mutate: "autonomous",
  memory_operational_write: "autonomous",
  session_lifecycle: "autonomous",
  checkpoint_save: "autonomous",
  timeline_record: "autonomous",

  memory_governed_propose: "supervised",
  memory_conflict_flag: "supervised",
  task_move_to_review: "supervised",
  run_submit_for_review: "supervised",

  task_move_to_done: "approval_required",
  memory_governed_approve: "approval_required",
  memory_governed_reject: "approval_required",
  memory_governed_deprecate: "approval_required",
  memory_approved_overwrite: "approval_required",
  run_approve: "approval_required",
  entity_hard_delete: "approval_required",
  shell_action_execute: "approval_required",
  project_admin: "approval_required",
  workflow_admin: "approval_required",
};

export interface UntrustedAgentPrincipal {
  readonly kind: "agent";
  readonly agentId: string;
  readonly channel: "mcp_stdio" | "direct_service";
  /** Advisory metadata (e.g., _meta.ui.visibility) is NEVER trusted for auth. */
  readonly untrustedMetadata?: Readonly<Record<string, unknown>>;
}

export interface VerifiedHumanPrincipal {
  readonly kind: "verified_human";
  readonly humanId: string;
  readonly channel: "verified_human_channel";
  readonly proofId: string;
  readonly verifiedAt: string;
  readonly boundOperation?: AuthorizedOperation;
  readonly boundResourceId?: string;
  readonly expiresAtMs?: number;
}

export type CallerPrincipal = UntrustedAgentPrincipal | VerifiedHumanPrincipal;

export interface AuthorizationRequest {
  readonly projectId?: string;
  readonly caller: CallerPrincipal;
  readonly operation: AuthorizedOperation;
  readonly resourceType: string;
  readonly resourceId: string;
  /** Any client-declared claims (actorType/role/visibility) — explicitly ignored for privilege escalation. */
  readonly claimedActorType?: string;
  readonly claimedVisibility?: ReadonlyArray<string>;
}

export type AuthorizationDenialReason =
  | "human_channel_unavailable"
  | "unverified_human_principal"
  | "approval_required_agent_denied"
  | "invalid_caller_principal";

export interface AuthorizationDecision {
  readonly allowed: boolean;
  readonly operation: AuthorizedOperation;
  readonly supervisionLevel: SupervisionLevel;
  readonly reason:
    | "allowed_autonomous"
    | "allowed_supervised"
    | "allowed_verified_human"
    | AuthorizationDenialReason;
}

export interface HumanChannelConfig {
  /**
   * Must remain `false` in M3 (TU-1 / POD-09 fail-closed posture) unless a
   * trustworthy host-mediated or out-of-band authenticated channel is proven.
   */
  readonly enabled: boolean;
  readonly expectedHost?: string;
  readonly allowedOrigins?: ReadonlyArray<string>;
  readonly secret?: Buffer;
  readonly requestTtlMs?: number;
  readonly maxReplayCacheEntries?: number;
}

export interface HumanChannelRequestEnvelope {
  readonly host?: string;
  readonly origin?: string;
  readonly contentType?: string;
  readonly authHeader?: string;
  readonly nonce?: string;
  readonly timestampMs?: number;
  readonly humanId?: string;
  readonly operation: AuthorizedOperation;
  readonly resourceId: string;
}

export type HumanChannelVerificationResult =
  | {
      readonly ok: true;
      readonly principal: VerifiedHumanPrincipal;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "human_channel_disabled"
        | "invalid_host"
        | "invalid_origin"
        | "invalid_content_type"
        | "missing_credentials"
        | "invalid_timestamp"
        | "expired_request"
        | "replayed_nonce"
        | "invalid_signature";
    };

/**
 * Module-private WeakSet that records server-minted VerifiedHumanPrincipal instances.
 * Any externally forged object claiming `{ kind: "verified_human", ... }` will fail
 * membership verification and be rejected fail-closed.
 */
const VERIFIED_HUMAN_PRINCIPALS = new WeakSet<VerifiedHumanPrincipal>();

const DEFAULT_REQUEST_TTL_MS = 60_000;
const DEFAULT_MAX_REPLAY_ENTRIES = 10_000;
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;

export function computeHumanChannelSignature(
  secret: Buffer,
  payload: {
    readonly timestampMs: number;
    readonly nonce: string;
    readonly operation: AuthorizedOperation;
    readonly resourceId: string;
  },
): string {
  const canonical = `${payload.timestampMs}.${payload.nonce}.${payload.operation}.${payload.resourceId}`;
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (!HEX_SHA256_PATTERN.test(a) || !HEX_SHA256_PATTERN.test(b)) {
    return false;
  }
  const bufA = Buffer.from(a.toLowerCase(), "hex");
  const bufB = Buffer.from(b.toLowerCase(), "hex");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function normalizeContentType(header: string | undefined): string {
  if (header === undefined) {
    return "";
  }
  const semiIndex = header.indexOf(";");
  const mediaType = semiIndex === -1 ? header : header.slice(0, semiIndex);
  return mediaType.trim().toLowerCase();
}

/**
 * Server-side policy & authorization boundary (POD-08 Option A + TU-1 fail-closed).
 *
 * - Never trusts client-declared actorType, role, permission, or `_meta.ui.visibility`.
 * - Enforces all privileged operations (`approval_required`) fail-closed in M3 while
 *   Gate G0-A / G0-B (`POD-09`) has no empirically verified human channel.
 * - Audits denials and privileged approvals in TimelineService without leaking secrets.
 */
export class AuthorizationService {
  private readonly timelineService: TimelineService | null;
  private readonly humanChannelEnabled: boolean;
  private readonly expectedHost: string | null;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly channelSecret: Buffer;
  private readonly requestTtlMs: number;
  private readonly maxReplayCacheEntries: number;
  private readonly nowFn: () => Date;
  private readonly seenNonces = new Map<string, number>();

  public constructor(options?: {
    readonly timelineService?: TimelineService;
    readonly humanChannel?: HumanChannelConfig;
    readonly now?: () => Date;
  }) {
    this.timelineService = options?.timelineService ?? null;
    this.humanChannelEnabled = options?.humanChannel?.enabled === true;
    this.expectedHost = options?.humanChannel?.expectedHost ?? null;
    const rawOrigins = options?.humanChannel?.allowedOrigins ?? [];
    // Wildcard '*' is explicitly forbidden per V2_TARGET_ARCHITECTURE.md §5.2
    this.allowedOrigins = new Set(
      rawOrigins.filter((origin) => origin.trim().length > 0 && origin !== "*"),
    );
    this.channelSecret = options?.humanChannel?.secret ?? randomBytes(32);
    this.requestTtlMs =
      options?.humanChannel?.requestTtlMs ?? DEFAULT_REQUEST_TTL_MS;
    this.maxReplayCacheEntries =
      options?.humanChannel?.maxReplayCacheEntries ??
      DEFAULT_MAX_REPLAY_ENTRIES;
    this.nowFn = options?.now ?? (() => new Date());
  }

  public isHumanChannelEnabled(): boolean {
    return this.humanChannelEnabled;
  }

  public getSupervisionLevel(operation: AuthorizedOperation): SupervisionLevel {
    return OPERATION_SUPERVISION_POLICY[operation];
  }

  /**
   * Constructs an untrusted agent principal (default for all stdio MCP & agent calls).
   */
  public createAgentPrincipal(
    agentId: string,
    channel: "mcp_stdio" | "direct_service" = "mcp_stdio",
    untrustedMetadata?: Readonly<Record<string, unknown>>,
  ): UntrustedAgentPrincipal {
    return {
      kind: "agent",
      agentId,
      channel,
      ...(untrustedMetadata !== undefined ? { untrustedMetadata } : {}),
    };
  }

  /**
   * Verifies an incoming privileged human-channel request against all mandatory
   * security properties (channel enabled, Host, Origin, Content-Type, TTL,
   * anti-replay nonce, constant-time HMAC signature).
   *
   * Returns a server-minted `VerifiedHumanPrincipal` ONLY when every check passes.
   */
  public verifyHumanChannelRequest(
    envelope: HumanChannelRequestEnvelope,
  ): HumanChannelVerificationResult {
    if (!this.humanChannelEnabled) {
      return { ok: false, reason: "human_channel_disabled" };
    }

    if (
      this.expectedHost === null ||
      envelope.host === undefined ||
      envelope.host !== this.expectedHost
    ) {
      return { ok: false, reason: "invalid_host" };
    }

    if (
      envelope.origin === undefined ||
      envelope.origin === "*" ||
      !this.allowedOrigins.has(envelope.origin)
    ) {
      return { ok: false, reason: "invalid_origin" };
    }

    if (normalizeContentType(envelope.contentType) !== "application/json") {
      return { ok: false, reason: "invalid_content_type" };
    }

    const authHeader = envelope.authHeader?.trim() ?? "";
    const nonce = envelope.nonce?.trim() ?? "";
    if (authHeader.length === 0 || nonce.length === 0) {
      return { ok: false, reason: "missing_credentials" };
    }

    if (
      envelope.timestampMs === undefined ||
      !Number.isFinite(envelope.timestampMs)
    ) {
      return { ok: false, reason: "invalid_timestamp" };
    }

    const nowMs = this.nowFn().getTime();
    if (Math.abs(nowMs - envelope.timestampMs) > this.requestTtlMs) {
      return { ok: false, reason: "expired_request" };
    }

    this.evictExpiredNonces(nowMs);
    if (this.seenNonces.has(nonce)) {
      return { ok: false, reason: "replayed_nonce" };
    }

    const expectedSig = computeHumanChannelSignature(this.channelSecret, {
      timestampMs: envelope.timestampMs,
      nonce,
      operation: envelope.operation,
      resourceId: envelope.resourceId,
    });

    if (!constantTimeHexEqual(authHeader, expectedSig)) {
      return { ok: false, reason: "invalid_signature" };
    }

    // Record nonce only after signature verification passes so unauthenticated
    // callers cannot exhaust the replay cache.
    if (this.seenNonces.size >= this.maxReplayCacheEntries) {
      const oldestKey = this.seenNonces.keys().next().value;
      if (oldestKey !== undefined) {
        this.seenNonces.delete(oldestKey);
      }
    }
    this.seenNonces.set(nonce, nowMs + this.requestTtlMs);

    const principal: VerifiedHumanPrincipal = Object.freeze({
      kind: "verified_human",
      humanId: envelope.humanId?.trim() || "verified-human",
      channel: "verified_human_channel",
      proofId: `hproof_${randomUUID()}`,
      verifiedAt: new Date(nowMs).toISOString(),
      boundOperation: envelope.operation,
      boundResourceId: envelope.resourceId,
      expiresAtMs: nowMs + this.requestTtlMs,
    });
    VERIFIED_HUMAN_PRINCIPALS.add(principal);

    return { ok: true, principal };
  }

  public authorize(request: AuthorizationRequest): AuthorizationDecision {
    const supervisionLevel = this.getSupervisionLevel(request.operation);

    if (supervisionLevel === "autonomous") {
      return {
        allowed: true,
        operation: request.operation,
        supervisionLevel,
        reason: "allowed_autonomous",
      };
    }

    if (supervisionLevel === "supervised") {
      return {
        allowed: true,
        operation: request.operation,
        supervisionLevel,
        reason: "allowed_supervised",
      };
    }

    // Privileged operation (`approval_required`): strict fail-closed verification
    if (!this.humanChannelEnabled) {
      this.recordAuditEvent(
        request,
        supervisionLevel,
        false,
        "human_channel_unavailable",
      );
      return {
        allowed: false,
        operation: request.operation,
        supervisionLevel,
        reason: "human_channel_unavailable",
      };
    }

    if (request.caller.kind === "agent") {
      this.recordAuditEvent(
        request,
        supervisionLevel,
        false,
        "approval_required_agent_denied",
      );
      return {
        allowed: false,
        operation: request.operation,
        supervisionLevel,
        reason: "approval_required_agent_denied",
      };
    }

    if (
      request.caller.kind === "verified_human" &&
      VERIFIED_HUMAN_PRINCIPALS.has(request.caller) &&
      request.caller.boundOperation === request.operation &&
      request.caller.boundResourceId === request.resourceId &&
      request.caller.expiresAtMs !== undefined &&
      this.nowFn().getTime() <= request.caller.expiresAtMs
    ) {
      this.recordAuditEvent(
        request,
        supervisionLevel,
        true,
        "allowed_verified_human",
      );
      return {
        allowed: true,
        operation: request.operation,
        supervisionLevel,
        reason: "allowed_verified_human",
      };
    }

    this.recordAuditEvent(
      request,
      supervisionLevel,
      false,
      "unverified_human_principal",
    );
    return {
      allowed: false,
      operation: request.operation,
      supervisionLevel,
      reason: "unverified_human_principal",
    };
  }

  public assertAuthorized(
    request: AuthorizationRequest,
  ): AuthorizationDecision {
    const decision = this.authorize(request);
    if (!decision.allowed) {
      throw new ForbiddenApprovalError(
        `Operation "${request.operation}" on ${request.resourceType} "${request.resourceId}" is denied (${decision.reason}).`,
        {
          operation: request.operation,
          supervisionLevel: decision.supervisionLevel,
          resourceType: request.resourceType,
          resourceId: request.resourceId,
          reason: decision.reason,
        },
      );
    }
    return decision;
  }

  private evictExpiredNonces(nowMs: number): void {
    for (const [nonce, expiresAt] of this.seenNonces) {
      if (expiresAt <= nowMs) {
        this.seenNonces.delete(nonce);
      }
    }
  }

  /**
   * Writes a credential-free audit record for privileged denials and approvals.
   * Never records tokens, headers, nonces, or raw untrusted metadata.
   */
  private recordAuditEvent(
    request: AuthorizationRequest,
    supervisionLevel: SupervisionLevel,
    allowed: boolean,
    reason: string,
  ): void {
    if (this.timelineService === null || request.projectId === undefined) {
      return;
    }

    const actorId =
      request.caller.kind === "verified_human"
        ? request.caller.humanId
        : request.caller.agentId;

    const validEntityTypes = new Set<
      "task" | "idea" | "memory" | "project" | "session" | "run"
    >(["task", "idea", "memory", "project", "session", "run"]);
    const timelineEntityType = validEntityTypes.has(
      request.resourceType as
        "task" | "idea" | "memory" | "project" | "session" | "run",
    )
      ? (request.resourceType as
          "task" | "idea" | "memory" | "project" | "session" | "run")
      : null;

    void this.timelineService
      .record({
        projectId: request.projectId,
        category: "decision",
        eventType: allowed ? "authorization_approved" : "authorization_denied",
        significance: "milestone",
        actorType:
          allowed && request.caller.kind === "verified_human"
            ? "human"
            : "system",
        actorId,
        summary: allowed
          ? `Authorized privileged operation ${request.operation} on ${request.resourceType} ${request.resourceId}`
          : `Denied privileged operation ${request.operation} on ${request.resourceType} ${request.resourceId} (${reason})`,
        entityType: timelineEntityType,
        entityId: request.resourceId,
        payload: {
          operation: request.operation,
          supervisionLevel,
          resourceType: request.resourceType,
          decision: allowed ? "allow" : "deny",
          reason,
          callerKind: request.caller.kind,
        },
      })
      .catch((err: unknown) => {
        // Audit logging failure must never turn a denial into an allow, but must remain visible.
        const detail = err instanceof Error ? err.message : String(err);
        console.error(
          `[AuthorizationService] Failed to record audit event for ${request.operation} on ${request.resourceType}:${request.resourceId}: ${detail}`,
        );
      });
  }
}
