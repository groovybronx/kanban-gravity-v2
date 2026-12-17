# Kanban Gravity V2 — Target Technical Architecture

> **Specification Maturity (`2026-12-15`):** Specification Complete: Yes | Product Owner Approved: Yes (`POD-01`–`POD-09`, `POD-11`–`POD-13` Approved; `POD-10` Superseded `2026-12-14` by Greenfield V2 DB in [V2_PRODUCT_OWNER_DECISIONS.md](../governance/V2_PRODUCT_OWNER_DECISIONS.md)) | Technically Validated: `TU-1` ✅, `TU-2` M1 gate ✅ (`D5` genuine OS PID reuse remains open), `TU-3` ✅ (`darwin` verified; `linux`/`win32` mocked), `TU-4` open (post-M3 maintenance) | **Implementation Status: V2.0 Implemented (`M1`–`M3`, `M5`, `M6`; `M4` Descoped)**  
> **Companion Specs:** [PRD.md](../../PRD.md), [V2_MEMORY_SPEC.md](./V2_MEMORY_SPEC.md), [V2_DOMAIN_MODEL.md](./V2_DOMAIN_MODEL.md), [V2_ARCHITECTURE_DECISIONS.md](../governance/V2_ARCHITECTURE_DECISIONS.md)

---

## 1. Architectural Style & Runtime Stack

Kanban Gravity V2 is a **modular monolith** running locally over MCP (`stdio`) with an embedded React UI served as an `@modelcontextprotocol/ext-apps` resource. Distributed infrastructure, external databases, or microservices are explicitly excluded.

| Layer             | Technology & Constraint                                                    | Architectural Role                                                                   |
| :---------------- | :------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| **Language**      | TypeScript `^5.7+` (`strict`, `noUncheckedIndexedAccess`, zero `any`)      | Shared types/Zod contracts across server, UI, and tests                              |
| **Runtime**       | Node.js `>= 22.13.0` (enforced by `package.json` and launcher)             | Built-in `node:sqlite` (`DatabaseSync`) with zero native addon build step            |
| **Persistence**   | SQLite (`kanban-v2.db`, `WAL`, `foreign_keys = ON`, `busy_timeout = 5000`) | Incremental transactional DAOs (`BEGIN IMMEDIATE`) + FTS5 + versioned SQL migrations |
| **Validation**    | `zod` at MCP, schema-registry, and migration boundaries                    | Runtime input validation + dynamic Memory theme schema enforcement                   |
| **MCP Transport** | `@modelcontextprotocol/sdk` + `@modelcontextprotocol/ext-apps`             | 25 model tools + 12 UI-only privileged tools (`37` total) + `ui://` single-file app  |
| **UI**            | React 19 + Vite (`vite-plugin-singlefile`)                                 | 4 primary views (`Overview`, `Work`, `Project Memory`, `Chat`) + scoped query hooks  |

---

## 2. Application Architecture & Module Boundaries

```mermaid
flowchart TD
    Host["Antigravity Host / MCP Client"] --> McpLayer["MCP Tool & Resource Router"]
    Host --> UiFrame["React 19 Single-File UI (ext-apps)"]
    UiFrame --> McpLayer

    McpLayer --> Auth["AuthorizationService & Policy Guard"]
    Auth --> Services

    subgraph Services["Application Services (Modular Monolith)"]
        direction TB
        ProjSvc["ProjectService"]
        TaskSvc["TaskService"]
        IdeaSvc["IdeaService"]
        MemSvc["MemoryService & ThemeRegistry"]
        TimeSvc["TimelineService"]
        SessSvc["SessionService & Continuity"]
        CtxSvc["ContextAssembler"]
        ConvSvc["ConversationService"]
        GitSvc["GitService (read-only CLI)"]
    end

    Services --> TxMgr["SqliteTransactionManager (BEGIN IMMEDIATE / FKs)"]
    TxMgr --> Daos["Normalized DAOs + FTS5 Indexes"]
    Daos --> Db[("SQLite kanban_v2.db")]
    GitSvc --> Repo[("Local Git Workspace")]

    classDef ext fill:#1e293b,stroke:#94a3b8,color:#f8fafc
    classDef guard fill:#4c1d95,stroke:#c4b5fd,color:#f8fafc
    classDef svc fill:#0f172a,stroke:#38bdf8,color:#f8fafc
    classDef store fill:#064e3b,stroke:#34d399,color:#f8fafc
    class Host,UiFrame,Repo ext
    class McpLayer,Auth guard
    class ProjSvc,TaskSvc,IdeaSvc,MemSvc,TimeSvc,SessSvc,CtxSvc,ConvSvc,GitSvc svc
    class TxMgr,Daos,Db store
```

### 2.1 Storage & Migration Responsibilities (`src/server/storage/`)

- **Targeted Incremental DAOs:** Every service mutates only affected rows inside `txManager.runInTransaction(fn)` (`BEGIN IMMEDIATE`, `COMMIT`, `ROLLBACK` on error). V1's `readStoreFromDb()` + `deleteBoardFromDb()` full-board rewrite is completely eliminated.
- **Database-Enforced Invariants:**
  - `PRAGMA foreign_keys = ON` on every connection.
  - Partial unique index `idx_execution_runs_one_active_per_task` on `execution_runs(project_id, task_id) WHERE task_id IS NOT NULL AND status IN ('queued', 'running', 'blocked')`.
  - Check constraints & workflow invariants: `execution_runs.task_id` is `NOT NULL` with a foreign key to `tasks` (greenfield V2 DB, `2026-12-14`; `POD-10` superseded, so there is no `legacy_task_id` column, XOR constraint, or orphaned-run path in `session_start` / `ui_run_approve`); `memory_entries` (`status`, `reliability`, and `(reliability = 'approved') <=> (approved_by IS NOT NULL AND approved_at IS NOT NULL)`); and `workflow_columns` (`role IN ('backlog','active','review','done')`, enforced by `ProjectService` minimum workflow invariant: `>= 1 backlog`, `>= 1 active`, `>= 1 done`, `review` optional, per approved `POD-03`).
  - Polymorphic `entity_links` integrity: `CHECK (source_type != target_type OR source_id != target_id)`, `UNIQUE(project_id, source_type, source_id, target_type, target_id, relation)`, `LinkRepository` validation + DAG cycle prevention inside `BEGIN IMMEDIATE`, and SQLite `BEFORE INSERT`/`UPDATE` + `AFTER DELETE` triggers guarding multi-table targets (`tasks`, `ideas`, `memory_entries`).
