# PR 45 — Qodo Review Remediation Walkthrough

- **Task:** PR 45 Qodo remediation
- **Branch:** `feat/kbg-35-agent-plugin-bridge`
- **Plan:** [PR45_QODO_REMEDIATION_PLAN.md](./PR45_QODO_REMEDIATION_PLAN.md)
- **Date:** `2026-12-18`

## Changes

- Workspace matching now raises `ValidationError` when multiple projects claim the same normalized path. `project_list` no longer chooses the first project when several are active and the host workspace cannot be matched.
- Removed the shared `.active-workspace.json` hint. MCP workspace discovery now uses client roots then server cwd; failed roots requests retry, and in-flight responses are serialized and generation-checked.
- Hooks scope task instructions and checkpoints to the active task associated with the conversation. `SessionStart` shows at most three instructions and only marks those as delivered; `PreInvocation` surfaces the rest without a ten-item cap. Review state uses per-project timestamp and ID cursors seeded at `SessionStart`.
- Persisted checkpoint, instruction, and memory text is emitted as JSON inside an explicitly untrusted data block, separate from hook directives.
- The Stop hook compares run activity against its latest checkpoint and prompts again after later activity.
- The hook CLI checks Node support before loading handlers. SQLite is loaded lazily inside the DB opener, so esbuild cannot hoist `node:sqlite` ahead of the version guard. Missing `PLUGIN_DATA` emits `{}` and a stderr diagnostic.
- Updated [V2_TARGET_ARCHITECTURE.md](../specs/V2_TARGET_ARCHITECTURE.md) and added regression coverage in `tests/mcp/kbg35AgentPluginBridge.test.ts`.

## Verification

| Check | Result |
| :--- | :--- |
| `npm run typecheck` | Pass |
| `npm run lint` | Pass |
| `npm run lint:md` | Pass, 0 issues |
| `npm test` | Pass, 36 files / 201 tests |
| `npm run build` | Pass; hook bundle contains no top-level `node:sqlite` import |
| `npm run validate:plugin` | Pass, strict validation |

Antigravity's [plugin build documentation](https://antigravity.google/docs/build-plugins/) documents `PLUGIN_DATA` for plugin hook commands. No live Antigravity session was available for an end-to-end hook invocation, so that host integration was not independently exercised here.
