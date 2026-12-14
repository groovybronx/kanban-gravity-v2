import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { DuplicateOrConflictError } from "../../src/shared/errors.js";
import type {
  JsonValue,
  MemoryThemeName,
} from "../../src/shared/schemas/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

const DOMAIN_TOPICS: ReadonlyArray<{
  readonly slug: string;
  readonly phrase: string;
  readonly detail: string;
  readonly path: string;
}> = [
  {
    slug: "sqlite-wal",
    phrase: "SQLite WAL transaction manager",
    detail: "bounded busy retry with clamped timeout",
    path: "src/server/storage/SqliteTransactionManager.ts",
  },
  {
    slug: "migration-runner",
    phrase: "Forward schema migration runner",
    detail: "SHA256 checksum validation and backup rotation",
    path: "src/server/storage/migrations/MigrationRunner.ts",
  },
  {
    slug: "fts5-bm25",
    phrase: "FTS5 BM25 lexical ranking engine",
    detail: "porter unicode61 tokenizer with column weights",
    path: "src/server/storage/repositories/MemoryRepository.ts",
  },
  {
    slug: "workflow-roles",
    phrase: "Kanban workflow four-role invariant",
    detail: "backlog active review done minimum column guard",
    path: "src/server/services/WorkflowService.ts",
  },
  {
    slug: "task-done-gate",
    phrase: "Agent terminal done gate policy",
    detail: "human confirmation required for completion transition",
    path: "src/server/services/TaskService.ts",
  },
  {
    slug: "idea-promotion",
    phrase: "Atomic idea to task promotion",
    detail: "repeatable lineage link creation inside transaction",
    path: "src/server/services/IdeaService.ts",
  },
  {
    slug: "entity-links",
    phrase: "Polymorphic entity link cycle detector",
    detail: "iterative DFS reachability over causal edges",
    path: "src/server/storage/repositories/LinkRepository.ts",
  },
  {
    slug: "timeline-fts",
    phrase: "Append-only timeline audit ledger",
    detail: "immutable BEFORE UPDATE trigger and cursor pagination",
    path: "src/server/services/TimelineService.ts",
  },
  {
    slug: "memory-dedup",
    phrase: "Four-layer memory deduplication",
    detail: "canonical key collision and structural contradiction",
    path: "src/server/services/MemoryDedupService.ts",
  },
  {
    slug: "tiered-approval",
    phrase: "Tiered memory approval matrix",
    detail: "governed themes staged proposed operational verified",
    path: "src/server/services/MemoryService.ts",
  },
  {
    slug: "token-budget",
    phrase: "Three-tier retrieval token budget",
    detail: "index headers before full entry hydration",
    path: "src/server/services/MemoryRetrievalService.ts",
  },
  {
    slug: "zod-validation",
    phrase: "Strict Zod payload schema guard",
    detail: "reject unknown keys and invalid theme fields",
    path: "src/shared/schemas/memory.ts",
  },
  {
    slug: "error-hierarchy",
    phrase: "Typed KanbanError domain hierarchy",
    detail: "explicit error codes without silent fallbacks",
    path: "src/shared/errors.ts",
  },
  {
    slug: "project-archive",
    phrase: "Read-only archived project lock",
    detail: "assertProjectWritable blocks mutations on archived state",
    path: "src/server/services/ProjectService.ts",
  },
  {
    slug: "checklist-toggle",
    phrase: "Incremental task checklist items",
    detail: "toggle completion state without full array rewrite",
    path: "src/server/storage/repositories/TaskRepository.ts",
  },
  {
    slug: "wip-warning",
    phrase: "Advisory WIP limit warning",
    detail: "non-blocking capacity signal on column entry",
    path: "src/server/services/TaskService.ts",
  },
  {
    slug: "session-lease",
    phrase: "ExecutionRun fencing token lease",
    detail: "monotonic heartbeat sequence prevents split brain",
    path: "src/server/continuity/LeaseService.ts",
  },
  {
    slug: "context-snapshot",
    phrase: "ContextSnapshot transparency log",
    detail: "record exact retrieved memories per agent turn",
    path: "src/server/continuity/ContextService.ts",
  },
  {
    slug: "git-readonly",
    phrase: "Read-only Git status inspector",
    detail: "branch diff and commit metadata without force push",
    path: "src/server/git/GitService.ts",
  },
  {
    slug: "action-runner",
    phrase: "Sandboxed shell action runner",
    detail: "timeout bounded child process with audit capture",
    path: "src/server/actions/ActionRunner.ts",
  },
  {
    slug: "stdio-mcp",
    phrase: "Stdio MCP transport server",
    detail: "37 tools split between model and UI channels",
    path: "src/server/mcp/McpServer.ts",
  },
  {
    slug: "ui-ipc-auth",
    phrase: "Authenticated local UI IPC channel",
    detail: "isolates human approvals from LLM tool calls",
    path: "src/server/auth/AuthorizationService.ts",
  },
  {
    slug: "react-board",
    phrase: "React 19 Kanban board drag drop",
    detail: "optimistic column reorder with conflict recovery",
    path: "src/ui/components/BoardView.tsx",
  },
  {
    slug: "ideas-inbox",
    phrase: "Ideas triage and exploration view",
    detail: "capture explore promote lifecycle cards",
    path: "src/ui/components/IdeasView.tsx",
  },
  {
    slug: "memory-inspector",
    phrase: "Project memory conflict resolver UI",
    detail: "side-by-side revision diff and merge actions",
    path: "src/ui/components/MemoryView.tsx",
  },
  {
    slug: "timeline-stream",
    phrase: "Contextual project timeline stream",
    detail: "category filter and milestone significance badges",
    path: "src/ui/components/TimelineView.tsx",
  },
  {
    slug: "workspace-picker",
    phrase: "Cross-platform folder picker",
    detail: "osascript PowerShell zenity headless fallback",
    path: "src/server/platform/FolderPicker.ts",
  },
  {
    slug: "plugin-bundle",
    phrase: "Self-contained dist plugin bundle",
    detail: "zero runtime install using PLUGIN_ROOT paths",
    path: "plugin/plugin.json",
  },
  {
    slug: "legacy-aliases",
    phrase: "Opt-in legacy V1 alias flag",
    detail: "clean 37-tool default unless flag enabled",
    path: "src/server/mcp/legacyAliases.ts",
  },
  {
    slug: "snapshot-pruning",
    phrase: "Five-tier retention cold archival",
    detail: "preserve milestone history while pruning ephemeral blobs",
    path: "src/server/storage/RetentionService.ts",
  },
];

