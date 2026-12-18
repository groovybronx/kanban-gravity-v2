import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { extname, relative, resolve } from "node:path";

const PRETTIER_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".yml",
  ".yaml",
  ".html",
]);

/** @returns {Promise<string>} */
function readStdin() {
  return new Promise((resolvePromise) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolvePromise(data));
    process.stdin.on("error", () => resolvePromise(""));
  });
}

async function main() {
  const raw = await readStdin();
  let payload = null;

  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write("{}\n");
    return;
  }

  if (payload?.error) {
    process.stdout.write("{}\n");
    return;
  }

  const targetPath = payload?.toolCall?.args?.Path;
  if (typeof targetPath !== "string" || targetPath.trim().length === 0) {
    process.stdout.write("{}\n");
    return;
  }

  const workspaceRoot = process.cwd();
  const absTarget = resolve(workspaceRoot, targetPath);
  const relTarget = relative(workspaceRoot, absTarget);

  if (
    relTarget.startsWith("..") ||
    relTarget.startsWith("node_modules") ||
    relTarget.startsWith("dist") ||
    relTarget.startsWith(".git") ||
    !existsSync(absTarget)
  ) {
    process.stdout.write("{}\n");
    return;
  }

  const ext = extname(absTarget).toLowerCase();

  if (ext === ".md") {
    const mdLintBin = resolve(
      workspaceRoot,
      "node_modules/.bin/markdownlint-cli2",
    );
    if (existsSync(mdLintBin)) {
      try {
        execFileSync(mdLintBin, ["--fix", absTarget], {
          cwd: workspaceRoot,
          stdio: "ignore",
          timeout: 8000,
        });
      } catch {
        // Non-fixable lint warnings should not block the agent step.
      }
    }
    process.stdout.write("{}\n");
    return;
  }

  if (!PRETTIER_EXTENSIONS.has(ext)) {
    process.stdout.write("{}\n");
    return;
  }

  const prettierBin = resolve(workspaceRoot, "node_modules/.bin/prettier");
  if (!existsSync(prettierBin)) {
    process.stdout.write("{}\n");
    return;
  }

  try {
    execFileSync(prettierBin, ["--write", "--log-level", "warn", absTarget], {
      cwd: workspaceRoot,
      stdio: "ignore",
      timeout: 8000,
    });
  } catch {
    // Do not block the agent step if formatting fails; format:check catches issues at CI gate.
  }

  process.stdout.write("{}\n");
}

void main();
