# Architecture Decision Records (`ADR-01`–`ADR-12`)

> **Status (`2026-12-20`):** `ADR-01`–`ADR-09`, `ADR-11`, and `ADR-12` are **Implemented** across `M1`–`M3`, `M5`, `M6`, and `V2.0.1` (`migrations 0001`–`0008`). `ADR-10` is **Superseded / Descoped** (`2026-12-14`, Greenfield V2 DB).
> Product Owner decisions live in [product-decisions.md](./product-decisions.md). Open technical items (`TU-2 D5`, `TU-4`, `ADR-05` thresholds, Context Audit) live in [open-questions.md](./open-questions.md).
> Authoritative MCP tool contract & counts live in [architecture.md#mcp-tool-contract](../specs/architecture.md#mcp-tool-contract).

---

## 1. Summary Matrix

| ID | Decision Topic | Status | Summary | Reversibility | Gates / Refs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **ADR-01** | Authoritative Task Business Stage | Implemented (`M1`, `M6`) | `Task.columnId` → `WorkflowColumn.role` (4 strict roles, min `1 backlog/active/done`, `POD-02` atomic deletion reassignment) | Medium | `POD-02`, `POD-03` |
| **ADR-02** | Persistence Architecture | Implemented (`M1`–`M6`, `0001`–`0008`) | Modular monolith + normalized SQLite DAOs (`kanban-v2.db`, `WAL`, `5000 ms` `busy_timeout`, `BEGIN IMMEDIATE`, bounded `SQLITE_BUSY` retry) | Hard | `TU-2` M1 gate (`81b2499`) |
| **ADR-03** | Dynamic Memory Storage | Implemented (`M2`, `M6`) | Schema-validated `payloadJson` + `memory_theme_schemas` registry (7 built-in themes; custom theme UI in V2.1) + immutable `MemoryRevision` | Medium | `POD-06`, `POD-07` |
| **ADR-04** | Memory Governance & V1 Notes | Implemented (`M2`, `M6`) | Unify Notes into `MemoryEntry` (`reference` / `troubleshooting`) + tiered `(status, reliability)` human-only approval | Medium | `POD-04`, `POD-06` |
| **ADR-05** | Search Architecture | Implemented (`M2`) — Thresholds Open | SQLite FTS5 (`bm25` on `fts_memory` & `fts_timeline`) + canonical keys + structural facets (no vector DB in V2.0) | Easy | [open-questions.md §3](./open-questions.md#3-adr-05--numerical-fts5-benchmark-threshold-ratification) |
| **ADR-06** | Session Continuity & Crash Recovery | Implemented (`M3`) — `D5` Open | `AgentSession` + `ExecutionRun` + `SessionCheckpoint` + independent liveness + lease/fencing recovery | Medium | [open-questions.md §1](./open-questions.md#1-tu-2-d5--genuine-os-pid-reuse--cross-platform-liveness-g0-c) |
| **ADR-07** | Context Transparency | Implemented (`M3`) — `TU-4` Open | `ContextSnapshot` + `ContextRetrievalEvent` (`available/provided/retrieved/reported`) | Easy | `POD-12`, [open-questions.md §2](./open-questions.md#2-tu-4--contextsnapshot-retention--cold-archival-policy-pod-12-adr-07) |
| **ADR-08** | Server-Side Authorization | Implemented (`M3`, `M5`, `M6`, `P1`) | Unconditional `AuthorizationService` guards on model & privileged UI tools + host-router `["app"]` isolation (no HTML tokens) | Medium | `TU-1`, `POD-09` |
| **ADR-09** | MCP Contract Evolution | Implemented (`M5`, `M6`, PR `#54`) | Clean-break V2 MCP surface (see [architecture.md#mcp-tool-contract](../specs/architecture.md#mcp-tool-contract)), zero `--legacy-aliases` or V1 shims | Medium | `POD-11` |
| **ADR-10** | Orphaned V1 Runs Migration | Superseded (`2026-12-14`) | Descoped — Greenfield V2 DB (no `legacy_task_id` XOR schema) | N/A | `POD-10`, [archive](../archive/legacy/v1-data-migration-descoped.md) |
| **ADR-11** | UI State Sync & Navigation | Implemented (`M6`) | 4 top-level tabs (`Overview \| Work \| Project Memory \| Chat`) + `projectRevision` scoped sync + `TU-3` picker fallback | Medium | `POD-01`, `POD-02`, `TU-1`, `TU-3` |
| **ADR-12** | Plugin Distribution | Implemented (`M5`, `M6`, `#32`, `#45`) | Isolated `plugin/` bundle (`kanban-mcp.mjs`, `kanban-server.mjs`, `kanban-hook.mjs`, `ui/index.html` at `ui://kanban/app.html`), zero runtime `node_modules` | Easy | `agy plugin validate --strict` |

---

## 2. Decision Details

### ADR-01: Single Authoritative Task Business Stage

- **Decision:** Store only `Task.columnId` (FK → `workflow_columns`) and derive `stageRole` from `WorkflowColumn.role` (`backlog | active | review | done`). Eliminates V1's dual stored `card.taskStatus` field.
- **Rationale:** Removes drift between column names/customizations and task stage inference.
- **Status:** Implemented (`M1`, `M6`). Deletion/reassignment follows `POD-02`.

### ADR-02: Modular Monolith with Normalized Incremental SQLite DAOs

- **Decision:** Rebuild persistence on `node:sqlite` (`DatabaseSync`, `WAL`, `foreign_keys = ON`, `BEGIN IMMEDIATE`, `5000 ms` `busy_timeout` ceiling clamped per retry, bounded `SQLITE_BUSY` retry) with forward migrations `0001`–`0008`.
- **Rationale:** Replaces V1's whole-board read/rewrite pattern and supports uncapped append-only `MemoryRevision`, `TimelineEvent`, and `SessionCheckpoint` tables.
- **Status:** Implemented (`M1`–`M6`, `P0` `0006`, `P1` `0007`, `PROJ_DELETE` `0008`).

### ADR-03: Dynamic Memory Schema Storage (`ThemeRegistry` + `payloadJson`)

- **Decision:** Single normalized `memory_entries` table with `(theme_id, schema_version, canonical_key, payload_json)` validated at runtime by strict Zod schemas (`.strict()`), paired with extracted FTS5 fields and immutable `memory_revisions`.
- **Rationale:** Supports evolving themes without DDL migrations; V2.0 UI exposes the 7 built-in themes (`POD-07`).
- **Status:** Implemented (`M2`, `M6`, hardened in Audit `P2`).

### ADR-04: Memory Governance Policy & Absorption of V1 `Note` Cards

- **Decision:** Unify V1 `Note` cards into `MemoryEntry` (`reference` / `troubleshooting`) and apply tiered governance:
  - **Governed themes** (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`): human approval (`approved`) required for new rules, corrections, and deprecations.
  - **Operational themes** (`reference`, `troubleshooting`): agents may mark `verified` with concrete provenance (`evidencePaths`, `commitSha`, `runId`).
- **Status:** Implemented (`M2`, `M6`).

### ADR-05: Lexical FTS5 + Structural Matching Before Any Vector Store

- **Decision:** Use SQLite FTS5 (`bm25` on `fts_memory` and `fts_timeline`), `canonicalKey` matching, `affectedPaths` overlap, and tag/theme facets with zero vector database dependencies in V2.0.
- **Status:** Implemented (`M2`). Benchmark baseline recorded; numerical pass/fail thresholds remain open in [open-questions.md §3](./open-questions.md#3-adr-05--numerical-fts5-benchmark-threshold-ratification).

### ADR-06: Session Continuity & Boot/Lease Crash Recovery

- **Decision:** Track `AgentSession`, `ExecutionRun`, and `SessionCheckpoint` with `bootId`, activity heartbeat lease (`RUN_LEASE_MS`), and independent OS process liveness verification. Dead-owner recovery only interrupts a run after both lease expiry and verified dead-owner check.
- **Status:** Implemented (`M3`). Phase D real passed on `81b2499`; genuine OS PID reuse (`D5` / `G0-C`) remains open in [open-questions.md §1](./open-questions.md#1-tu-2-d5--genuine-os-pid-reuse--cross-platform-liveness-g0-c).

### ADR-07: Context Snapshot & Provenance Auditing

- **Decision:** Persist `ContextSnapshot` and `ContextRetrievalEvent` separating `available`, `provided`, `retrieved`, and `agent_reported_referenced`.
- **Status:** Implemented (`M3`, `V2.0.1 Lot 2` `<= 8 KB` flat snapshot). Retention/pruning policy (`TU-4`) remains open in [open-questions.md §2](./open-questions.md#2-tu-4--contextsnapshot-retention--cold-archival-policy-pod-12-adr-07).

### ADR-08: Server-Side Authorization & Host Isolation

- **Decision:** Enforce unconditional `AuthorizationService` guards on all model and privileged `ui_*` operations (never relying on HTML-embedded tokens, since `ui://` resources are readable via `resources/read`). Separate human-only tools via verified Antigravity `_meta.ui.visibility: ["app"]` host-router isolation (`TU-1`, `POD-09`).
- **Status:** Implemented (`M3`, `M5`, `M6`, consolidated in Audit `P1`).

### ADR-09: Clean-Break V2 MCP Contract

- **Decision:** Ship only the clean-break V2 MCP tool surface (`POD-11` Option A+) with zero `--legacy-aliases` flag and zero V1 compatibility shims. Current tool inventory lives in [architecture.md#mcp-tool-contract](../specs/architecture.md#mcp-tool-contract).
- **Status:** Implemented (`M5`, `M6`, updated in PR `#54` with `ui_project_delete`).

### ADR-10: Migrating Orphaned V1 `AgentRun`s _(Tombstone — `Superseded 2026-12-14`)_

Superseded by the Greenfield V2 DB decision descoping Milestone 4 (`POD-10`). Full historical record preserved in [v1-data-migration-descoped.md](../archive/legacy/v1-data-migration-descoped.md).

### ADR-11: UI State Sync & 4-Tab Navigation

- **Decision:** React 19 MCP App shell with 4 primary tabs (`Overview | Work | Project Memory | Chat`), `⌘K` search, `+ New` quick capture, `POD-02` column deletion reassignment, `TU-3` workspace picker fallback, and lightweight `projectRevision` scoped invalidation polling (5 s + window focus).
- **Status:** Implemented (`M6`).

### ADR-12: Self-Contained Plugin Distribution

- **Decision:** Isolate the distributable Antigravity plugin under `plugin/` (`plugin.json`, `mcp_config.json`, `hooks.json`, `assets/logo.svg`, `rules/AGENTS.md`, `skills/kanban-gravity-v2/`, `README.md`) cleanly separated from developer files. Bundle server, pre-flight launcher, hooks, and single-file React UI (`ui://kanban/app.html`) into `plugin/dist/` with zero runtime `node_modules`.
- **Status:** Implemented (`M5`, `M6`, PR `#32`, PR `#45`, `feat/plugin-cognitive-architecture`).