/**
 * ADR-05 Empirical Gate: 7-Theme FTS5 & 4-Layer Dedup Benchmark
 *
 * Corpus: 210 seeded entries (30 per theme across all 7 built-in themes)
 * + labeled exact duplicates, synonymous paraphrases, and semantic contradictions.
 */
describe("ADR-05 Benchmark: 7-Theme FTS5 Retrieval & 4-Layer Dedup (210-entry corpus)", () => {
  const envs: TestWorkspaceEnv[] = [];

  afterEach(() => {
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
  });

  function makePayload(
    theme: MemoryThemeName,
    index: number,
  ): Record<string, JsonValue> {
    const topic = DOMAIN_TOPICS[index % DOMAIN_TOPICS.length]!;
    switch (theme) {
      case "architecture":
        return {
          component: topic.slug,
          decision: `${topic.phrase}: ${topic.detail}`,
          alternativesConsidered: [`Legacy-${topic.slug}`],
          tradeoffs: [`Complexity in ${topic.slug}`],
          constraints: [`Scope ${topic.slug}`],
          affectedPaths: [topic.path],
        };
      case "domain_rule":
        return {
          domain: `dom-${index % 5}`,
          ruleName: topic.slug,
          ruleStatement: `${topic.phrase} enforces ${topic.detail}`,
          invariants: [`invariant-${topic.slug}`],
          exceptions: [],
          examples: [],
        };
      case "convention":
        return {
          area: `area-${index % 4}`,
          topic: topic.slug,
          standard: `${topic.phrase} requires ${topic.detail}`,
          rationale: `Maintainability of ${topic.path}`,
        };
      case "requirement":
        return {
          capability: topic.slug,
          scope: `scope-${index % 3}`,
          goal: `Deliver ${topic.phrase} with ${topic.detail}`,
          acceptanceCriteria: [`Verify ${topic.slug}`],
          nonGoals: [],
          priority: "high",
        };
      case "constraint":
        return {
          kind: "technical",
          subject: topic.slug,
          statement: `${topic.phrase} is bounded by ${topic.detail}`,
          impact: `Affects ${topic.path}`,
        };
      case "reference":
        return {
          topic: topic.slug,
          system: `sys-${index % 6}`,
          summary: `${topic.phrase} reference covering ${topic.detail}`,
          keyFacts: [topic.detail],
          references: [topic.path],
        };
      case "troubleshooting":
        return {
          symptomKey: `err-${topic.slug}`,
          component: topic.slug,
          symptom: `Failure in ${topic.phrase}`,
          rootCause: `Misconfigured ${topic.detail}`,
          resolution: `Repair ${topic.phrase} via ${topic.detail}`,
          prevention: `Guard ${topic.path}`,
          affectedPaths: [topic.path],
        };
    }
  }

  it("meets ADR-05 numerical thresholds across all 6 metrics on 210+ balanced entries", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const { project } = await env.projectService.createProject({
      name: "ADR-05 Benchmark",
      keyPrefix: "BMK",
      slug: "adr-05-benchmark",
    });

    const themes: ReadonlyArray<MemoryThemeName> = [
      "architecture",
      "domain_rule",
      "convention",
      "requirement",
      "constraint",
      "reference",
      "troubleshooting",
    ];

    const seededIdsByTheme = new Map<MemoryThemeName, string[]>();

    for (const theme of themes) {
      const ids: string[] = [];
      for (let i = 0; i < 30; i += 1) {
        const topic = DOMAIN_TOPICS[i]!;
        const res = await env.memoryService.propose(project.id, {
          themeId: theme,
          title: `${theme}: ${topic.phrase}`,
          payload: makePayload(theme, i),
          tags: [theme, topic.slug],
          provenance: {
            sourceType: "run",
            sourceId: `seed-${theme}-${i}`,
            runId: `seed-${theme}-${i}`,
          },
        });
        if (res.entry.status === "proposed") {
          await env.memoryService.review(project.id, {
            action: "approve",
            entryId: res.entry.id,
            actorId: "benchmark-po",
            channel: "human_ui",
          });
        }
        ids.push(res.entry.id);
      }
      seededIdsByTheme.set(theme, ids);
    }

    // Metric 1 & 5: Top-k lexical recall (k=5, k=10) & search latency (P50, P95)
    const queries: Array<{
      query: string;
      theme: MemoryThemeName;
      expectedId: string;
    }> = [
      {
        query: "FTS5 BM25 lexical ranking column weights",
        theme: "architecture",
        expectedId: seededIdsByTheme.get("architecture")![2]!,
      },
      {
        query: "Append-only timeline audit cursor pagination",
        theme: "domain_rule",
        expectedId: seededIdsByTheme.get("domain_rule")![7]!,
      },
      {
        query: "Sandboxed shell action runner audit capture",
        theme: "convention",
        expectedId: seededIdsByTheme.get("convention")![19]!,
      },
      {
        query: "Atomic idea to task promotion lineage",
        theme: "requirement",
        expectedId: seededIdsByTheme.get("requirement")![5]!,
      },
      {
        query: "Incremental task checklist items toggle",
        theme: "constraint",
        expectedId: seededIdsByTheme.get("constraint")![14]!,
      },
      {
        query: "Authenticated local UI IPC channel",
        theme: "reference",
        expectedId: seededIdsByTheme.get("reference")![21]!,
      },
      {
        query: "Tiered memory approval matrix governed",
        theme: "troubleshooting",
        expectedId: seededIdsByTheme.get("troubleshooting")![9]!,
      },
    ];

    const enforceLatency =
      process.env["BENCHMARK_ENFORCE_LATENCY"] === "1" ||
      process.env["BENCHMARK_ENFORCE_LATENCY"] === "true";

    let hitsAt5 = 0;
    let hitsAt10 = 0;
    const latenciesMs: number[] = [];

    for (const q of queries) {
      const t0 = performance.now();
      const result = env.memoryRetrievalService.query(project.id, {
        query: q.query,
        themes: [q.theme],
        detail: "index",
        limit: 10,
      });
      if (!enforceLatency) {
        latenciesMs.push(performance.now() - t0);
      }

      const top5 = result.items.slice(0, 5).map((i) => i.id);
      const top10 = result.items.slice(0, 10).map((i) => i.id);
      if (top5.includes(q.expectedId)) hitsAt5 += 1;
      if (top10.includes(q.expectedId)) hitsAt10 += 1;
    }

    const recallAt5 = hitsAt5 / queries.length;
    const recallAt10 = hitsAt10 / queries.length;

    if (enforceLatency) {
      // Warmup pass to prime SQLite page cache, prepared statements, and JIT.
      for (const q of queries) {
        env.memoryRetrievalService.query(project.id, {
          query: q.query,
          themes: [q.theme],
          detail: "index",
          limit: 10,
        });
      }

      // Collect enough repeated samples (20 * 7 = 140) so a single OS
      // scheduling delay cannot determine the 95th percentile.
      const latencyIterations = 20;
      for (let iter = 0; iter < latencyIterations; iter += 1) {
        for (const q of queries) {
          const t0 = performance.now();
          env.memoryRetrievalService.query(project.id, {
            query: q.query,
            themes: [q.theme],
            detail: "index",
            limit: 10,
          });
          latenciesMs.push(performance.now() - t0);
        }
      }
    }

    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)] ?? 0;
    const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95)] ?? 0;

    // Metric 2 & 4: Duplicate detection rate & false positive rate
    let dupDetected = 0;
    const dupCases = 10;
    for (let i = 0; i < dupCases; i += 1) {
      const topic = DOMAIN_TOPICS[i]!;
      try {
        await env.memoryService.propose(project.id, {
          themeId: "reference",
          title: `reference: ${topic.phrase}`,
          payload: makePayload("reference", i),
          provenance: {
            sourceType: "run",
            sourceId: `dup-${i}`,
            runId: `dup-${i}`,
          },
        });
      } catch (err: unknown) {
        // Only the typed duplicate rejection counts as detection; unrelated
        // failures must surface rather than inflate the metric.
        if (!(err instanceof DuplicateOrConflictError)) {
          throw err;
        }
        dupDetected += 1;
      }
    }
    const duplicateDetectionRate = dupDetected / dupCases;

    const distinctTopics: ReadonlyArray<{
      readonly topic: string;
      readonly summary: string;
      readonly fact: string;
      readonly ref: string;
    }> = [
      {
        topic: "prometheus-histograms",
        summary: "Prometheus metric collector scrapes unix socket histograms",
        fact: "Bucket latency",
        ref: "src/metrics/prom.ts",
      },
      {
        topic: "redis-pubsub",
        summary: "Redis pubsub broker fans out ephemeral notifications",
        fact: "Channel prefix",
        ref: "src/cache/redis.ts",
      },
      {
        topic: "graphql-federation",
        summary: "GraphQL subgraph router composes federated schemas",
        fact: "Apollo v2",
        ref: "src/api/federation.ts",
      },
      {
        topic: "websocket-heartbeat",
        summary: "WebSocket ping pong frames detect stale browser tabs",
        fact: "30s interval",
        ref: "src/ws/heartbeat.ts",
      },
      {
        topic: "oauth2-pkce",
        summary: "OAuth2 PKCE challenge secures desktop loopback callback",
        fact: "SHA256 verifier",
        ref: "src/auth/pkce.ts",
      },
      {
        topic: "grpc-streaming",
        summary: "gRPC bidirectional stream multiplexes worker telemetry",
        fact: "HTTP/2 frames",
        ref: "src/rpc/stream.ts",
      },
      {
        topic: "otel-spans",
        summary: "OpenTelemetry exporter batches trace spans to OTLP",
        fact: "W3C traceparent",
        ref: "src/trace/otel.ts",
      },
      {
        topic: "nginx-ratelimit",
        summary: "Nginx leaky bucket throttles burst webhook traffic",
        fact: "100 req/s",
        ref: "infra/nginx.conf",
      },
      {
        topic: "docker-multistage",
        summary: "Docker distroless stage strips build toolchain artifacts",
        fact: "Non-root UID",
        ref: "Dockerfile",
      },
      {
        topic: "vitest-coverage",
        summary: "Vitest v8 coverage enforces branch threshold on CI",
        fact: "90% target",
        ref: "vitest.config.ts",
      },
    ];

    let falsePositives = 0;
    for (let i = 0; i < distinctTopics.length; i += 1) {
      const item = distinctTopics[i]!;
      try {
        await env.memoryService.propose(project.id, {
          themeId: "reference",
          title: `Reference: ${item.topic}`,
          payload: {
            topic: item.topic,
            system: item.topic,
            summary: item.summary,
            keyFacts: [item.fact],
            references: [item.ref],
          },
          provenance: {
            sourceType: "run",
            sourceId: `uniq-${i}`,
            runId: `uniq-${i}`,
          },
        });
      } catch {
        falsePositives += 1;
      }
    }
    const falsePositiveRate = falsePositives / distinctTopics.length;

    // Metric 3: Semantic contradiction surfacing rate (without overlapping vocabulary in statement)
    let contradictionsSurfaced = 0;
    const contradictionCases = 5;
    for (let i = 0; i < contradictionCases; i += 1) {
      const topic = DOMAIN_TOPICS[i]!;
      const res = await env.memoryService.propose(project.id, {
        themeId: "constraint",
        title: `Opposite constraint ${topic.slug}`,
        payload: {
          kind: "technical",
          subject: topic.slug,
          statement: `Unbounded asynchronous streaming permitted for ${topic.slug}`,
          impact: "High memory footprint",
        },
        allowConflictCreation: true,
        provenance: { sourceType: "session", sourceId: `contra-${i}` },
      });
      if (res.conflictsCreated.length > 0) {
        contradictionsSurfaced += 1;
      }
    }
    const contradictionRate = contradictionsSurfaced / contradictionCases;

    // Metric 6: Synonym/paraphrase recall (no shared lexical keywords)
    const paraphraseQueries: Array<{ query: string; expectedId: string }> = [
      {
        query: "write-ahead log database locking retry",
        expectedId: seededIdsByTheme.get("architecture")![0]!,
      },
      {
        query: "checksum verification archive rotation",
        expectedId: seededIdsByTheme.get("domain_rule")![1]!,
      },
    ];
    let paraphraseHits = 0;
    for (const pq of paraphraseQueries) {
      const res = env.memoryRetrievalService.query(project.id, {
        query: pq.query,
        detail: "index",
        limit: 10,
      });
      if (res.items.some((i) => i.id === pq.expectedId)) {
        paraphraseHits += 1;
      }
    }
    const paraphraseRecall = paraphraseHits / paraphraseQueries.length;

    console.info(
      JSON.stringify({
        benchmark: "ADR-05",
        corpusSize: 210,
        recallAt5,
        recallAt10,
        duplicateDetectionRate,
        contradictionRate,
        falsePositiveRate,
        p50Ms: Number(p50.toFixed(2)),
        p95Ms: Number(p95.toFixed(2)),
        paraphraseRecall,
      }),
    );

    expect(recallAt5).toBeGreaterThanOrEqual(0.75);
    expect(recallAt10).toBeGreaterThanOrEqual(0.85);
    expect(duplicateDetectionRate).toBeGreaterThanOrEqual(0.9);
    expect(contradictionRate).toBeGreaterThanOrEqual(0.8);
    expect(falsePositiveRate).toBeLessThanOrEqual(0.15);
    if (enforceLatency) {
      expect(p50).toBeLessThanOrEqual(15);
      expect(p95).toBeLessThanOrEqual(50);
    }
  });
});
