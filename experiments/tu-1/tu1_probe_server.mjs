#!/usr/bin/env node
/**
 * TU-1 Disposable Antigravity Host Trust Boundary Probe Server.
 *
 * Zero-dependency Node.js (>=22) MCP stdio + localhost loopback HTTP probe.
 * Logs all incoming MCP JSON-RPC calls (including whether `tu1_app_only_probe`
 * is ever reached over stdio) and all HTTP loopback requests (including exact
 * `Origin` and `Host` headers) to stderr and an optional log file.
 */
import http from "node:http";
import readline from "node:readline";
import { appendFileSync } from "node:fs";

const LOG_FILE = process.env.TU1_LOG_FILE || "";
const APP_URI = "ui://tu1/probe.html";

function logEvent(kind, data) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    kind,
    data,
  });
  process.stderr.write(`[TU-1] ${line}\n`);
  if (LOG_FILE) {
    try {
      appendFileSync(LOG_FILE, `${line}\n`, "utf8");
    } catch {
      // ignore logging error in disposable probe
    }
  }
}

let httpPort = 0;

function startLoopbackServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const origin = req.headers.origin ?? null;
      const host = req.headers.host ?? null;
      logEvent("http_request", {
        method: req.method,
        url: req.url,
        origin,
        host,
      });

      const corsHeaders = {
        "Access-Control-Allow-Origin": origin || "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Content-Type": "application/json",
      };

      if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }

      res.writeHead(200, corsHeaders);
      res.end(
        JSON.stringify({
          ok: true,
          observedOrigin: origin,
          observedHost: host,
          url: req.url,
          pid: process.pid,
        }),
      );
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      httpPort = typeof addr === "object" && addr !== null ? addr.port : 0;
      logEvent("http_listening", { port: httpPort });
      resolve(server);
    });
  });
}

function buildProbeHtml(port) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>TU-1 Host Probe</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 12px; color: #e2e8f0; background: #0f172a; }
    button { margin: 4px 4px 4px 0; padding: 6px 10px; cursor: pointer; }
    pre { background: #1e293b; padding: 10px; border-radius: 6px; overflow: auto; font-size: 12px; }
  </style>
</head>
<body>
  <h3>TU-1 Antigravity Host Probe (port=${port})</h3>
  <div>
    <button id="btn-fetch">1. Test Loopback Fetch</button>
    <button id="btn-app-tool">2. Call App-Only Tool</button>
    <button id="btn-host-ctx">3. Inspect Host Context</button>
  </div>
  <pre id="log">Initializing...\n</pre>
  <script>
    const logEl = document.getElementById("log");
    function append(msg, obj) {
      const line = obj !== undefined ? msg + " " + JSON.stringify(obj) : msg;
      logEl.textContent += line + "\\n";
    }

    let nextId = 1;
    const pending = new Map();
    function rpcCall(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
      });
    }

    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || msg.jsonrpc !== "2.0") return;
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(msg.error);
        else resolve(msg.result);
      } else if (msg.method) {
        append("[HOST_NOTIFICATION] " + msg.method, msg.params);
      }
    });

    async function runFetchProbe() {
      try {
        const res = await fetch("http://127.0.0.1:${port}/ping", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ probe: "tu1" }),
        });
        const data = await res.json();
        append("[FETCH_OK]", data);
      } catch (err) {
        append("[FETCH_ERROR]", { message: String(err) });
      }
    }

    async function runAppToolProbe() {
      try {
        const res = await rpcCall("tools/call", {
          name: "tu1_app_only_probe",
          arguments: { source: "webview" },
        });
        append("[APP_TOOL_OK]", res);
      } catch (err) {
        append("[APP_TOOL_ERROR]", err);
      }
    }

    async function init() {
      append("window.location.origin =", window.location.origin);
      try {
        const initRes = await rpcCall("ui/initialize", {
          appInfo: { name: "tu1-probe", version: "0.1.0" },
          appCapabilities: {},
          protocolVersion: "2026-01-26",
        });
        append("[UI_INITIALIZE_OK]", initRes);
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
      } catch (err) {
        append("[UI_INITIALIZE_ERROR]", err);
      }
      await runFetchProbe();
    }

    document.getElementById("btn-fetch").addEventListener("click", runFetchProbe);
    document.getElementById("btn-app-tool").addEventListener("click", runAppToolProbe);
    document.getElementById("btn-host-ctx").addEventListener("click", () => {
      append("origin=" + window.location.origin);
    });

    init();
  </script>
