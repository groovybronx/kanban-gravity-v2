# PR 45 — Qodo Review Remediation Plan

- **Task:** PR 45 Qodo remediation
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Status:** Approved; implementation completed
- **Source:** Open Qodo review threads on [PR #45](https://github.com/groovybronx/kanban-gravity-v2/pull/45)

## Objective

Correct the confirmed correctness, reliability, and trust-boundary defects reported by Qodo in PR 45. Preserve strict workspace matching, the 25 model + 12 UI MCP tool split, fail-closed authorization, and the documented hook fail-open behavior.

## Verified Findings and Planned Changes

1. **Workspace matching ambiguity:** `findExactWorkspaceMatch()` retains only the first active project sharing a normalized path. Return an explicit ambiguity outcome and propagate it through MCP resolution; hooks should avoid selecting an arbitrary project.
2. **Stale/cross-client workspace hint:** The shared hint file has no consumer identity or useful expiry, is not invalidated when there is no candidate workspace, and can affect another MCP client. Remove it as automatic project-selection authority unless a verifiable connection identity is available; invalidate stale hints and cover workspace absence.
3. **Roots refresh races and failures:** `refreshRoots()` can accept out-of-order results and marks failed requests clean. Guard results by generation and leave failures retryable.
4. **Hook notification delivery:** Task-scoped instructions are project-wide; instructions beyond displayed entries can be marked seen; first PreInvocation can skip reviews since SessionStart; review bursts beyond five can be lost; and switching projects reuses the wrong conversation watermark. Scope instructions to the bound task where possible, track only delivered IDs, and use stable per-project cursors that advance through delivered notices.
5. **Stop checkpoint freshness:** Any historical run checkpoint suppresses the reminder even if meaningful activity happened afterward. Compare latest checkpoint time with subsequent run activity.
6. **Persisted text trust boundary:** Checkpoint text, instruction snippets, memory titles, and other persisted/model-controlled text are interpolated into a system message. Clearly delimit as untrusted data and keep operational directives separate.
7. **Old Node fail-open behavior:** The CLI statically imports the `node:sqlite` dependency before its version guard. Dynamically import hook handlers only after the supported-version check and keep failures fail-open.
8. **Hook data-directory observability:** The current Antigravity plugin hook runtime exports `PLUGIN_DATA`; retain that supported contract and emit a concise stderr diagnostic if the environment is unavailable.

## Scope and Alignment

These are defect corrections within the already implemented KBG-35 bridge; they do not add MCP tools or expand product scope. Preserve the existing hook behaviors and documented trust boundaries. Update `docs/specs/V2_TARGET_ARCHITECTURE.md` only where actual behavior changes require it, plus the relevant milestone walkthrough and tests.

## Files Expected to Change

- `src/server/services/workspaceMatcher.ts`
- `src/server/services/ProjectService.ts`
- `src/server/mcp/toolHelpers.ts`
- `src/server/mcp/createMcpServer.ts`
- `src/server/hooks/hookHandlers.ts`
- `src/server/hooks/cli.ts`
- `plugin/hooks.json` if the supported hook schema permits explicit data-directory expansion
- Relevant tests under `tests/`
- `docs/specs/V2_TARGET_ARCHITECTURE.md` if warranted and this plan's walkthrough

## Verification

- Add regression coverage for each corrected behavior, including duplicate workspace paths, roots response races/retries, instruction visibility and pagination, memory review cursor handling, project switches, post-checkpoint activity, untrusted text delimiting, and old-Node import ordering.
- Run `npm run typecheck`, `npm run lint`, `npm run lint:md`, `npm run test:fast`, `npm run build`, and `npm run validate:plugin`.
- Report any hook environment assumption that cannot be confirmed against a real Antigravity run; do not claim it was validated without that run.

## Approval Gate

No implementation edits until this plan is approved.