- **Active Incremental FTS5:** `fts_memory` and `fts_timeline` are maintained as incremental FTS5 virtual tables via SQLite triggers inside the same transaction as entity writes (`bm25` ranking + SQL filters `archived_at IS NULL`, `project_id = ?`). _(Implementation note: in V2.0, `task_search` and `idea_search` use indexed SQL faceted filtering rather than a separate `fts_work` virtual table; a dedicated `fts_work` index remains an additive post-V2.0 option if corpus scale warrants it.)_
- **Versioned Forward SQL Migrations:** Tracked in `schema_migrations (version, name, applied_at, checksum)`. Startup verifies `PRAGMA quick_check`.
- **Backup & Restore:** Built-in `backupDatabase()` copies the source SQLite files intact (or uses SQLite's online backup API) into rotated `.bak` files before any schema upgrade, running `PRAGMA wal_checkpoint(TRUNCATE)` only against a staged copy—never mutating pre-backup or V1 source DBs in-place.
- **Five-Tier Retention Separation (pending `POD-12` & `TU-4`):** Permanent `TimelineEvent` (`milestone`/`normal`) and `MemoryRevision` history are **never** deleted; operational `ExecutionRun`/`SessionCheckpoint` records persist for continuity; bulky temporary snapshots (`ContextSnapshot`, `ContextRetrievalEvent`, `idempotency_keys`) follow **`TU-4`** (`ContextSnapshot Retention Policy`) + PO-configured `POD-12` rules (default non-destructive / pruning disabled until validated), and capped/offloaded shell `audit` stdout blobs follow `actionRunner` limits rather than arbitrary deletion caps.

#### SQLite Multi-Process Concurrency & Crash Recovery Evidence (`TU-2`)

Empirically exercised and re-verified on `HEAD` (`81b2499`, `2026-12-14`, Node `v26.14.0`, SQLite `3.54.1`, macOS `darwin 27.2.0 arm64` local APFS) per [TU-2_EXPERIMENT_PROTOCOL.md](../../experiments/TU-2_EXPERIMENT_PROTOCOL.md):

| Runtime Assumption                                                   | Current Evidence Status (`81b2499`, `2026-12-14`)                                              | Evidence / Remaining Scope Limits                                                                                                                                                                                                                                                                                                                         |
| :------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One MCP server per workspace window vs. one shared server globally   | **Confirmed multi-process on Antigravity IDE (`2.10.0`)**                                      | [PHASE_A_RUNTIME_REPORT.md](../../experiments/tu-2/PHASE_A_RUNTIME_REPORT.md): distinct `stdio` MCP child processes per IDE window; inter-window tool-call routing (`R1`) and brutal host crash (`R4`) remain unverified.                                                                                                                                     |
| Host identity (`roots`, `_meta`, `windowId`, `conversationId`) & EOF | **Confirmed absent on IDE `initialize`; no immediate `stdin` EOF / `SIGTERM` on window close** | [PHASE_A_RUNTIME_REPORT.md](../../experiments/tu-2/PHASE_A_RUNTIME_REPORT.md): lease/recovery must never rely on `roots`, `windowId`, or immediate `stdin` EOF.                                                                                                                                                                                               |
| Multiple server processes writing the same `kanban_v2.db`            | **Verified (`B1`–`B4`, 24 runs / 60,000 ops / 180,000 parts)**                                 | [tu2-bc-report-2026-12-14T20-05-11-618Z-e8175f67.json](../../experiments/tu-2/reports/tu2-bc-report-2026-12-14T20-05-11-618Z-e8175f67.json): `WAL`, `busy_timeout = 5000`, `synchronous=NORMAL`, `foreign_keys=ON`; zero corruption.                                                                                                                          |
| `SQLITE_BUSY` overflow & bounded retry (`BEGIN IMMEDIATE`)           | **Verified (`B5-busy-timeout-overflow`)**                                                      | Same report: `5800 ms` hold overflows `5000 ms` `busy_timeout`, surfaces `SQLITE_BUSY` (`primaryCode = 5`, `lockedErrors = 0`); `no-retry` rolls back cleanly, `bounded-retry` commits atomically on retry.                                                                                                                                               |
| Recovery after process interruption (`SIGKILL`)                      | **Verified (`C1`–`C3`; `C4` probe → kill → retry) on local APFS**                              | Same report: `C1` rollback before commit, `C2` persistence after commit, `C3` uncertain-ack ledger reconciliation, `C4` confirmed `busy_timeout=0` probe → holder `SIGKILL` → waiter retry commit (does not claim to observe a waiter already blocked inside SQLite's busy handler at kill time). Not a power-loss or network-FS test.                    |
| Process-aware lease, liveness & fencing (`D1`–`D8`)                  | **Partially verified (`PARTIAL_UNTESTED_D5`) — `16/16` executed scenarios `PASS`**             | [PHASE_D_REAL_REPORT.md](../../experiments/tu-2/PHASE_D_REAL_REPORT.md) & [phase-d-real-report-6657d9a5](../../experiments/tu-2/reports/phase-d-real-report-6657d9a5-bac0-4fb0-9546-d28a7c420da4.json): **`D5` (real OS PID reuse with differing OS process-start identity) remains explicitly `NOT_TESTED` (not validated; deferred to M3 by PO `2026-12-14`).** |

---

## 3. Session Continuity Specification

Session Continuity enables an AI agent—or a **different successor agent**—to resume work reliably after interruptions, context compaction, or application restarts without requiring manual checkpoint management by the user.

```mermaid
flowchart TD
    Start["session_start (taskId?, agentIdentity)"] --> Recover["Check Interrupted Runs & Stale Leases"]
    Recover --> LoadChk["Load Latest SessionCheckpoint"]
    LoadChk --> Validate{"Validate Against Current State (Git HEAD, file mtimes, task column)"}

    Validate -- "Valid" --> Bundle["Assemble Resume Bundle + ContextSnapshot"]
    Validate -- "Stale (workspace/memory changed)" --> WarnBundle["Assemble Resume Bundle + Staleness Warnings"]

    Bundle --> Work["Agent Executes Work"]
    WarnBundle --> Work

    Work --> Checkpoint["Auto/Milestone session_checkpoint"]
    Checkpoint --> EndOrCrash{"Completion or Interruption?"}

    EndOrCrash -- "session_end (awaiting_review / paused / blocked / failed)" --> Finalize["Update ExecutionRun + TimelineEvent"]
    EndOrCrash -- "Crash / Restart / Lease Expired" --> Interrupted["Startup Recovery Marks Run: interrupted"]
    Interrupted --> Start

    classDef step fill:#0f172a,stroke:#38bdf8,color:#f8fafc
    classDef check fill:#312e81,stroke:#a78bfa,color:#f8fafc
    classDef warn fill:#78350f,stroke:#fbbf24,color:#f8fafc
    classDef ok fill:#064e3b,stroke:#34d399,color:#f8fafc
    class Start,Recover,LoadChk,Work,Checkpoint step
    class Validate,EndOrCrash check
    class WarnBundle,Interrupted warn
    class Bundle,Finalize ok
```

### 3.1 Session Checkpoint Payload (All Required Fields)

Every `SessionCheckpoint` preserves:

1. `projectId` — Project scope.
2. `taskId` — Related task (`null` only for project-wide non-task sessions).
3. `objective` — Concrete goal of the session/run.
4. `currentState` — Concise status of progress (`string`).
5. `completedWork[]` — List of finished steps/subtasks.
6. `recentActions[]` — Key commands/edits/checks run (`{ action, outcome, timestamp }`).
7. `decisions[]` — Choices made or referenced (`{ summary, memoryEntryId? }`).
8. `assumptions[]` — Working assumptions that must hold for continuation.
9. `blockers[]` — Active obstacles or open questions.
10. `memoryRefs[]` — Referenced memory entries (`[{ entryId, revisionNumber }]`).
11. `nextAction` — Exact, actionable next safe step for the resuming agent.
12. `createdAt` — ISO-8601 timestamp (plus `gitBranch`, `gitHeadSha`, and `staleIfPaths[]`).

### 3.2 Continuity Mechanics

- **Creation:** Triggered automatically at `session_end` (`paused`, `blocked`, `awaiting_review`, `failed`) and explicitly by agents at meaningful milestones via `session_checkpoint` (invisible to users unless inspected in Task → History & Agent).
- **Restoration & Validation:** `session_start` loads the latest checkpoint for `(projectId, taskId)` and validates:
  1. **Workspace Drift:** Compares `checkpoint.gitHeadSha` and `staleIfPaths[]` (`mtimeMs` / existence) via `GitService` / `fs`.
  2. **Task Drift:** Checks if `Task.columnId`, `Task.blocked`, or `Task.archivedAt` changed since the checkpoint.
  3. **Memory Drift:** Checks if any `memoryRefs[].revisionNumber` was superseded or corrected (`currentRevision > revisionNumber`).
- **Context Invalidation:** Any mismatch sets `checkpoint.freshness = "stale"` with explicit `stalenessReasons[]` (e.g., `"Git HEAD moved from abc1234 to def5678"`, `"Memory mem-12 updated to rev 3"`). The resuming agent is instructed to re-verify affected files/rules rather than blindly trusting the old checkpoint.
- **Interrupted Executions & App Restart Recovery:** Server generates a fresh `(bootId, pid)` lease on startup. A process marks a `running` run `interrupted` **only** when `run.bootId !== self.bootId`, its heartbeat lease has expired (`now - lastActivityAt > RUN_LEASE_MS`), **and** independent process liveness/identity verification confirms the owning process is no longer alive (mandatory, not optional; never interrupting a live sibling based on lease expiry alone, gated by `TU-2`)—fixing V1's crash-recovery bug on active tasks without falsely interrupting a still-live execution owned by a second running process—and emits `TimelineEvent(ExecutionRunInterrupted)`.
- **Failed Executions & Retries:** `failed` runs are terminal; retrying via `session_start` creates a new `ExecutionRun` linked via `parentRunId`, inheriting the latest checkpoint and failure summary.
- **Handover Between Agents:** Because `AgentSession` records `agentIdentity` while `SessionCheckpoint` and `ContextSnapshot` persist in SQLite independently of the caller process, a second agent calling `session_start({ taskId, agentIdentity: "reviewer-agent" })` receives the full validated checkpoint, memory refs, and unacknowledged instructions.

---

## 4. Agent Context Transparency (`ContextSnapshot`)

V2 treats context assembly as an auditable pipeline, never equating "sent to model" with "used by model", and never claiming access to private host LLM transcripts or internal chain-of-thought not exposed by MCP.

```mermaid
sequenceDiagram
    participant Agent as "AI Agent"
    participant MCP as "MCP Server"
    participant Ctx as "ContextAssembler"
    participant DB as "SQLite (kanban_v2.db)"

    Agent->>MCP: "session_start / project_get_context (taskId, tokenBudget)"
    MCP->>Ctx: "assembleContext(projectId, taskId, tokenBudget)"
    Ctx->>DB: "Query available counts + ranked Memory, Task, Checkpoint, Instructions"
    DB-->>Ctx: "Candidate records + revisionNumbers"
    Ctx->>Ctx: "Pack within tokenBudget + compute contentHashes"
    Ctx->>DB: "INSERT ContextSnapshot (available vs provided)"
    Ctx-->>MCP: "ContextBundle (snapshotId, items, truncated)"
    MCP-->>Agent: "Provided Context"

    Agent->>MCP: "memory_query / timeline_query (explicit retrieval)"
    MCP->>DB: "INSERT ContextRetrievalEvent (system_observed_retrieval)"
    MCP-->>Agent: "Retrieved records"

    Agent->>MCP: "session_checkpoint (referencedMemoryIds)"
    MCP->>DB: "INSERT ContextRetrievalEvent (agent_reported_reference)"
```

### Four Distinct Context States

1. **`Available`:** All active records existing in SQLite for the project (`availableCountsJson`: counts by memory theme, tasks, ideas, checkpoints).
2. **`Provided`:** The exact bounded subset serialized into the response of `project_get_context` or `session_start`, recorded in `ContextSnapshot.providedItemsJson` (`entityType`, `entityId`, `revisionNumber`, `contentHash`, `section`, `tokens`).
3. **`Retrieved`:** Records explicitly fetched by the agent via query tools (`memory_query`, `task_get`, `task_search`, `timeline_query`), logged in `ContextRetrievalEvent` (`attributionConfidence: "system_observed_retrieval"`).
4. **`Agent-Reported Referenced`:** IDs explicitly declared by the agent in `session_checkpoint.memoryRefs` or `memory_mutate` provenance (`attributionConfidence: "agent_reported_reference"`).

---

## 5. Human Supervision & Server-Side Authorization

### 5.1 Three Supervision Levels

1. **`Autonomous`:** Agent can execute permitted work without interrupting humans: read context, update task progress/checklists, capture/refine ideas, create/enrich `observed`/`verified` operational memory (`reference`, `troubleshooting`), save checkpoints, record timeline milestones.
2. **`Supervised`:** Agent acts and records outcomes visibly, surfacing non-blocking attention items for human awareness: proposing governed memory, flagging detected contradictions (`MemoryConflict`), advancing tasks into `review`, completing `ExecutionRun` into `awaiting_review`.
3. **`Approval Required`:** Server blocks execution unless human-authorized:
   - Moving a task into a `role: "done"` column.
   - Approving/rejecting/deprecating governed memory (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`) or overwriting an `approved` entry.
   - Approving an `ExecutionRun` (`awaiting_review → approved`).
   - Deleting entities permanently (`ui_task_delete`) or modifying `Project` / `WorkflowColumn` definitions.
   - Executing local shell commands configured on workflow columns (`ui_run_shell_action`).

### 5.2 Server-Side Authorization & Host Capability Reality

In V1 (`src/server/mcp.ts` + `src/server/mcp/*.ts`), the server runs over a single `StdioServerTransport` and declares `_meta.ui.visibility: ["app"]` on privileged tools without performing **any** server-side caller check (`tests/releaseIntegration.test.ts` checks only that the metadata field is set).

**Strict Security Honesty Rules:**

- `_meta.ui.visibility: ["app"]` is **advisory UI metadata**, **not** proof of server-side authorization.
- An MCP resource (`ui://kanban-gravity/app.html`) is readable by MCP clients via `resources/read`. Embedding a secret or session token inside the HTML bundle is **not** a trusted authentication mechanism.
- V2 must never rely on UI metadata, client-provided permissions, agent-supplied identity/authorization claims, or shared untrusted channels for privileged human approvals.

#### Security Evidence Breakdown (Target V2 vs. V1 vs. Host Reality)

| Category                                                    | Current Ground Truth                                                                                                                                                                                                               |
| :---------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Security requirements specified for V2**                  | Unconditional server-side workflow/reliability invariants + verified human-only boundary for `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_run_shell_action`, and project/column administration. |
| **Capabilities verified in V1**                             | `actionRunner.ts` env allowlist (`SAFE_ENV_KEYS`), process-group kill, timeout, and 64 KiB output cap; `StdioServerTransport` carries zero per-caller identity; `_meta.ui.visibility` is metadata-only in V1 tests.                |
| **Antigravity host capabilities verified by official docs** | **None confirmed** regarding server-side LLM blocking of `["app"]` tools, caller principal attribution, or trusted human confirmation/elicitation.                                                                                 |
| **Capabilities confirmed experimentally**                   | **None yet** (awaiting execution of `TU-1`).                                                                                                                                                                                       |
| **Assumptions still unverified**                            | Host enforcement of `visibility: ["app"]`, UI caller authentication, trustworthy `_meta`/`getHostContext()` session identity, shell trigger confinement, and WebView iframe CSP loopback feasibility (`Assumed but unverified`).   |
| **Capabilities unavailable or unsupported**                 | Reliable cryptographic caller distinction on a shared MCP `StdioServerTransport` stream (`Unsupported or unavailable`).                                                                                                            |

#### Host Capabilities & Security Classification (`TU-1`)

Every claim below uses four strict evidence labels: `Confirmed by official host documentation`, `Confirmed experimentally`, `Assumed but unverified`, or `Unsupported or unavailable` (plus explicit target specification status where implementation is pending).

| Security Question / Statement                                                                               | Classification                                                                    | Technical Reality & Evidence                                                                                                                                                                                                                             |
| :---------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. MCP `stdio` tools can reliably distinguish callers by transport identity**                             | `Unsupported or unavailable`                                                      | Verified in V1 code (`src/server/mcp.ts`) and MCP `stdio` spec: single `StdioServerTransport` stream exposes no caller principal separating LLM tool calls from UI `app.callServerTool`.                                                                 |
| **2. Server can distinguish human-originated vs. agent-originated operations**                              | `Assumed but unverified`                                                          | Without transport attribution or an authenticated out-of-band human channel, the server cannot prove a `stdio` request came from a human click rather than an agent.                                                                                     |
| **3. `_meta.ui.visibility: ["app"]` isolates app-only tools from agent access**                             | `Assumed but unverified`                                                          | Declared in V1 `src/server/mcp/*.ts` and tested only for metadata presence (`tests/releaseIntegration.test.ts`); **not** proof of server-side authorization and unverified against Antigravity's host router.                                            |
| **4. UI-originated MCP calls can be authenticated by the server**                                           | `Assumed but unverified`                                                          | `ui://kanban-gravity/app.html` is readable by MCP clients via `resources/read`, so HTML-embedded tokens are invalid as auth; authenticated UI calls require out-of-band secret delivery or host-enforced mediation.                                      |
| **5. Antigravity host provides a trustworthy session/conversation identity (`_meta` / `getHostContext()`)** | `Assumed but unverified`                                                          | Must inspect live runtime payloads in Antigravity to verify whether any unforgeable session or conversation identifier exists.                                                                                                                           |
| **6. Workflow shell execution (`actionRunner`) can be securely constrained by caller & sandbox**            | `Assumed but unverified`                                                          | Local `cwd`, `SAFE_ENV_KEYS`, timeouts, and 64 KiB caps exist in V1 `actionRunner.ts`, but confining triggers exclusively to authenticated humans without agent bypass depends on `TU-1` channel isolation (no OS sandbox around `spawn`).               |
| **7. A local trusted application IPC channel (`127.0.0.1` loopback) is feasible inside the UI**             | `Assumed but unverified`                                                          | Node HTTP loopback is standard, but Antigravity WebView iframe CSP allowance and out-of-band secret delivery (without using `resources/read`) are unverified until `TU-1`; CSP connectivity alone does **not** prove human authentication.               |
| **Baseline target invariant:** Service-layer workflow & memory state guards                                 | **Specified as a mandatory target invariant — implementation and tests pending.** | Target V2 services (`task_move`, `session_end`, `memory_propose`, `memory_mutate`) must unconditionally reject transitions to `done`, `approved`, or shell execution regardless of client metadata; implementation & Vitest verification remain pending. |

#### Mandatory Security Properties of the Privileged Human Channel

Any channel authorized to execute privileged `ui_*` operations (`ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_run_shell_action`, project/workflow mutations) **must** guarantee all eight properties before being declared validated:

1. **Human-originated operation authentication:** Server must authenticate that requests originate from an authorized human session rather than an LLM tool loop.
2. **Server-side authorization:** Service layer enforces role/risk rules (`AuthorizationService`) unconditionally before mutating SQLite.
3. **Protection against forged requests:** Cryptographic per-process credential or host-attested principal; never trust self-asserted `actorType` or `_meta` claims.
4. **Protection against replay:** Requests must carry monotonic sequence / single-use nonce + timestamp TTL or bounded idempotency window.
5. **CSRF & origin protection (for loopback HTTP/IPC):** Validate exact `Origin` / `Host` headers (`127.0.0.1:<port>`), forbid wildcard CORS (`Access-Control-Allow-Origin: *`), and reject non-JSON `Content-Type` or simple browser form requests.
6. **Secure secret delivery & storage:** Secrets must be ephemeral per server boot (`crypto.randomBytes(32)` in memory only) and injected strictly via host-private channel outside `resources/read` (never written into `ui://` HTML or disk world-readable files).
7. **Zero reliance on agent-supplied claims:** Agent-supplied tokens, session IDs, or permission flags are treated as untrusted data.
8. **No privileged approval on an untrusted shared channel:** If a shared `stdio` stream cannot isolate human callers from LLM callers, privileged approvals are **disabled on `stdio`**.

#### Localhost IPC Fallback Trust Model (CSP + Connectivity Are Insufficient Alone)

- **Key Principle:** Observing `fetch('http://127.0.0.1:<port>/...')` succeeding through WebView iframe CSP proves only network reachability—**not** that a human clicked a button or that the LLM cannot reach the same port or forge requests.
- **Complete Trust Requirements if Localhost IPC Fallback Is Needed (`POD-09`):**
  1. Server binds strictly to `127.0.0.1` ephemeral port with an in-memory per-boot secret.
  2. Secret delivery **must** occur via a host-authenticated mechanism that MCP models cannot read via `resources/read`, filesystem read, or tool logs—OR each sensitive mutation must trigger a native Antigravity host confirmation modal (`elicitation` / interactive approval) outside the iframe DOM.
  3. Strict `Host` check (`127.0.0.1:<port>`), `Origin` allowlist matching the WebView iframe origin, custom auth header (`X-Kanban-IPC-Auth`), and per-request signed nonce/timestamp anti-replay verification.
  4. **Explicit Security Limitation & Block Rule:** If `TU-1` fails to confirm **either** verified host `["app"]` tool isolation + confirmation **or** a secret-delivery/origin path inaccessible to LLM agents for localhost IPC, **the V2 security architecture cannot be declared validated, and sensitive privileged operations (`ui_run_shell_action`, `ui_task_delete`, `ui_task_complete`, `ui_memory_review`, `ui_run_approve`) must remain blocked / restricted from unattended plugin execution until host support exists.**

- **Exact `TU-1` Verification Prototype:** Before implementing privileged `ui_*` operations, run an isolated, non-production read-only host inspection probe inside Antigravity (using disposable diagnostic metadata without modifying any V1 or V2 project data) checking: (a) model `tools/list` visibility and whether a prompted LLM can invoke an `"app"`-only dummy tool directly, (b) server-side caller attribution / `elicitation` capability, (c) raw `tools/call` `_meta` and `getHostContext()` payloads (session/conversation ID), (d) whether `fetch('http://127.0.0.1:<port>/health')` is permitted by iframe CSP and how an out-of-band token can/cannot reach the UI safely, and (e) `notifications/resources/updated` delivery.

#### Target V2 Authorization Enforcement Design

1. **Unconditional Domain Policy Guards (`AuthorizationService`):** Specified as a mandatory target invariant (implementation & tests pending). Model-accessible endpoints (`task_move`, `session_end`, `memory_propose`, `memory_mutate`) are structurally incapable of approving governed memory, approving runs, moving tasks to `done`, executing shell commands, or hard-deleting tasks.
2. **Privileged Human Channel (`ui_*` operations) — Gated on `TU-1` & `POD-09`:**
   - _Primary path (only if `TU-1` confirms experimentally that Antigravity strictly blocks LLM calls to `visibility: ["app"]` and provides trusted human confirmation):_ Register `ui_*` tools with `visibility: ["app"]` + host confirmation.
   - _Fallback path (if `TU-1` shows `stdio` cannot isolate callers):_ Remove sensitive approvals from `stdio` MCP and gate implementation on `POD-09` + verified end-to-end localhost IPC trust / host confirmation; otherwise keep sensitive operations explicitly blocked and documented as unsupported in the current host.

---

## 6. Target V2 MCP Contract (37 Planned Tools — Implementation & Validation Pending)

**Target Specification Count (Not Yet Implemented or Validated):** **25 Model-Accessible Tools** (`visibility: ["model", "app"]`) + **12 Intended UI-Only Privileged Operations** (`visibility: ["app"]` or isolated human channel, **not yet a verified human-only security boundary until `TU-1` + `POD-09` complete**) = **37 Planned Tools Total** (down from 42 in V1).

### Summary Count Verification

- `Project` (Model): **3** (`project_open`, `project_list`, `project_get_context`)
- `Tasks` (Model): **6** (`task_create`, `task_get`, `task_update` [includes `archived: true/false`], `task_move`, `task_search`, `task_link_git`)
- `Ideas` (Model): **4** (`idea_capture`, `idea_update` [includes `archived: true/false`], `idea_search`, `idea_promote`)
- `Memory` (Model): **4** (`memory_list_themes`, `memory_query`, `memory_propose`, `memory_mutate`)
- `Timeline` (Model): **2** (`timeline_query`, `timeline_record`)
- `Session` (Model — continuity, conversations & instruction ack): **6** (`session_start`, `session_checkpoint`, `session_end`, `conversation_post`, `conversation_read`, `instruction_acknowledge`)
- **Subtotal Model Tools:** `3 + 6 + 4 + 4 + 2 + 6 = 25`
- `UI-Only Privileged` (Human UI / Privileged Channel): **12** (`ui_project_create`, `ui_project_update`, `ui_project_archive`, `ui_workflow_save_columns`, `ui_pick_workspace`, `ui_run_shell_action`, `ui_memory_review`, `ui_run_approve`, `ui_task_complete`, `ui_task_delete`, `ui_instruction_queue`, `ui_dispatch_transition`)
- **Grand Total:** `25 + 12 = 37`

### V1 → V2 Tool Reconciliation & Internal Non-MCP Operations

| Category                                               | Tools / Operations                                                                                                                                                                                                                                                                                                                                                                                                                                      | Disposition                                                                     |
| :----------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------ |
| **V1 Model Tools Removed / Merged (26 → 25)**          | `kanban_get_board`, `open_kanban` → merged into `project_open`; `card_search` + `knowledge_search` → split cleanly into `task_search`, `idea_search`, `memory_query`; `agent_report_blocker` → unified into `session_end(outcome: "blocked")` & `task_update(blocked: true)`; `card_archive` → unified into `task_update(archived: true)` & `idea_update(archived: true)`; `card_link` → handled via `task_update` / `idea_promote` / `memory_propose`. | Replaced by cleaner domain tools (optional `--legacy-aliases` pending `POD-11`) |
| **V1 App-Only Tools Removed / Consolidated (16 → 12)** | `kanban_record_action_run` (deprecated); `instruction_mark_sending` / `delivered` / `delivery_unknown` / `fail` (4 tools) → consolidated into single `ui_dispatch_transition`; added `ui_task_complete` (explicit `Done` gate).                                                                                                                                                                                                                         | Reduced from 16 to 12 privileged UI operations                                  |
| **Internal Operations NOT Exposed via MCP**            | `SqliteTransactionManager` (`BEGIN IMMEDIATE`), `StartupBootAndLeaseRecovery` (`running → interrupted`), `MemoryThemeRegistry` schema upcasters, `FTS5IndexSync`, `4-Layer Duplicate/Conflict Engine`, `ContextSnapshot` hash builder, `IdempotencyKeyStore`, `TimelineColdArchiver`.                                                                                                                                                                   | Strictly internal server mechanisms                                             |

### 6.1 Model-Accessible Tools (`visibility: ["model", "app"]`, 25 Tools)

#### Namespace: `project_*` (3)

| Tool                  | Purpose                                                                   | Input Schema                                     | Output Schema                                                                                                                            | Read/Write | Side Effects                   | Permissions  | Idempotency                   | Error Behavior                        |
| :-------------------- | :------------------------------------------------------------------------ | :----------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- | :--------- | :----------------------------- | :----------- | :---------------------------- | :------------------------------------ |
| `project_open`        | Open/focus Kanban UI (`aux_pane`, `global`) & return lightweight overview | `{ projectId? }`                                 | `{ project, columns[], counts, attention, projectRevision }`                                                                             | Read       | None (also serves UI resource) | `Autonomous` | Inherently idempotent         | `PROJECT_NOT_FOUND`                   |
| `project_list`        | List projects with summary counts                                         | `{ includeArchived? }`                           | `{ activeProjectId, projects[] }`                                                                                                        | Read       | None                           | `Autonomous` | Inherently idempotent         | `INTERNAL`                            |
| `project_get_context` | Assemble bounded, traceable project/task context                          | `{ projectId?, taskId?, tokenBudget?, themes? }` | `{ snapshotId, project, task?, linkedIdeas[], memory[], recentTimeline[], pendingInstructions[], activeRun?, tokenEstimate, truncated }` | Write      | Inserts `ContextSnapshot`      | `Autonomous` | Creates new snapshot per call | `PROJECT_NOT_FOUND`, `TASK_NOT_FOUND` |

#### Namespace: `task_*` (6)

| Tool            | Purpose                                                                       | Input Schema                                                                                                                                                                                                                                                               | Output Schema                                                                                | Read/Write | Side Effects                                                                                                               | Permissions                                             | Idempotency                                 | Error Behavior                                                                                                          |
| :-------------- | :---------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- | :--------- | :------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------- |
| `task_create`   | Create Task in non-`done` column                                              | `{ projectId?, columnId?, title, description?, acceptanceCriteria?, priority?, tags?, linkedFiles?, checklist?, assignee?, dueDate?, linkedMemoryIds?, idempotencyKey? }`                                                                                                  | `{ task, stageRole, projectRevision }`                                                       | Write      | Inserts `Task` + `ChecklistItem`s + `EntityLink`s + `fts_work` + `TimelineEvent`                                           | `Autonomous`                                            | Keyed via `idempotencyKey`                  | `INVALID_INPUT`, `COLUMN_NOT_FOUND`, `FORBIDDEN_DONE_STAGE`, `ORPHAN_ENTITY_LINK`                                                                                               |
| `task_get`      | Fetch full task, checklist, links, Git, active run & checkpoint               | `{ projectId?, taskId }`                                                                                                                                                                                                                                                   | `{ task, stageRole, checklist[], gitLinks[], entityLinks[], activeRun?, latestCheckpoint? }` | Read       | None                                                                                                                       | `Autonomous`                                            | Inherently idempotent                       | `PROJECT_NOT_FOUND`, `TASK_NOT_FOUND`                                                                                                                                           |
| `task_update`   | Safe partial update, incremental patches, archive/restore & entity link edits | `{ projectId?, taskId, title?, description?, acceptanceCriteria?, priority?, assignee?, dueDate?, addTags?, removeTags?, addLinkedFiles?, removeLinkedFiles?, addChecklistItems?, toggleChecklistItemIds?, addLinks?, removeLinks?, blocked?, blockerReason?, archived? }` | `{ task, stageRole, requeuedRunIds[] }`                                                      | Write      | Updates `Task` / `ChecklistItem` / `EntityLink` + `fts_work`; `blocked:false` re-queues blocked run; emits `TimelineEvent` | `Autonomous`                                            | Idempotent per field/op                     | `TASK_NOT_FOUND`, `INVALID_STATE` (archived without `archived: false`, or archiving while `running` run active), `ORPHAN_ENTITY_LINK`, `CYCLE_DETECTED`, `CONFLICT`, `VALIDATION_ERROR` |
| `task_move`     | Move/reorder task across workflow columns                                     | `{ projectId?, taskId, targetColumnId, targetOrder? }`                                                                                                                                                                                                                     | `{ task, fromColumnId, toColumnId, stageRole, wipWarning? }`                                 | Write      | Updates `columnId`/`sortOrder`, normalizes orders, emits `TimelineEvent`                                                   | `Autonomous` up to `review`; `done` rejected for agents | Safe repeat to same column (`moved: false`) | `TASK_NOT_FOUND`, `COLUMN_NOT_FOUND`, `FORBIDDEN_APPROVAL_REQUIRED` (if target `role=done`), `INVALID_STATE` (archived) |
| `task_search`   | FTS5 + faceted search across tasks                                            | `{ projectId?, query?, columnId?, stageRole?, blocked?, priority?, tags?, assignee?, includeArchived?, limit?, offset? }`                                                                                                                                                  | `{ total, tasks[] }`                                                                         | Read       | None (FTS5 `fts_work` + SQL filters)                                                                                       | `Autonomous`                                            | Inherently idempotent                       | `PROJECT_NOT_FOUND`, `INVALID_INPUT`                                                                                    |
| `task_link_git` | Link verified Git branch, commits & modified files                            | `{ projectId?, taskId, runId?, branch?, linkCurrentBranch?, expectedBranch?, commitShas?, removeCommitShas?, linkModifiedFiles?, files? }`                                                                                                                                 | `{ task, linkedBranch, addedCommits[], removedCommits[], addedFiles[], warnings[] }`         | Write      | Runs read-only `git`, inserts `GitLink`s, updates `linkedFiles` & `TimelineEvent`                                          | `Autonomous`                                            | Deduplicates SHAs and files                 | `GIT_UNAVAILABLE`, `INVALID_INPUT` (bad SHA), `INVALID_STATE` (branch mismatch)                                         |

#### Namespace: `idea_*` (4)

| Tool           | Purpose                                                    | Input Schema                                                                                                                  | Output Schema                             | Read/Write | Side Effects                                                                                       | Permissions  | Idempotency                | Error Behavior                                                       |
| :------------- | :--------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------- | :--------- | :------------------------------------------------------------------------------------------------- | :----------- | :------------------------- | :------------------------------------------------------------------- |
| `idea_capture` | Capture a new Idea outside Board lanes                     | `{ projectId?, title, summary?, tags?, priority?, pinned?, idempotencyKey? }`                                                 | `{ idea }`                                | Write      | Inserts `Idea` + `fts_work` + `TimelineEvent`                                                      | `Autonomous` | Keyed via `idempotencyKey` | `INVALID_INPUT`                                                      |
| `idea_update`  | Refine exploration notes, status, tags, or archive/restore | `{ projectId?, ideaId, title?, summary?, explorationNotes?, status?, priority?, addTags?, removeTags?, pinned?, archived? }`  | `{ idea }`                                | Write      | Updates `Idea` + `fts_work` + `TimelineEvent`                                                      | `Autonomous` | Idempotent                 | `IDEA_NOT_FOUND`, `INVALID_STATE`                                    |
| `idea_search`  | FTS5 + status/tag search across ideas                      | `{ projectId?, query?, status?, tags?, pinnedOnly?, includeArchived?, limit?, offset? }`                                      | `{ total, ideas[] }`                      | Read       | None                                                                                               | `Autonomous` | Inherently idempotent      | `PROJECT_NOT_FOUND`                                                  |
| `idea_promote` | Promote Idea into 1..N linked Tasks (preserves Idea)       | `{ projectId?, ideaId, tasks: [{ title, description?, columnId?, priority?, tags?, acceptanceCriteria? }], idempotencyKey? }` | `{ idea, createdTasks[], entityLinks[] }` | Write      | Creates `Task`s + `EntityLink(derived_from)`, sets `idea.status="promoted"`, emits `TimelineEvent` | `Supervised` | Keyed via `idempotencyKey` | `IDEA_NOT_FOUND`, `FORBIDDEN_DONE_STAGE`, `INVALID_STATE` (archived) |

#### Namespace: `memory_*` (4)

| Tool                 | Purpose                                                                    | Input Schema                                                                                                                                                                             | Output Schema                                                    | Read/Write | Side Effects                                                                                                                               | Permissions                                                                                             | Idempotency                                                  | Error Behavior                                                                                         |
| :------------------- | :------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------- | :--------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| `memory_list_themes` | Inspect registered themes, Zod/JSON schemas, versions, governance policies | `{ projectId?, includeInactive? }`                                                                                                                                                       | `{ themes[] }`                                                   | Read       | None                                                                                                                                       | `Autonomous`                                                                                            | Inherently idempotent                                        | `PROJECT_NOT_FOUND`                                                                                    |
| `memory_query`       | Layered FTS5 + facet search (index, full entries, revisions, conflicts)    | `{ projectId?, query?, themes?, status?, reliability?, canonicalKey?, taskId?, affectedPath?, tags?, detail?: "index"\|"entry", includeRevisions?, includeConflicts?, limit?, offset? }` | `{ total, entries[], revisions?, conflicts[] }`                  | Read+Log   | Logs `ContextRetrievalEvent` when `sessionId`/`runId` active                                                                               | `Autonomous`                                                                                            | Inherently idempotent                                        | `PROJECT_NOT_FOUND`, `INVALID_INPUT`                                                                   |
| `memory_propose`     | Create structured entry with 4-layer duplicate/conflict check              | `{ projectId?, themeId, title, payload, tags?, provenance, replacesEntryId?, forceCreate?, idempotencyKey? }`                                                                            | `{ entry, revision, duplicateCandidates?, conflictsDetected[] }` | Write      | Inserts `MemoryEntry` + `MemoryRevision` + `fts_memory` + `MemoryConflict?` + `TimelineEvent`                                              | `Autonomous` (operational w/ evidence) or `Approval Required` (governed → `proposed`)                   | Keyed via `idempotencyKey`                                   | `INVALID_MEMORY_SCHEMA`, `DUPLICATE_OR_CONFLICT_DETECTED`, `APPROVAL_REQUIRED`                         |
| `memory_mutate`      | Enrich, correct, deprecate, or restore an existing entry                   | `{ projectId?, entryId, op: "enrich"\|"correct"\|"deprecate"\|"restore", patchPayload?, targetRevision?, changeReason, provenance, supersededById?, expectedRevision? }`                 | `{ entry, revision, pendingApproval?, conflictsDetected[] }`     | Write      | Appends `MemoryRevision`; updates entry directly or stages pending proposal if `approved`/governed; updates `fts_memory` + `TimelineEvent` | `Autonomous` (additive operational enrich); `Approval Required` (correct/deprecate `approved`/governed) | Checks `changeReason` + revision guard (`expectedRevision?`) | `MEMORY_NOT_FOUND`, `INVALID_MEMORY_SCHEMA`, `APPROVAL_REQUIRED`, `VERSION_CONFLICT`, `CYCLE_DETECTED` |

#### Namespace: `timeline_*` (2)

| Tool              | Purpose                                                        | Input Schema                                                                                                                                     | Output Schema         | Read/Write | Side Effects                                   | Permissions  | Idempotency                | Error Behavior                      |
| :---------------- | :------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------- | :--------- | :--------------------------------------------- | :----------- | :------------------------- | :---------------------------------- |
| `timeline_query`  | Paginated query over project/entity timeline                   | `{ projectId?, categories?, significance?, entityType?, entityId?, actorType?, query?, since?, until?, limit?, offset? }`                        | `{ total, events[] }` | Read+Log   | Logs `ContextRetrievalEvent` if session active | `Autonomous` | Inherently idempotent      | `PROJECT_NOT_FOUND`                 |
| `timeline_record` | Record a significant project milestone or external observation | `{ projectId?, category, significance?: "milestone"\|"normal", summary, entityType?, entityId?, sessionId?, runId?, payload?, idempotencyKey? }` | `{ event }`           | Write      | Appends `TimelineEvent` + `fts_timeline`       | `Autonomous` | Keyed via `idempotencyKey` | `INVALID_INPUT`, `ENTITY_NOT_FOUND` |

#### Namespace: `session_*` & Communication (6)

| Tool                      | Purpose                                                                                        | Input Schema                                                                                                                                                                                | Output Schema                                                                                                                      | Read/Write | Side Effects                                                                                                                               | Permissions                       | Idempotency                                                      | Error Behavior                                           |
| :------------------------ | :--------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------- | :--------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------- | :--------------------------------------------------------------- | :------------------------------------------------------- |
| `session_start`           | Start or resume `AgentSession` + `ExecutionRun`, validate latest checkpoint & assemble context | `{ projectId?, taskId?, resumeSessionId?, agentIdentity, externalConversationId?, gitBranch?, gitCommitSha?, tokenBudget? }`                                                                              | `{ session, run?, warning?, checkpoint?, freshness, stalenessReasons[], contextSnapshotId, context, pendingInstructions[], alreadyActive? }` | Write      | Creates/resumes `AgentSession` & `ExecutionRun` (warns when `taskId` omitted), checks staleness, saves `ContextSnapshot`, emits `TimelineEvent` | `Autonomous`                      | Reuses active `running` run on same task (`alreadyActive: true`) | `TASK_NOT_FOUND`, `INVALID_STATE` (`blocked` run exists) |
| `session_checkpoint`      | Persist structured `SessionCheckpoint` & update active run progress/memory refs                | `{ projectId?, sessionId, runId?, taskId?, objective?, currentState, completedWork?, recentActions?, decisions?, assumptions?, blockers?, memoryRefs?, nextAction, gitBranch?, gitHeadSha?, staleIfPaths?, touchedFiles?, idempotencyKey? }` | `{ checkpoint, run?, idempotentHit, warning? }`                                                                                           | Write      | Auto-resolves active run if `runId` omitted (emits `warning` if `activeTaskId` has no `running` run), validates `taskId`, inserts `SessionCheckpoint`, updates `ExecutionRun` heartbeat + `ContextRetrievalEvent` | `Autonomous`                      | Keyed via `idempotencyKey`                                       | `SESSION_NOT_FOUND`, `RUN_NOT_FOUND`, `TASK_NOT_FOUND`, `VALIDATION_ERROR` |
| `session_end`             | Complete (`awaiting_review`), pause, block, or fail run/session                                | `{ projectId?, sessionId, runId?, keepSessionActive?, outcome: "awaiting_review"\|"paused"\|"blocked"\|"failed", summary, result?, error?, blockerReason?, nextAction?, touchedFiles? }`                    | `{ session, run?, checkpoint }`                                                                                                           | Write      | Updates `ExecutionRun` & `AgentSession` (or keeps session `active` with `activeTaskId = null` when `keepSessionActive: true`), saves final `SessionCheckpoint`, emits `TimelineEvent` (`run_ended_*` when `keepSessionActive: true`, else `session_ended_*`). Does **not** move `Task.columnId` — call `task_move` explicitly to advance a task to `review` (never `done`). | `Supervised` (never marks `done`) | Terminal transitions reject duplicate changes                    | `SESSION_NOT_FOUND`, `INVALID_STATE`                     |
| `conversation_post`       | Append message to unified `Conversation` thread                                                | `{ projectId?, scopeType: "project"\|"task"\|"idea"\|"memory", scopeId?, authorType?, content, metadata?, idempotencyKey? }`                                                                | `{ conversation, message }`                                                                                                        | Write      | Creates `Conversation` if absent, appends `Message` (no `TimelineEvent` clutter)                                                           | `Autonomous`                      | Keyed via `idempotencyKey`                                       | `INVALID_INPUT`, `ENTITY_NOT_FOUND`                      |
| `conversation_read`       | Paginated read of conversation messages                                                        | `{ projectId?, scopeType?, scopeId?, conversationId?, limit?, offset? }`                                                                                                                    | `{ conversation?, total, messages[] }`                                                                                             | Read       | None                                                                                                                                       | `Autonomous`                      | Inherently idempotent                                            | `PROJECT_NOT_FOUND`                                      |
| `instruction_acknowledge` | Acknowledge handled `InstructionDispatch`                                                      | `{ projectId?, instructionId, sessionId?, actor? }`                                                                                                                                         | `{ instruction }`                                                                                                                  | Write      | Marks `acknowledged`, sets `acknowledgedAt`                                                                                                | `Autonomous`                      | Fully idempotent                                                 | `INSTRUCTION_NOT_FOUND`                                  |

### 6.2 UI-Only Privileged Operations (12 Tools — Subject to `TU-1` Channel Enforcement)

| Tool                       | Purpose                                                                                                                                  | Input Schema                                                                                                                              | Read/Write | Side Effects                                                                                                                                                                                     | Permissions & Guard                                                      |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- | :--------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------- |
| `ui_project_create`        | Create new project & initial columns                                                                                                     | `{ name, description?, workspacePath?, keyPrefix?, preset? }`                                                                             | Write      | Inserts `Project`, `WorkflowColumn`s, `TimelineEvent`                                                                                                                                            | Human UI only (`Approval Required` / host isolation per `TU-1`)          |
| `ui_project_update`        | Update project name, description, workspacePath, settings                                                                                | `{ projectId, name?, description?, workspacePath?, settings? }`                                                                           | Write      | Updates `Project`, emits `TimelineEvent`                                                                                                                                                         | Human UI only                                                            |
| `ui_project_archive`       | Archive/restore a project                                                                                                                | `{ projectId, archived }`                                                                                                                 | Write      | Sets `status` & `archivedAt`, emits `TimelineEvent`                                                                                                                                              | Human UI only                                                            |
| `ui_workflow_save_columns` | Add/reorder/update `WorkflowColumn`s (`title`, `role`, `sortOrder`, `wipLimit`, `actionJson`) + deletion/reassignment (`POD-02` pending) | `{ projectId?, columns[], reassignToColumnId?, reassignArchivedToColumnId?, confirmRoleChanges?: [{ columnId, previousRole, newRole }] }` | Write      | Validates `POD-03` min roles (`>=1 backlog/active/done`), requires `confirmRoleChanges` on **any** `role` change (not display-name/reorder), emits `TimelineEvent` (`WorkflowColumnRoleChanged`) | Human UI only (`COLUMN_NOT_EMPTY` / `ROLE_CHANGE_CONFIRMATION_REQUIRED`) |
| `ui_pick_workspace`        | Open native folder picker (with cross-platform fallback per `TU-3`)                                                                      | `{}`                                                                                                                                      | Read       | Invokes OS directory chooser                                                                                                                                                                     | Human UI only                                                            |
| `ui_run_shell_action`      | Execute column `shell_command` via `actionRunner.ts`                                                                                     | `{ projectId?, taskId, idempotencyKey? }`                                                                                                 | Write      | Spawns shell in `workspacePath` (requires verified human channel per `TU-1`/`POD-09`), records `TimelineEvent(category: "shell")`                                                                | Human UI only (`Approval Required`)                                      |
| `ui_memory_review`         | Approve, reject, deprecate, supersede, or resolve contradiction                                                                          | `{ projectId?, action: "approve"\|"reject"\|"deprecate"\|"resolve_conflict", entryId?, conflictId?, resolution?, note? }`                 | Write      | Updates `MemoryEntry` reliability/status + `MemoryRevision` + `MemoryConflict` + `TimelineEvent`                                                                                                 | Human UI only (`Approval Required`)                                      |
| `ui_run_approve`           | Approve `awaiting_review` run (`→ approved`, optional `moveToNextStage`, `allowDone?`)                                                   | `{ projectId?, runId, allowDone? }`                                                                                                       | Write      | Marks `ExecutionRun` `approved`, optionally moves task (`done` only if `allowDone: true`)                                                                                                        | Human UI only (`Approval Required`)                                      |
| `ui_task_complete`         | Explicit human confirmation to move task into `role: "done"`                                                                             | `{ projectId?, taskId, targetColumnId? }`                                                                                                 | Write      | Moves task to `done` column + emits `TimelineEvent`                                                                                                                                              | Human UI only (`Approval Required`)                                      |
| `ui_task_delete`           | Hard-delete a task (with explicit confirmation & cleanup)                                                                                | `{ projectId?, taskId }`                                                                                                                  | Write      | Deletes task (preserving anonymized/unlinked timeline/audit records), emits `TimelineEvent`                                                                                                      | Human UI only (`Approval Required`)                                      |
| `ui_instruction_queue`     | Queue human instruction from Chat UI                                                                                                     | `{ projectId?, conversationId, taskId?, content }`                                                                                        | Write      | Inserts `InstructionDispatch(status: "queued")`                                                                                                                                                  | Human UI only                                                            |
| `ui_dispatch_transition`   | Transition `InstructionDispatch` bridge state (`sending\|delivered\|delivery_unknown\|failed`)                                           | `{ projectId?, instructionId, state, error?, allowResendUnknown? }`                                                                       | Write      | Updates `InstructionDispatch` state & backoff                                                                                                                                                    | Human UI only                                                            |

#### Workflow Column Role-Change Contract (`POD-03` Rule 8)

- **Universal Confirmation Scope:** Every change to an existing column's normalized `WorkflowColumn.role` (regardless of source or destination role, e.g., `backlog → active`, `review → backlog`, `active → done`) requires `confirmRoleChanges: [{ columnId, previousRole, newRole }]` matching every modified column. Omitting or mismatching any entry rejects atomically with `ROLE_CHANGE_CONFIRMATION_REQUIRED`, returning affected `columnId`s, `previousRole`, `newRole`, `affectedTaskCount`, and an explicit warning that all tasks currently in the column(s) acquire the new business stage.
- **No Unnecessary Confirmation:** Display-name-only updates (`title`, `color`), column reordering (`sortOrder`), and advisory `wipLimit` edits must **not** trigger role-change confirmation.
- **Transactional Audit & Guard Preservation:** Role changes execute inside a single `BEGIN IMMEDIATE` transaction, emit `TimelineEvent(eventType: "WorkflowColumnRoleChanged", payload: { columnId, previousRole, newRole, affectedTaskCount })`, and never weaken `AuthorizationService` or supervision guards (entering `done` or executing sensitive actions remains subject to applicable gates).

#### Column Stage Action Contracts (`POD-03` Rule 7 — Specification Required Before Implementation)

Stage action types (`agent_prompt` vs. `shell_command` inside `WorkflowColumn.actionJson`) have strictly distinct authorization and execution semantics. Policies tied to `POD-08`, `POD-09` (`Proposed`), and `TU-1` (`Open`) remain compatible with those pending gates and do **not** assume prior approval.

##### 1. `agent_prompt` Stage Action

- **Trigger Conditions:** Triggers either via explicit human UI click or configurable stage-entry dispatch (`triggerMode: "manual" | "on_stage_enter"`) when an active, unblocked `Task` transitions into the column (never on same-column reordering or archival).
- **Authorized Execution Principal:** Human UI caller OR authorized `AgentPrincipal` performing non-terminal stage progression (`backlog` / `active` / `review`). Entering a column never grants authority to move a task to `done` or approve runs/memory.
- **Applicable Supervision Mode:** Governed by project supervision settings (remaining compatible with pending **`POD-08`**): eligible for `Autonomous` or `Supervised` execution/dispatch depending on project policy, or queued for review if project policy requires confirmation.
- **Idempotency & Duplicate Prevention:** Enforced via deterministic `idempotencyKey` (`(taskId, targetColumnId, projectRevision)` / dispatch key) plus `ExecutionRun`'s DB constraint (`idx_execution_runs_one_active_per_task`) so duplicate triggers or retries do not spawn parallel active runs.
- **Failure & Retry Behavior:** Dispatch or `session_start` failures (e.g., active `blocked` run, `delivery_unknown` / `failed` instruction transport) preserve `Task.columnId` intact, surface structured errors, record `TimelineEvent(category: "session")` on execution failures, and require explicit retry rules (`parentRunId` on `ExecutionRun`, or explicit human resend for `delivery_unknown`—never silent auto-resend).
- **State-Advancement Authority:** May advance `Task.columnId` up to `role: "review"` only when permitted by `AuthorizationService` and supervision rules; can **never** move a task to `done`, approve an `ExecutionRun`, or auto-approve governed `MemoryEntry` records.

##### 2. `shell_command` Stage Action

- **Explicit Authorization & Approval Requirements:** Subject unconditionally to `AuthorizationService` guards and human approval policy (`Approval Required`, remaining compatible with pending **`POD-08`**, **`POD-09`**, and **`TU-1`**). **Entering a workflow column (`task_move` or stage progression) must NEVER by itself authorize or execute a `shell_command`.**
- **Execution Principal:** Authenticated **Human Principal only** via privileged human channel (`ui_run_shell_action`, gated by `TU-1` + `POD-09` verification; model/agent callers are unconditionally rejected, and execution remains blocked if `TU-1` cannot verify human-origin authentication).
- **Trigger Conditions:** Deliberate human UI trigger (`ui_run_shell_action`) targeting an active, non-archived `Task` in a column with `actionJson.kind === "shell_command"` and a valid configured `workspacePath` (never auto-fired by column entry).
- **Idempotency & Duplicate Prevention:** UI confirmation/async lock (`ConfirmButton`) + optional `idempotencyKey` (`idempotency_keys`) preventing duplicate process execution on double-clicks or transport retries.
- **Failure & Retry Behavior:** Missing `workspacePath`, rejected auth (`FORBIDDEN_APPROVAL_REQUIRED`), timeout, or non-zero exit fails loudly (`actionRunner.ts` env allowlist, process-group kill, UTF-8 safe 64 KiB cap), leaves `Task.columnId` untouched, and never auto-retries without a fresh explicit human trigger.
- **Audit & Timeline Recording:** Every attempt appends an immutable `TimelineEvent(category: "shell", significance: "audit", actorType: "human", payload: { taskId, columnId, exitCode, timedOut, truncatedOutput })`, optionally offloading oversized raw stdout logs per pending `POD-12`. _(Implementation & tests pending.)_

---

## 7. Acceptance Criteria & Verification Plan

> **Active criteria:** `#1`–`#13`. **Retired:** `#14` (V1 importer; descoped by the `2026-12-14` greenfield V2 DB decision). It keeps its number for traceability and is not required for V2 release acceptance.

| #      | Criterion                                            | Expected Behavior                                                                                                                                                                                                               | Required Verification Test                                                                                                               |
| :----- | :--------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------- |
| **1**  | Agent creates and updates a task                     | `task_create` assigns `<PREFIX>-<N>` in non-`done` column; `task_update` modifies fields & toggles checklist incrementally without overwriting other arrays.                                                                    | Integration test via `InMemoryTransport` verifying concurrent checklist toggle + tag append + `WorkflowColumn` stage authority.          |
| **2**  | Agent discovers architectural fact & stores in theme | `memory_propose(themeId: "architecture")` validates Zod payload, creates `proposed` / `observed` entry + `MemoryRevision` rev 1 + `fts_memory` row + `TimelineEvent`.                                                           | Unit + MCP test verifying schema rejection on missing fields and `proposed` state enforcement.                                           |
| **3**  | Agent enriches existing entry without duplicate      | Layer 1/2 check detects existing `canonicalKey`/FTS match; agent calls `memory_mutate(op: "enrich")`, merging `affectedPaths`/`keyFacts` into rev 2 without duplicate entry.                                                    | Test verifying duplicate collision response + additive `enrich` preserving rev 1 values.                                                 |
| **4**  | Contradiction detected & handled explicitly          | Conflicting assertion on overlapping `canonicalKey`/`subject` creates `MemoryConflict(status: "open")` instead of overwriting; surfaced in `memory_query` and resolved via `ui_memory_review`.                                  | Test proposing conflicting `constraint` values → asserts `MemoryConflict` created and old entry untouched until human resolution.        |
| **5**  | Approved decision cannot be silently overwritten     | `memory_mutate(op: "correct")` on an `approved` entry by an agent principal rejects direct overwrite or stages a pending revision requiring `ui_memory_review`.                                                                 | Authorization + service test confirming `approved` entry payload remains unchanged until human approval.                                 |
| **6**  | Memory revision retains previous values & provenance | `memory_query(includeRevisions: true)` returns all revisions with `previousPayloadJson`, `nextPayloadJson`, `changeReason`, `actorId`, `provenanceJson`.                                                                        | Persistence test executing create → enrich → correct → supersede and asserting full immutable revision chain.                            |
| **7**  | Agent retrieves only relevant project knowledge      | `project_get_context` & `memory_query` use FTS5 `bm25` + task/path boosting and strictly enforce `tokenBudget` across all sections (`detail: "index"` before full entries).                                                     | Perf/ranking test with 500 memory entries verifying bounded token output and relevant top-k selection.                                   |
| **8**  | Task interrupted & resumed using checkpoint          | Server restart transitions `running` run on active task to `interrupted`; `session_start` loads latest `SessionCheckpoint`, checks Git/file staleness, and resumes run cleanly.                                                 | Crash-recovery test closing SQLite DB mid-`running` run, reopening with new `bootId`, asserting `interrupted` + validated resume bundle. |
| **9**  | Another agent resumes same work with context         | Second `agentIdentity` calling `session_start` receives prior `SessionCheckpoint` (`completedWork`, `assumptions`, `nextAction`, `memoryRefs`) and stale warnings if files changed.                                             | Cross-agent handover test modifying a `staleIfPath` file between Agent A pause and Agent B `session_start`.                              |
| **10** | User inspects and corrects project memory            | UI/human `ui_memory_review` & `memory_mutate` (with human principal) inspect revision diffs, edit/correct entries, and resolve open conflicts.                                                                                  | React UI test (jsdom + Testing Library) + MCP test verifying Memory explorer, diff view, and conflict resolution.                        |
| **11** | Operation requiring approval cannot bypass auth      | Model caller invoking `ui_run_approve`, `ui_memory_review`, `ui_task_complete`, or `task_move(done)` without verified human principal fails with `FORBIDDEN_APPROVAL_REQUIRED` (or via separated human IPC channel per `TU-1`). | Security test calling `task_move(done)`, `memory_mutate(approved)`, and privileged operations from an `AgentPrincipal`.                  |
| **12** | System explains available vs provided vs retrieved   | `ContextSnapshot` stores `availableCountsJson` & `providedItemsJson` (hashes/revisions); `ContextRetrievalEvent` distinguishes `system_observed_retrieval` from `agent_reported_reference`.                                     | Audit test inspecting DB tables after `session_start` → `memory_query` → `session_checkpoint`.                                           |
| **13** | Failed operation does not corrupt project state      | Validation/FK/constraint errors inside `BEGIN IMMEDIATE` execute `ROLLBACK`; `PRAGMA integrity_check` & `foreign_key_check` stay clean.                                                                                         | Fault-injection test throwing mid-transaction during `idea_promote` and `memory_mutate`.                                                 |
| **14** | ~~V1 data migrated without silent loss~~ _(Retired `2026-12-14`, criterion number kept for traceability)_ | Historical only: the V1 importer is descoped for the greenfield V2 DB and is not required for V2 acceptance. | Historical only: the former full-fixture migration test is not required for V2 acceptance. |

---

## 8. Reconciliation With Initial Audit Documents

- **Retained from archived `docs/archive/legacy/V2_LEGACY_AUDIT.md`:** All identified V1 defects (full-board rewrite in `SqliteRepository.ts`, silent history caps, crash-recovery bug on active tasks, dead `fts_entries`, advisory-only `["app"]` permissions, `pinned` Note governance bypass).
- **Modified from initial `V2_TARGET_ARCHITECTURE.md`:**
  1. Removed stored `Task.status` field so `Task.columnId` + `WorkflowColumn.role` is the single authoritative business stage (§3.2 rule).
  2. Reconciled and consolidated the MCP surface to an exact audited **25 model + 12 UI-only = 37 tools** (eliminating `task_archive` redundancy into `task_update({ archived })` and documenting V1→V2 mapping + internal non-MCP ops).
  3. Replaced HTML-embedded `uiSessionToken` proposal (unsafe against `resources/read`) with unconditional `AuthorizationService` invariants + Antigravity host isolation / local IPC verification (`TU-1`).
  4. Updated top-level UI navigation from 6 scattered views to 4 coherent spaces (`Overview | Work | Project Memory | Chat`) with contextual Timeline and secondary Agent execution details.
  5. Added `ContextSnapshot` + `ContextRetrievalEvent` and explicit `Reliability` tiers (`Observed | Verified | Approved`).