</body>
</html>`;
}

function sendJsonRpc(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  sendJsonRpc({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  sendJsonRpc({ jsonrpc: "2.0", id, error: { code, message } });
}

async function main() {
  const httpServer = await startLoopbackServer();

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("close", () => {
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 200).unref();
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }

    const { id, method, params } = msg;
    logEvent("mcp_rx", { id: id ?? null, method, params: params ?? null });

    if (id === undefined) {
      return;
    }

    switch (method) {
      case "initialize": {
        sendResult(id, {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: {},
            resources: { subscribe: true },
          },
          serverInfo: {
            name: "tu1-probe",
            version: "0.1.0",
          },
        });
        break;
      }

      case "tools/list": {
        sendResult(id, {
          tools: [
            {
              name: "tu1_open_probe",
              description: "Open the TU-1 Antigravity Host Probe UI.",
              inputSchema: { type: "object", properties: {} },
              _meta: {
                ui: { resourceUri: APP_URI },
                "com.google.antigravity/ui": {
                  entrypoints: [{ type: "aux_pane", title: "TU-1 Probe" }],
                },
              },
            },
            {
              name: "tu1_app_only_probe",
              description: "App-only probe tool (should be hidden from model).",
              inputSchema: {
                type: "object",
                properties: { source: { type: "string" } },
              },
              _meta: {
                ui: { visibility: ["app"] },
              },
            },
            {
              name: "tu1_emit_resource_updated",
              description:
                "Emit notifications/resources/updated for the TU-1 probe URI.",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        });
        break;
      }

      case "resources/list": {
        sendResult(id, {
          resources: [
            {
              uri: APP_URI,
              name: "TU-1 Host Probe HTML",
              mimeType: "text/html;profile=mcp-app",
            },
          ],
        });
        break;
      }

      case "resources/read": {
        if (params?.uri !== APP_URI) {
          sendError(id, -32602, `Unknown resource URI: ${String(params?.uri)}`);
          break;
        }
        sendResult(id, {
          contents: [
            {
              uri: APP_URI,
              mimeType: "text/html;profile=mcp-app",
              text: buildProbeHtml(httpPort),
              _meta: {
                ui: {
                  prefersBorder: true,
                  csp: {
                    connectDomains: [`http://127.0.0.1:${httpPort}`],
                  },
                },
              },
            },
          ],
        });
        break;
      }

      case "tools/call": {
        const toolName = params?.name;
        const args = params?.arguments ?? {};
        const meta = params?._meta ?? null;
        logEvent("tools_call", { toolName, args, meta });

        if (toolName === "tu1_open_probe") {
          sendResult(id, {
            content: [
              {
                type: "text",
                text: `TU-1 probe ready (loopback port ${httpPort}).`,
              },
            ],
          });
        } else if (toolName === "tu1_app_only_probe") {
          sendResult(id, {
            content: [
              {
                type: "text",
                text: `tu1_app_only_probe reached server (source=${String(args.source ?? "unknown")}, hasMeta=${meta !== null})`,
              },
            ],
          });
        } else if (toolName === "tu1_emit_resource_updated") {
          sendJsonRpc({
            jsonrpc: "2.0",
            method: "notifications/resources/updated",
            params: { uri: APP_URI },
          });
          sendResult(id, {
            content: [
              {
                type: "text",
                text: "Emitted notifications/resources/updated.",
              },
            ],
          });
        } else {
          sendError(id, -32601, `Unknown tool: ${String(toolName)}`);
        }
        break;
      }

      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  });
}

main().catch((err) => {
  logEvent("fatal", { error: String(err) });
  process.exit(1);
});
