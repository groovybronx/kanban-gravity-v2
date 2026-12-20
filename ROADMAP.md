# Kanban Gravity V2 — Roadmap

> **Purpose:** Forward-looking view of shipped milestone status, open technical gates, and V2.1+ backlog.
> For delivered work and PR history, see [CHANGELOG.md](./CHANGELOG.md) and [docs/history/TIMELINE.md](./docs/history/TIMELINE.md).
> Authoritative MCP tool contract & counts live in [docs/specs/architecture.md#mcp-tool-contract](./docs/specs/architecture.md#mcp-tool-contract).

---

## 1. Release Status (`V2.0.0` → Current `develop`)

| Milestone / Series | Scope | Status | Record |
| :--- | :--- | :--- | :--- |
| **M1** | Core SQLite storage, migrations (`0001`), Work domain | Shipped (`v2.0.0`, PR `#4`) | [m1-core-storage.md](./docs/history/v2.0.0/m1-core-storage.md) |
| **M2** | Dynamic 7-theme Project Memory, governance, FTS5 (`0002`) | Shipped (`v2.0.0`, PRs `#5`–`#7`) | [m2-memory-fts5.md](./docs/history/v2.0.0/m2-memory-fts5.md) |
| **M3** | Session continuity, `ContextSnapshot`, auth, `GitService`, `actionRunner` (`0003`–`0004`) | Shipped (`v2.0.0`, PRs `#8`, `#14`–`#16`; `TU-2 D5` open) | [m3-continuity-auth.md](./docs/history/v2.0.0/m3-continuity-auth.md) |
| **M4** | V1 → V2 data migration importer | **Descoped (`2026-12-14`)** — Greenfield V2 DB | [v1-data-migration-descoped.md](./docs/archive/legacy/v1-data-migration-descoped.md) |
| **M5** | Clean-break MCP server, `["app"]` isolation (`TU-1`, `POD-09`, `POD-11`) | Shipped (`v2.0.0`, PRs `#17`–`#21`) | [m5-mcp-server.md](./docs/history/v2.0.0/m5-mcp-server.md) |
| **M6** | React 19 UI (`Overview \| Work \| Project Memory \| Chat`), `TU-3` picker (`0005`) | Shipped (`v2.0.0`, PRs `#22`–`#29`) | [m6-react-ui.md](./docs/history/v2.0.0/m6-react-ui.md) |
| **Packaging & Guide** | Isolated `plugin/` bundle & agent cognitive guide (`v2.0.0` tag `714466c`) | Shipped (`v2.0.0`, PRs `#32`–`#33`) | [TIMELINE.md](./docs/history/TIMELINE.md) |
| **V2.0.1 & Hardening** | Lots 1–3, `KBG-33`–`35`, CI split, Audits `P0`–`P2`, `ui_project_delete` (`0006`–`0008`) | Merged on `develop` (PRs `#34`–`#54`) | [CHANGELOG.md](./CHANGELOG.md) |

---

## 2. Open Technical Gates & Deferred Maintenance

Tracked in detail in [docs/decisions/open-questions.md](./docs/decisions/open-questions.md):

| Gate / Item | Scope | Current Status |
| :--- | :--- | :--- |
| **`TU-2` `D5`** | Genuine OS PID reuse verification (`G0-C`) + `linux` real `/proc` & `win32` liveness checks | **Open (`NOT_TESTED` for genuine kernel PID reuse)** — synthetic `D5-2S` passes; `win32` fails closed safely. See [D5 report](./experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md). |
| **`TU-4`** | `ContextSnapshot` / `ContextRetrievalEvent` / `idempotency_keys` retention & cold archival (`POD-12`) | **Open (Not Run)** — Non-destructive default (no automatic pruning enabled). |
| **`ADR-05` Thresholds** | Numerical pass/fail threshold ratification for the 6-metric FTS5 benchmark | **Baseline Recorded (`M2`)** — 210-entry 7-theme corpus measured (`recall@5 = 1.0`, `P95 = 1.28 ms`, `paraphraseRecall = 0.50`); thresholds pending ratification. |
| **Context Audit** | `ContextAssembler` & `buildFlatContextSnapshotV2` compaction at max input lengths under 8 KB cap (`KBG-21` follow-up) | **Deferred (`2026-12-20`)** — PR `#51` follow-up. |
| **Audit Lot `P2-3`** | God-file decomposition (`registerModelTools.ts`, `MemoryService.ts`, `SessionService.ts`, `TaskDetailDrawer.tsx`, `WorkView.tsx`) & `domainTypes.ts` dedup | **Deferred (`2026-12-20`)** — Follow-up to [Audit P2](./docs/history/audits/2026-12-20_audit-p2-remediation.md). |

---

## 3. V2.1+ Backlog

All new features must align with [PRD.md](./PRD.md) and pass the governance rules in [AGENTS.md](./AGENTS.md) before implementation:

| Item | Scope | Status / Dependency |
| :--- | :--- | :--- |
| **`POD-07` UI** | Custom Memory Theme Schema UI Editor (runtime creation/editing while keeping the 5 governed themes locked) | Deferred to V2.1 (extensible `memory_theme_schemas` SQLite registry already shipped) |
| **Semantic Retrieval** | Optional semantic / paraphrase augmentation behind `MemorySearchService` | Exploratory (V2.1+) — pending `ADR-05` threshold ratification against `paraphraseRecall = 0.50` |
| **Multi-OS `TU-3` Validation** | Live desktop verification of `zenity`/`kdialog` (Linux) and PowerShell `FolderBrowserDialog` (Windows) | Deferred — contracts currently mocked; headless fallback verified |
