# TU-2 — Phase A-Runtime: Targeted Execution Report (`R1`–`R3`)

**Execution Date:** `2026-12-12` *(translated from French to English during `chore/docs-reorg`)*  
**OS:** macOS `27.2` (Build `26B123`, `arm64`)  
**Tested Surface:** **Antigravity IDE** (`2.10.0`, `/Applications/Antigravity IDE.app`)  
**Diagnostic Server:** Disposable `stdio` MCP server (`tu2-diag-mcp`, no personal data)  
**Config Restoration:** `~/.gemini/config/mcp_config.json` backed up before testing (`0o600`, SHA-256 `75495922f5aa...`), checked for concurrent edits, and restored identically (`hash_match: True`, `mode: 0o600`).

---

## 1. R1 — Multi-Window & Multi-Surface Topology

- **Procedure Executed:**
  1. Temporarily registered `tu2-diag` in `mcp_config.json`.
  2. Opened IDE Window 1 on the project workspace and called `tu2_diag_ping` (`ide-win-1`).
  3. Opened IDE Window 2 on the same workspace and called `tu2_diag_ping` (`ide-win-2-check`).
  4. Inspected OS process tree (`ps`) and diagnostic server logs.
- **Observed Facts:**
  - **Two distinct `tu2-diag` processes** were launched under `Antigravity IDE.app` (`67488`), each under its own `Helper (Plugin)` and `agy` process:
    - Window 1: `67488` (Electron) → `67532` (`Helper (Plugin)`) → `67535` (`agy`, started `21:27:40`) → `67730` (`tu2-diag`, `instance_id: 4421a2d6`, started `20:27:41 UTC`).
    - Window 2: `67488` (Electron) → `67981` (`Helper (Plugin)`) → `67983` (`agy`, started `21:29:31`) → `68019` (`tu2-diag`, `instance_id: 4c14b663`, started `20:29:32 UTC`).
  - **Observed tool-call routing:**
    - `ide-win-1` (`20:28:52 UTC`, `call_count: 1`) → `67730` (`4421a2d6`).
    - `ide-win-2` (`20:28:57 UTC`, `call_count: 2`, prior to `68019` start) → `67730` (`4421a2d6`).
    - `ide-win-2-check` (`20:31:16 UTC`, `call_count: 3`, from Window 2 while `68019` was live) → **`67730` (`4421a2d6`)**.
  - *(Passive collateral observation: `Antigravity.app` `2.40.0`, running in the background via `language_server` PID `55442`, also spawned instance `68081` (`71d0e17a`) at `20:30:04 UTC`.)*
- **Conclusion:** **CONFIRMED** for distinct per-window MCP processes; **INCONCLUSIVE** for effective routing isolation (all calls — including `ide-win-2-check` — hit `67730`).
- **Limits:** Internal routing between IDE windows and `agy` processes (`67535` vs `67983`) was not instrumented. Multi-window `Antigravity.app` (`2.40.0`) was not directly tested.

---

## 2. R2 — MCP Initialization & `roots`

- **Procedure Executed:** Logged `initialize` on startup and sent `roots/list` immediately after `notifications/initialized`.
- **Observed Facts:**
  - Across all **3 startups** (`4421a2d6`, `4c14b663`, `71d0e17a`), `initialize` was identical:
    - `protocolVersion`: `"2025-11-25"`
    - `clientInfo`: `{"name": "antigravity-client", "version": "v1.0.0"}`
    - `capabilities`: `extensions` (`com.google.antigravity/ui` with `entrypoints: ["aux_pane", "global", "file"]`, `tabKeys: ["resourceUri"]`; `io.modelcontextprotocol/ui` with `mimeTypes: ["text/html;profile=mcp-app"]`) and `elicitation: {"form": {}, "url": {}}`.
    - **Absent:** no `_meta`, no `windowId`, no `conversationId`/`sessionId`, no `roots` capability.
  - `roots/list` returned JSON-RPC error `{"code": -31001, "message": "client does not support roots"}` on all 3 instances.
- **Conclusion:** **CONFIRMED** — `antigravity-client v1.0.0` sends no window ID, session/conversation ID, or `roots` capability during `initialize`.

---

## 3. R3 — Clean Window Close

- **Procedure Executed:** With both IDE windows active (`67730` and `68019`), cleanly closed Window 2, checked logs and `ps`, then called `tu2_diag_ping` (`ide-win-1-after-close`) from Window 1.
- **Observed Facts:**
  - **Zero `stdin_eof`, `signal_received` (`SIGTERM`/`SIGINT`/`SIGHUP`), or `exit` events** recorded for either `68019` or `67730`.
  - Both process subtrees remained alive (state `S`) in `ps` immediately after closing Window 2.
  - `ide-win-1-after-close` (`20:33:25 UTC`, `call_count: 4`) succeeded on `67730` (`4421a2d6`).
- **Conclusion:** **CONFIRMED** — Closing an IDE window does not trigger immediate `stdin` EOF or `SIGTERM` on its MCP child server; the sibling window remains unaffected.
- **Limits:** Checked immediately after close; delayed shutdown (after a grace period or full Electron quit) remains possible.

---

## 4. Overall Synthesis (`R1`–`R3`)

1. **Genuine multi-process concurrency:** Antigravity IDE (`2.10.0`) launches separate `Helper (Plugin) → agy → MCP` subtrees per window, and `Antigravity.app` (`2.40.0`) can spawn its own `language_server → MCP` instance concurrently on the same global config.
2. **Fields absent from captured `initialize` payloads:** No `roots`, `_meta`, `windowId`, or `conversationId` in `initialize`. Lease design must never rely on them or on immediate `stdin` EOF on window close.
3. **Lease architecture implications:** Must support concurrent server processes (atomic locking, unique per-process `serverInstanceId`, PID + OS start identity, active heartbeat + TTL + OS liveness check).
4. **Remaining uncertainties (for Phase D / follow-up):** Why `ide-win-2-check` routed to `67730` instead of `68019`; whether `68019` eventually shuts down after a grace period or Electron exit; brutal host crash (`R4`, out of scope).
