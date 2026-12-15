# TU-1 — Antigravity Host Trust Boundary Assessment Report

> **Date:** `2026-12-15`  
> **Baseline Commit:** `4b5f346` (`main`)  
> **Status:** **Empirical runtime probe completed (`2026-12-15`) on live Antigravity host (`antigravity-client v1.0.0`).** `["app"]` host-router isolation, host-injected `conversation_id`, and WebView `127.0.0.1` loopback `fetch` with `connectDomains` are **Confirmed experimentally**; `POD-09` is ready for PO sign-off.
> **Sources:**
>
> - Official Antigravity MCP App Development reference (`mcp-app-development` built-in skill)
> - Prior empirical `TU-2` Phase A IDE runtime report ([PHASE_A_RUNTIME_REPORT.md](../tu-2/PHASE_A_RUNTIME_REPORT.md))
> - V1 legacy audit ([V2_LEGACY_AUDIT.md](../../docs/legacy/V2_LEGACY_AUDIT.md))

---

## 1. Evidence Classification Rule

Per Gate **G0-A** in [M3_IMPLEMENTATION_PLAN.md](../../docs/milestones/M3_IMPLEMENTATION_PLAN.md), every host capability is explicitly labeled as one of:

- **Confirmed by official documentation**
- **Confirmed experimentally**
- **Assumed but unverified**
- **Unsupported / unavailable**

> **Security Rule:** Network reachability and client-declared UI metadata (`_meta.ui.visibility`) alone do **not** prove human origin or server-side authorization.

---

## 2. Capability Matrix (`TU-1` Items 1–6)

| #     | Capability / Question                                                                                        | Classification                                                                                                                                                                                                                             | Evidence & Engineering Consequence                                                                                                                                                                                                                                                                                                                                                                         |
| :---- | :----------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **App-only tools (`_meta.ui.visibility: ["app"]`) absent from model catalog and direct model calls blocked** | **Confirmed experimentally (`2026-12-15`)**                                                                                                                                                                                                | Live `tu1-probe` test on `antigravity-client v1.0.0`: `tu1_app_only_probe` (`visibility: ["app"]`) was hidden from the model catalog, and a direct model `tools/call` was rejected by the Antigravity host router (`tool tu1_app_only_probe is not enabled for server tu1-probe_tu1-probe`) with zero calls reaching the server (`tu1-probe.jsonl`).                                                       |
| **2** | **Trustworthy server-side caller attribution or host-mediated human confirmation / elicitation**             | **Elicitation advertised; `stdio` still has no per-caller identity**                                                                                                                                                                       | `initialize` advertises `elicitation: { form: {}, url: {} }` and `tools/call` includes `_meta["antigravity.google/conversation_id"]` / `root_conversation_id`, but `StdioServerTransport` still carries no cryptographic per-caller proof. Therefore, `["app"]` host-router isolation + explicit human UI confirmation (or dedicated localhost IPC) must be paired with `AuthorizationService` invariants. |
| **3** | **Host-attested session / conversation identity via `_meta` or `getHostContext()`**                          | **`tools/call` `_meta`:** **Confirmed experimentally (`2026-12-15`)** (`antigravity.google/conversation_id`).<br>**`getHostContext()`:** **Unsupported / unavailable.**                                                                    | Live `tu1-probe` `tools/call` logs show the host injects `_meta["antigravity.google/conversation_id"]`, `root_conversation_id`, and `artifacts_dir` on model `tools/call`. `getHostContext()` remains UI-display only.                                                                                                                                                                                     |
| **4** | **Loopback IPC (`127.0.0.1`) reachability from UI WebView & out-of-band secret delivery**                    | **Loopback `fetch` + `connectDomains`:** **Confirmed experimentally (`2026-12-15`).**<br>**Out-of-band secret delivery:** **Unnecessary if `["app"]` host isolation is used, or requires human-entered/out-of-band token if IPC is used.** | Live `tu1-probe` WebView executed `OPTIONS /ping` and `POST /ping` to `http://127.0.0.1:52890` with `_meta.ui.csp.connectDomains: ["http://127.0.0.1:52890"]`. Observed iframe `Origin`: `https://<id>.scf.usercontent.goog` (per-view origin, not `127.0.0.1`).                                                                                                                                           |
| **5** | **`notifications/resources/updated` delivery for live UI updates**                                           | **Assumed but unverified**                                                                                                                                                                                                                 | Official docs document host-to-app notifications (`ontoolinput`, `ontoolresult`, `ontoolcancelled`, `onhostcontextchanged`) and do not document forwarding MCP `notifications/resources/updated` to the WebView iframe. Live UI synchronization must not depend on it (plan for `projectRevision` polling / focus refresh).                                                                                |
| **6** | **`ui/message(target: "new")` reliably returning `conversationId` across UI modes**                          | **`aux_pane` / `inline` mode:** Confirmed by official documentation (runtime verification pending).<br>**`global` sidebar mode:** **Unsupported / unavailable.**                                                                           | Official docs confirm `app.sendMessage()` with `_meta: {"com.google.antigravity/message": {"target": "new"}}` starts a background conversation in the same project and returns `conversationId` in the same `_meta` key, **but explicitly state**: _"A global view has no conversation, so `message` and `updateModelContext` are absent there."_                                                          |

---

## 3. Resulting Gate G0-B (`POD-09`) Security Posture for Milestone M3

Because **no trustworthy human authorization channel** (neither experimentally proven host-router isolation nor an out-of-band authenticated localhost IPC secret delivery path) has been established:

1. **`POD-09` remains `Pending PO decision` (blocked on disposable host runtime probe) for enabling privileged human operations.**
2. **Fail-Closed M3 Enforcement (Unconditional):**
   - `AuthorizationService` MUST enforce all server-side domain guards unconditionally on every mutating service call (never trusting caller-supplied `actorType`, role, permission, or `_meta.ui.visibility`).
   - Model-accessible paths MUST unconditionally deny:
     - approval, rejection, or deprecation of governed memory or `approved` entries;
     - approval of an `ExecutionRun`;
     - transitioning a `Task` into a `done`-role column;
     - hard-deleting protected entities;
     - shell execution (`actionRunner`) or project/workflow administration.
   - **Privileged human operations remain disabled/blocked over untrusted channels in M3** until a disposable Antigravity host probe empirically validates either (a) host-enforced isolation **together with** trusted human confirmation of each specific privileged action, or (b) a full out-of-band authenticated localhost IPC channel meeting the architecture requirements, and `POD-09` is formally approved. Host isolation alone proves only that model calls are blocked; it does not prove that a person authorized the action, so it is never sufficient on its own.
3. **Zero Impact on Non-Privileged M3 Workstreams:**
   - Schema & storage (PR M3-1), session lifecycle & D5-backed recovery (PR M3-2), context transparency (PR M3-3), freshness & read-only `GitService` (PR M3-4), and fail-closed `AuthorizationService` (PR M3-4) proceed cleanly without enabling any unverified privileged channel.
