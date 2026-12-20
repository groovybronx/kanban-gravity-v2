# V2.0 — Agent Cognitive Guide & Documentation Alignment

> **Release:** `v2.0.0` | **Date:** `2026-12-16` | **PR:** `#33` (`714466c`, tag `v2.0.0`)
> **Status:** Delivered (plan only — no separate walkthrough was recorded) | **Index:** [TIMELINE.md](../TIMELINE.md)

## Plan

> **Document Status:** Active Plan (`2026-12-16`)  
> **Scope:** Plugin Cognitive Layer (`plugin/rules/AGENTS.md`, `plugin/skills/kanban-gravity-v2/SKILL.md`) + Product/Roadmap Sync (`PRD.md`, `ROADMAP.md`)  
> **Authoritative References:** [PRD.md](../../../PRD.md) · [V2_TARGET_ARCHITECTURE.md](../../specs/architecture.md) · [V2_MEMORY_SPEC.md](../../specs/memory-engine.md) · [ContextAssembler.ts](../../../src/server/services/ContextAssembler.ts)

---

### 1. Problem Statement & Root Cause

During V2.0 engineering (`M1`–`M6`), the product vision, human–agent operating contract, and bounded context assembly mechanics were thoroughly specified in the development repository ([PRD.md](../../../PRD.md), [docs/specs/](../../specs/)) and implemented in `src/server/services/`.

However, an AI agent consuming the installed Antigravity plugin **never sees the development repository's `PRD.md` or `docs/specs/`**. It only receives the files packaged inside `plugin/`:

- [plugin/rules/AGENTS.md](../../../plugin/rules/AGENTS.md) — always-on system rules (previously 28 lines of defensive constraints without explaining the product purpose or context feedback loop).
- [plugin/skills/kanban-gravity-v2/SKILL.md](../../../plugin/skills/kanban-gravity-v2/SKILL.md) — on-demand skill (previously 48 lines containing 5 isolated mini-playbooks).
- [plugin/skills/kanban-gravity-v2/references/mcp-tools.md](../../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md) — parameter reference table for the 25 model tools and 7 themes.

**Impact:** Agents saw _what_ tools existed and _what_ was forbidden, but lacked a clear mental model of **why** the plugin exists, **how** `ContextAssembler` builds and prioritizes a `ContextSnapshot`, **where** each kind of information belongs, and **how** their writes compound value across future sessions.

---

### 2. Objectives & Non-Goals

#### Objectives

1. **Transmit the Core Mental Model:** Clearly explain the compounding feedback loop — Kanban Gravity V2 is a shared, local-first project memory and continuity engine where today's structured writes (`Task`, `Memory`, `SessionCheckpoint`) become tomorrow's token-bounded `ContextSnapshot`.
2. **Expose the Real Context Assembly Contract:** Document the exact deterministic priority order implemented in [ContextAssembler.ts](../../../src/server/services/ContextAssembler.ts) (`project_instructions` → `session_checkpoint` + `freshness` → `focused_task` → `approved`/`verified` `project_memory` → `active_tasks`, plus `availableCounts` for on-demand drill-down).
3. **Provide an Unambiguous Entity Decision Matrix:** Eliminate guesswork between `Idea`, `Task`, `Memory` (5 governed themes vs. 2 operational themes), `SessionCheckpoint`, `TimelineEvent`, and `Conversation`.
4. **Replace Fragmented Snippets with an End-to-End Execution Cycle:** Guide the agent through _Orient & Triage Freshness → Execute & Link Evidence → Compound Project Memory → Clean Handoff_, including explicit anti-patterns.
5. **Keep Repository Docs Synchronized:** Align [PRD.md](../../../PRD.md) and [ROADMAP.md](../../../ROADMAP.md) with this cognitive contract.

#### Explicit Non-Goals (Deferred / Out of Scope for This Change)

