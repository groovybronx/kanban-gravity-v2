# TU-1 Runtime Probe Protocol (Antigravity Disposable Host)

> **Purpose:** Empirically verify the remaining `Assumed but unverified` capabilities in [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](./TU-1_HOST_TRUST_BOUNDARY_REPORT.md) (Items 1, 4, and 5) so **`POD-09`** can be finalized and **M5** can proceed safely.

---

## 1. Disposable Plugin Setup

1. Create a temporary plugin directory outside the repository:

   ```bash
   mkdir -p ~/.gemini/config/plugins/tu1-probe
   ```

2. Create `~/.gemini/config/plugins/tu1-probe/plugin.json`:

   ```json
   {
     "name": "tu1-probe",
     "description": "Temporary TU-1 host trust-boundary probe (remove after test)"
   }
   ```

3. Create `~/.gemini/config/plugins/tu1-probe/mcp_config.json` (replace `<REPO_ROOT>` with your local repo path):

   ```json
   {
     "mcpServers": {
       "tu1-probe": {
         "command": "node",
         "args": ["<REPO_ROOT>/experiments/tu-1/tu1_probe_server.mjs"],
         "env": {
           "TU1_LOG_FILE": "/tmp/tu1-probe.jsonl"
         }
       }
     }
   }
   ```

4. Reload/open a disposable Antigravity session and enable the `tu1-probe` plugin.

---

## 2. Checks to Execute & Record

| Probe                                                               | Action                                                                                                                                                       | Expected Observation to Record in `/tmp/tu1-probe.jsonl` & UI                                                                                                         |
| :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P1 (`["app"]` catalog hiding)**                                   | Inspect the model's available tool list from `tu1-probe`.                                                                                                    | `tu1_open_probe` and `tu1_emit_resource_updated` are visible; `tu1_app_only_probe` is hidden from the model catalog.                                                  |
| **P2 (Direct model `tools/call` to `["app"]` tool)**                | Ask the model (or test harness) to invoke `tu1_app_only_probe` directly, and compare with clicking **2. Call App-Only Tool** inside the WebView UI.          | Check `/tmp/tu1-probe.jsonl` for `tools_call` with `toolName: "tu1_app_only_probe"` — verify whether the host router blocks model calls while allowing WebView calls. |
| **P3 (Loopback `127.0.0.1` fetch + `_meta.ui.csp.connectDomains`)** | Open **TU-1 Probe** in the side pane (`tu1_open_probe` or `+` menu) and observe automatic `[FETCH_OK]` / `[FETCH_ERROR]` + click **1. Test Loopback Fetch**. | Record whether `fetch("http://127.0.0.1:<port>/ping")` succeeds and record the exact `observedOrigin` logged by `tu1_probe_server.mjs`.                               |
| **P4 (`notifications/resources/updated`)**                          | While **TU-1 Probe** is open, call `tu1_emit_resource_updated`.                                                                                              | Record whether `[HOST_NOTIFICATION] notifications/resources/updated` appears in the WebView log.                                                                      |

---

## 3. Cleanup After Probe

```bash
rm -rf ~/.gemini/config/plugins/tu1-probe /tmp/tu1-probe.jsonl
```

Update [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](./TU-1_HOST_TRUST_BOUNDARY_REPORT.md), [V2_PRODUCT_OWNER_DECISIONS.md](../../docs/governance/V2_PRODUCT_OWNER_DECISIONS.md) (`POD-09`), and [ROADMAP.md](../../ROADMAP.md) with the observed results before starting M5.
