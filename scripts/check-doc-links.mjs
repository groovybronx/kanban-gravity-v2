#!/usr/bin/env node
/**
 * Validates relative file links and heading anchors across Markdown files.
 * Zero external dependencies; intended for CI's `docs` job and local checks.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "release",
  ".graph-it",
  ".agents",
  "coverage",
]);

function walkMarkdownFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dir.endsWith(path.join(ROOT, "plugin")) && entry.name === "dist")
        continue;
      results.push(...walkMarkdownFiles(fullPath));
    } else if (entry.name.endsWith(".md")) {
      results.push(fullPath);
    }
  }
  return results;
}

function collectAnchors(filePath) {
  const content = fs.readFileSync(filePath, "utf8");
  const anchors = new Set();
  const seen = new Map();
  let inCode = false;

  for (const line of content.split(/\r?\n/)) {
    if (/^```/.test(line.trim())) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    // Explicit HTML anchor tags, e.g. <a id="mcp-tool-contract"></a>
    const htmlAnchorRe = /<a\s+(?:id|name)="([^"]+)"/gi;
    let htmlMatch;
    while ((htmlMatch = htmlAnchorRe.exec(line)) !== null) {
      anchors.add(htmlMatch[1].toLowerCase());
    }

    const headingMatch = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (!headingMatch) continue;
    const slug = headingMatch[1]
      .toLowerCase()
      .replace(/<[^>]+>/g, "")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count > 0 ? `${slug}-${count}` : slug);
  }
  return anchors;
}

const files = walkMarkdownFiles(ROOT);
const anchorCache = new Map();
for (const file of files) {
  anchorCache.set(file, collectAnchors(file));
}

const linkRe = /\]\(([^)#\s]+)?(#[^)\s]+)?\)/g;
const errors = [];

for (const file of files) {
  const relFile = path.relative(ROOT, file);
  const content = fs.readFileSync(file, "utf8");
  let inCode = false;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    let match;
    while ((match = linkRe.exec(line)) !== null) {
      const target = match[1];
      const anchor = match[2];
      if (target && /^(?:https?:|mailto:|conversation:|file:)/.test(target))
        continue;
      if (!target && !anchor) continue;

      const absTarget = target
        ? path.resolve(path.dirname(file), target)
        : file;
      if (!fs.existsSync(absTarget)) {
        errors.push(
          `BROKEN LINK   ${relFile}:${i + 1} -> ${target ?? ""}${anchor ?? ""}`,
        );
        continue;
      }

      if (anchor && absTarget.endsWith(".md")) {
        // Skip GitHub-style line number fragments (#L12, #L12-L34)
        if (/^#L\d+(?:-L\d+)?$/i.test(anchor)) continue;
        const normalizedAnchor = decodeURIComponent(
          anchor.slice(1),
        ).toLowerCase();
        const targetAnchors = anchorCache.get(absTarget);
        if (targetAnchors && !targetAnchors.has(normalizedAnchor)) {
          errors.push(
            `BAD ANCHOR    ${relFile}:${i + 1} -> ${target ?? ""}${anchor}`,
          );
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`Found ${errors.length} broken markdown link(s)/anchor(s):`);
  for (const err of errors) {
    console.error(`  ${err}`);
  }
  process.exit(1);
}

console.log(
  `Checked ${files.length} markdown files: 0 broken links, 0 bad anchors.`,
);
