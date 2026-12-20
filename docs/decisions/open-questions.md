# Open Questions & Deferred Audits

> **Scope:** Contains **only genuinely open** technical investigations, unratified thresholds, and deferred audits.
> All pre-V2 Product Owner questions (`OQ-1`–`OQ-5`) and resolved design alternatives (`Alt-1`–`Alt-3`) are settled in [product-decisions.md](./product-decisions.md) and [architecture-decisions.md](./architecture-decisions.md).
> Completed probes: [TU-1](../../experiments/tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) (`2026-12-15`, `POD-09` approved), [TU-2 Phases A–D](../../experiments/tu-2/README.md) (`81b2499`), [TU-3](../../experiments/tu-3/TU-3_WORKSPACE_PICKER_REPORT.md) (`darwin` verified, `linux`/`win32` mocked).

Currently **4 open items** remain (plus deferred code maintenance Lot `P2-3` tracked in [ROADMAP.md](../../ROADMAP.md#2-open-technical-gates--deferred-maintenance)):

---

## 1. `TU-2` `D5` — Genuine OS PID Reuse & Cross-Platform Liveness (`G0-C`)

- **Status:** Open (`NOT_TESTED` for genuine kernel PID reuse).
- **What is verified:** Unit tests and synthetic `D5-2S` harness pass ([D5_PROCESS_IDENTITY_REPORT.md](../../experiments/tu-2/D5_PROCESS_IDENTITY_REPORT.md), [processIdentity.ts](../../src/server/runtime/processIdentity.ts)).
- **Remaining limits:**
  - `darwin` `ps -o lstart=` has 1-second resolution.
  - `linux` `/proc/<pid>/stat` field-22 parser is mocked-unit-tested only (not exercised against live processes in CI).
  - `win32` intentionally fails closed (`indeterminate_fail_closed`) until verified on Windows.
  - Genuine kernel PID reuse recycling test has not been executed.

## 2. `TU-4` — `ContextSnapshot` Retention & Cold-Archival Policy (`POD-12`, `ADR-07`)

- **Status:** Open (Not Run).
- **Scope:**
  1. Define configurable operational retention / `.jsonl.gz` cold-archival rules strictly for `ContextSnapshot`, `ContextRetrievalEvent`, and `idempotency_keys` — never touching permanent `TimelineEvent` (`milestone`/`normal`) or `MemoryRevision` history.
  2. Benchmark query latency and index size at realistic multi-year volumes (`1,000+` sessions / `10,000+` snapshots).
  3. Define restore/inspection semantics for offloaded snapshots.
- **Current safe default:** Non-destructive (no automatic pruning job enabled).

## 3. `ADR-05` — Numerical FTS5 Benchmark Threshold Ratification

- **Status:** Baseline recorded in M2; numerical pass/fail cutoffs pending PO/engineering ratification.
- **Recorded baseline (210-entry 7-theme corpus):** `recall@5 = 1.0`, `recall@10 = 1.0`, `duplicateDetection = 1.0`, `contradictionSurfacing = 1.0`, `FP = 0.0`, `P50 = 0.63 ms`, `P95 = 1.28 ms`, `paraphraseRecall = 0.50` (logged as V2.1 semantic baseline).
- **Decision needed:** Ratify explicit minimum/maximum numerical thresholds to formally close `ADR-05` and decide whether V2.1 requires optional semantic re-ranking behind `MemorySearchService`.

## 4. Context Construction & Compaction Audit (`KBG-21` / PR #51 Follow-Up)

- **Status:** Deferred (`2026-12-20`, PR `#51` review).
- **Context:** PR `#51` added `checkpointOverride` in `buildFlatContextSnapshotV2` so `session_start` includes inherited checkpoints in the 8,192-byte UTF-8 inline cap and Stage 4 `recentActions` trimming. Per the `KBG-21` invariant ([lot-2-token-mcp-v2.md](../history/v2.0.1/lot-2-token-mcp-v2.md)), Stage 4 does not slice `focusedTask.acceptanceCriteria`, `checkpoint.nextAction`, `decisions`, `blockers`, `objective`, or `currentState`.
- **Known edge case:** A single valid checkpoint combining max allowed lengths for `objective` (`2,000`) + `currentState` (`4,000`) + `nextAction` (`2,000`) can exceed `8,192` UTF-8 bytes together with the MCP envelope even after all other sections are stripped.
- **Audit scope:**
  1. Re-evaluate the full context assembly pipeline (`ContextAssembler` + `buildFlatContextSnapshotV2`) and section priority budget.
  2. Define deterministic compaction rules for oversized resume fields without losing critical instructions.
  3. Align `session_checkpoint` input size caps with the effective inline envelope budget.
