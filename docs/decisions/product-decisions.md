# Product Owner Decision Register (`POD-01`–`POD-13`)

> **Status (`2026-12-20`):** **`POD-01`–`POD-09` and `POD-11`–`POD-13` are `Approved` and implemented** in V2.0 (`POD-07` custom-theme UI editor deferred to V2.1). **`POD-10`** was approved `2026-12-12` and **`Superseded / Descoped` on `2026-12-14`** by the Greenfield V2 DB decision removing M4.
> For technical architecture choices (`ADR-01`–`ADR-12`), see [architecture-decisions.md](./architecture-decisions.md).
> Authoritative MCP tool counts live in [architecture.md#mcp-tool-contract](../specs/architecture.md#mcp-tool-contract).

---

## 1. Summary Matrix

| ID | Category | Topic | Decided Option | Status | Date |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **POD-01** | UX | Top-level navigation (`Overview \| Work \| Project Memory \| Chat`) with contextual Timeline | **Option A** — 4 primary tabs + contextual Timeline | `Approved` | `2026-12-15` |
| **POD-02** | UX / Data | `WorkflowColumn` deletion & task reassignment UX | **Option A** — Mandatory `reassignToColumnId` for active/archived tasks | `Approved` | `2026-12-15` |
| **POD-03** | Product | Customizable columns bound to 4 normalized roles (`backlog \| active \| review \| done`) | **Option A** — 8 design rules locked (below) | `Approved` | `2026-12-12` |
| **POD-04** | Domain | Disposition of V1 `Note` cards | **Option A** — Unify Notes into `MemoryEntry` (`reference` / `troubleshooting`) | `Approved` | `2026-12-14` |
| **POD-05** | Domain | Repeated `Idea` promotion & `Task → MemoryEntry` lineage | **Option A** — Repeatable `1..N` promotion, no Idea subtasks, `EntityLink` lineage without mutating Memory | `Approved` | `2026-12-14` |
| **POD-06** | Memory | Tiered approval policy by theme & operation | **Option A** — 5 governed themes require human approval; 2 operational themes allow evidence-backed agent verification | `Approved` | `2026-12-14` |
| **POD-07** | Memory | Custom memory themes boundary in V2.0 | **Option B** — 7 built-in themes in V2.0 UI; extensible SQLite registry for V2.1 UI editor | `Approved` | `2026-12-14` |
| **POD-08** | Supervision | Default project supervision profile | **Option A** — Tiered (`Autonomous` / `Supervised` / `Approval Required`) | `Approved` | `2026-12-15` |
| **POD-09** | Security | Privileged human channel isolation (`TU-1` verified) | **Option A** — Unconditional `AuthorizationService` on model tools + `["app"]` host-router isolation for `ui_*` tools | `Approved` | `2026-12-15` |
| **POD-10** | Migration | Orphaned V1 `AgentRun` records | ~~Option A~~ — Greenfield V2 DB (M4 descoped; see [archive](../archive/legacy/v1-data-migration-descoped.md)) | `Superseded` | `2026-12-14` |
| **POD-11** | MCP | V1 MCP tool compatibility (`--legacy-aliases`) | **Option A+** — Strict clean break, zero `--legacy-aliases` or V1 fallback shims | `Approved` | `2026-12-15` |
| **POD-12** | Retention | Five-tier history vs. operational snapshot archival | **Option A** — Keep `TimelineEvent` & `MemoryRevision` forever; prune/archive only `ContextSnapshot` & `idempotency_keys` (pending `TU-4`) | `Approved` | `2026-12-15` |
| **POD-13** | Domain | `MemoryEntry → Idea` promotion & tri-entity lineage | **Option A** — Allow `Idea → MemoryEntry` links (`derived_from` / `relates_to`), keeping source memory intact | `Approved` | `2026-12-14` |

---

## 2. Locked Policy Records

### `POD-03` — Eight Workflow Column Design Rules (`Option A`, Approved `2026-12-12`)

1. **Default Workflow:** Four initial columns: `To Do` (`backlog`), `In Progress` (`active`), `Review` (`review`), `Done` (`done`).
2. **Customizable Columns:** Users may add, rename, reorder, and delete columns. Deletion & reassignment follow **`POD-02`** (approved `2026-12-15`).
3. **Four Normalized Roles:** Every `WorkflowColumn` declares exactly one role from `{ backlog, active, review, done }`.
4. **Multiple Columns per Role:** Multiple columns may share the same role (e.g., `Development` and `Testing` both mapped to `active`).
5. **Minimum Valid Workflow:** Retain at least **one `backlog`**, **one `active`**, and **one `done`** column; `review` is optional.
6. **WIP Limits:** Optional and advisory (`1..99 | null`); exceeding warns without blocking moves.
7. **Stage Actions:** `agent_prompt` or `shell_command` stage actions never bypass server-side authorization, supervision policies, or human approval requirements.
8. **Changing a Column's Role:** Requires explicit human confirmation explaining the stage change for all tasks in that column, executed transactionally and logged to `TimelineEvent`.

### `POD-08` & `POD-09` — Tiered Supervision & Human Channel (`Approved 2026-12-15`)

- **Autonomous:** Task progress updates, session checkpoints, and operational memory enrichments (`reference` / `troubleshooting` with evidence).
- **Supervised:** Idea promotion and review handoff milestones.
- **Approval Required (Human-Only, `["app"]` channel):** Transitions into `done`-role columns, governed memory approvals/rejections/deprecations and edits to `approved` entries, `ExecutionRun` approvals, protected deletes (`ui_task_delete`, `ui_project_delete`), and shell actions (`actionRunner`).
- **Enforcement:** `TU-1` (`antigravity-client v1.0.0`, [report](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md)) verified `["app"]` host-router isolation. `AuthorizationService` guards all model-accessible and privileged UI endpoints unconditionally (see [architecture.md#mcp-tool-contract](../specs/architecture.md#mcp-tool-contract)).

### `POD-12` — Five-Tier Retention Policy (`Option A`, Approved `2026-12-15`)

- **Permanent:** `TimelineEvent` (`milestone`/`normal`) and `MemoryRevision` are never capped or pruned.
- **Operational:** Active runs/checkpoints stay intact; raw shell `audit` stdout is capped at capture time.
- **Non-Destructive Default:** Automatic pruning of `idempotency_keys` and aged `ContextSnapshot` blobs remains disabled until thresholds are validated under **`TU-4`** ([open-questions.md](./open-questions.md#2-tu-4--contextsnapshot-retention--cold-archival-policy-pod-12-adr-07)).

### `POD-10` — Orphaned V1 `AgentRun` Records _(Tombstone — `Superseded 2026-12-14`)_

Superseded by the Greenfield V2 DB decision descoping Milestone 4. No `legacy_task_id` XOR schema exists in V2. Full historical record preserved in [v1-data-migration-descoped.md](../archive/legacy/v1-data-migration-descoped.md).