- **No Server / UI Code Changes:** The 37-tool MCP surface, `ContextAssembler`, and `AuthorizationService` remain unchanged.
- **No Lifecycle Hooks (`plugin/hooks.json`) Yet:** Deterministic lifecycle hooks (e.g., `SessionStart` workspace detection or `Stop` unclosed-session guard) are explicitly deferred until the cognitive guide is validated in real sessions. Adding hooks on top of an unclear cognitive model would only enforce noisy tool calls.

---

### 3. Deliverable Breakdown

| Target File | Role | Planned Changes |
| :--- | :--- | :--- |
| [docs/history/V2.0_BASELINE.md](../TIMELINE.md) | Milestone Plan | Record problem statement, cognitive architecture, deliverable map, and verification gates. |
| [plugin/rules/AGENTS.md](../../../plugin/rules/AGENTS.md) | Always-On Plugin Rules (`< 24 KB`, no frontmatter) | Concise (~50–65 lines) cognitive contract: 3-sentence mental model & compounding loop, clear activation vs. skip criteria, 3-phase execution loop (`Orient → Execute & Compound → Hand Off`), single stage authority, and non-negotiable HITL boundaries. |
| [plugin/skills/kanban-gravity-v2/SKILL.md](../../../plugin/skills/kanban-gravity-v2/SKILL.md) | On-Demand Agent Guide (YAML frontmatter + `./references/mcp-tools.md` link) | Full operational guide covering: (1) Purpose & `ContextAssembler` Priority Model, (2) Entity Decision Matrix ("Where Does This Belong?"), (3) End-to-End Autonomous Execution Cycle (`fresh` vs. `stale` handling, evidence linking, 7-theme memory compounding, clean handoff), (4) Explicit Anti-Patterns, and (5) Tool Reference pointer. |
| [PRD.md](../../../PRD.md) | Product Source of Truth | Sync §2.2 / §3.6 to explicitly document the shipped Agent Cognitive Layer (`plugin/rules/AGENTS.md` + `plugin/skills/kanban-gravity-v2/SKILL.md`) and its alignment with `ContextAssembler`'s priority contract. |
| [ROADMAP.md](../../../ROADMAP.md) | Execution Tracker | Record this documentation & cognitive alignment workstream under §3 (V2.0 Maintenance / Hardening) with a relative link to this plan. |

---

### 4. Constraints & Packaging Invariants

Verified against [tests/mcp/pluginPackagingAudit.test.ts](../../../tests/mcp/pluginPackagingAudit.test.ts) and [PRD.md §8.2](../../../PRD.md):

1. `plugin/rules/AGENTS.md` must stay well under `24,000` bytes (target `< 4,500` bytes for low always-on token overhead), must **not** start with YAML frontmatter (`---`), must reference `session_start` and `instruction_acknowledge`, and must never mention legacy V1 tool names (`kanban_move_card`, `kanban_create_card`).
2. `plugin/skills/kanban-gravity-v2/SKILL.md` must start with `---\nname: kanban-gravity-v2\n` and link to `./references/mcp-tools.md`.
3. Every behavioral rule must match the real server implementation (`WorkflowColumn.role` single authority, `done` human-only, `approved` memory never overwritten by agents, `12` `["app"]`-only UI tools never called by models).
4. All generated plugin docs and repository docs use **English** and **project-relative links**.

---

### 5. Verification Plan

After completing the edits on branch `docs/agent-cognitive-guide`:

1. Run `npx vitest run tests/mcp/pluginPackagingAudit.test.ts` — verify all packaging and plugin rule/skill assertions pass.
2. Run `npm run validate:plugin` — verify `agy plugin validate --strict ./plugin` passes with zero warnings/errors.
3. Verify all relative markdown links across modified files resolve to existing paths.
4. _(Optional, after user review)_ Re-install the local plugin (`npm run install:plugin`) so the updated `AGENTS.md` and `SKILL.md` are active in live Antigravity sessions, then open a PR to `main`.
