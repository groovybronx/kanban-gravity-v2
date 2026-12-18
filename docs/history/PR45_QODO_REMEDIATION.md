# PR 45 — Qodo Review Remediation

> Consolidated plan and walkthrough for the Qodo review remediation of PR #45. Each section below is the unmodified content of the original document (headings demoted one level); original file names are given for traceability.

## Contents

- PR 45 — Qodo Review Remediation Plan (`PR45_QODO_REMEDIATION.md`)
- PR 45 — Qodo Review Remediation Walkthrough (`PR45_QODO_REMEDIATION.md`)

---

<!-- Merged from docs/history/PR45_QODO_REMEDIATION.md -->

## PR 45 — Qodo Review Remediation Plan

- **Task:** PR 45 Qodo remediation
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Status:** Approved; implementation completed
- **Source:** Open Qodo review threads on [PR #45](https://github.com/groovybronx/kanban-gravity-v2/pull/45)

### Objective

Correct the confirmed correctness, reliability, and trust-boundary defects reported by Qodo in PR 45. Preserve strict workspace matching, the 25 model + 12 UI MCP tool split, fail-closed authorization, and the documented hook fail-open behavior.

### Verified Findings and Planned Changes

1. **Workspace matching ambiguity:** `findExactWorkspaceMatch()` retains only the first active project sharing a normalized path. Return an explicit ambiguity outcome and propagate it through MCP resolution; hooks should avoid selecting an arbitrary project.
2. **Stale/cross-client workspace hint:** The shared hint file has no consumer identity or useful expiry, is not invalidated when there is no candidate workspace, and can affect another MCP client. Remove it as automatic project-selection authority unless a verifiable connection identity is available; invalidate stale hints and cover workspace absence.
3. **Roots refresh races and failures:** `refreshRoots()` can accept out-of-order results and marks failed requests clean. Guard results by generation and leave failures retryable.
4. **Hook notification delivery:** Task-scoped instructions are project-wide; instructions beyond displayed entries can be marked seen; first PreInvocation can skip reviews since SessionStart; review bursts beyond five can be lost; and switching projects reuses the wrong conversation watermark. Scope instructions to the bound task where possible, track only delivered IDs, and use stable per-project cursors that advance through delivered notices.
5. **Stop checkpoint freshness:** Any historical run checkpoint suppresses the reminder even if meaningful activity happened afterward. Compare latest checkpoint time with subsequent run activity.
6. **Persisted text trust boundary:** Checkpoint text, instruction snippets, memory titles, and other persisted/model-controlled text are interpolated into a system message. Clearly delimit as untrusted data and keep operational directives separate.
7. **Old Node fail-open behavior:** The CLI statically imports the `node:sqlite` dependency before its version guard. Dynamically import hook handlers only after the supported-version check and keep failures fail-open.
8. **Hook data-directory observability:** The current Antigravity plugin hook runtime exports `PLUGIN_DATA`; retain that supported contract and emit a concise stderr diagnostic if the environment is unavailable.

### Scope and Alignment

These are defect corrections within the already implemented KBG-35 bridge; they do not add MCP tools or expand product scope. Preserve the existing hook behaviors and documented trust boundaries. Update `docs/specs/V2_TARGET_ARCHITECTURE.md` only where actual behavior changes require it, plus the relevant milestone walkthrough and tests.

### Files Expected to Change

- `src/server/services/workspaceMatcher.ts`
- `src/server/services/ProjectService.ts`
- `src/server/mcp/toolHelpers.ts`
- `src/server/mcp/createMcpServer.ts`
- `src/server/hooks/hookHandlers.ts`
- `src/server/hooks/cli.ts`
- `plugin/hooks.json` if the supported hook schema permits explicit data-directory expansion
- Relevant tests under `tests/`
- `docs/specs/V2_TARGET_ARCHITECTURE.md` if warranted and this plan's walkthrough

### Verification

- Add regression coverage for each corrected behavior, including duplicate workspace paths, roots response races/retries, instruction visibility and pagination, memory review cursor handling, project switches, post-checkpoint activity, untrusted text delimiting, and old-Node import ordering.
- Run `npm run typecheck`, `npm run lint`, `npm run lint:md`, `npm run test:fast`, `npm run build`, and `npm run validate:plugin`.
- Report any hook environment assumption that cannot be confirmed against a real Antigravity run; do not claim it was validated without that run.

### Approval Gate

No implementation edits until this plan is approved.

---

<!-- Merged from docs/history/PR45_QODO_REMEDIATION.md -->

## PR 45 — Qodo Review Remediation Walkthrough

- **Task:** PR 45 Qodo remediation
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Plan:** [PR45_QODO_REMEDIATION.md](./PR45_QODO_REMEDIATION.md)
- **Date:** `2026-12-18`

### Changes

- Workspace matching now raises `ValidationError` when multiple projects claim the same normalized path. `project_list` no longer chooses the first project when several are active and the host workspace cannot be matched.
- Removed the shared `.active-workspace.json` hint. MCP workspace discovery now uses client roots then server cwd; failed roots requests retry, and in-flight responses are serialized and generation-checked.
- Hooks scope task instructions and checkpoints to the active task associated with the conversation. `SessionStart` shows at most three instructions and only marks those as delivered; `PreInvocation` surfaces the rest without a ten-item cap. Review state uses per-project timestamp and ID cursors seeded at `SessionStart`.
- Persisted checkpoint, instruction, and memory text is emitted as JSON inside an explicitly untrusted data block, separate from hook directives.
- The Stop hook compares run activity against its latest checkpoint and prompts again after later activity.
- The hook CLI checks Node support before loading handlers. SQLite is loaded lazily inside the DB opener, so esbuild cannot hoist `node:sqlite` ahead of the version guard. Missing `PLUGIN_DATA` emits `{}` and a stderr diagnostic.
- Updated [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) and added regression coverage in `tests/mcp/kbg35AgentPluginBridge.test.ts`.

### Verification

| Check | Result |
| :--- | :--- |
| `npm run typecheck` | Pass |
| `npm run lint` | Pass |
| `npm run lint:md` | Pass, 0 issues |
| `npm test` | Pass, 36 files / 201 tests |
| `npm run build` | Pass; hook bundle contains no top-level `node:sqlite` import |
| `npm run validate:plugin` | Pass, strict validation |

Antigravity's [plugin build documentation](https://antigravity.google/docs/build-plugins/) documents `PLUGIN_DATA` for plugin hook commands. No live Antigravity session was available for an end-to-end hook invocation, so that host integration was not independently exercised here.
