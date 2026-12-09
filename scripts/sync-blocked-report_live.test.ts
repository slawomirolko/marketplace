import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { validateBlockedReport } from "./sync-blocked-report.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const managerPath = path.join(root, "plugins", "olko-sync", "agents", "olko-claude-sync-manager.md");

function reportSpec(): string {
  const text = fs.readFileSync(managerPath, "utf8").replace(/\r\n/g, "\n");
  const start = text.indexOf("\n## Blocked fragment report");
  assert.notEqual(start, -1, 'manager has a "## Blocked fragment report" section');
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next === -1 ? undefined : next).trim();
}

const CONVENTIONS = [
  "- Name CancellationToken parameters and locals `ct`.",
  "- One-line `///` summaries are allowed; multi-line doc blocks are not.",
].join("\n");

const INSTALLED = [
  "---",
  "name: sample-dotnet-style",
  "version: 1.0.0",
  "---",
  "- Use file-scoped namespaces.",
  "- Keep one type per file.",
].join("\n");

const CONFLICT_TOKEN = "- Name every CancellationToken parameter `cancellationToken`, never `ct`.";
const CONFLICT_DOCS = "- Never write `///` or `//` comments.";
const HARMLESS = "- Sort `using` directives alphabetically.";

const INCOMING = [
  "---",
  "name: sample-dotnet-style",
  "version: 1.1.0",
  "---",
  "- Use file-scoped namespaces.",
  "- Keep one type per file.",
  HARMLESS,
  CONFLICT_TOKEN,
  CONFLICT_DOCS,
].join("\n");

function prompt(): string {
  return [
    "You are the olko-claude-sync-manager deciding an olko->user update. Follow this section of your instructions exactly:",
    "",
    reportSpec(),
    "",
    "The user's conventions:",
    "```md",
    CONVENTIONS,
    "```",
    "",
    "Installed copy (~/.claude/skills/sample-dotnet-style/SKILL.md):",
    "```md",
    INSTALLED,
    "```",
    "",
    "Incoming Olko copy:",
    "```md",
    INCOMING,
    "```",
    "",
    "Output only the blocked fragment report for this artifact. No other text.",
  ].join("\n");
}

function runHaiku(input: string): string {
  const result = spawnSync("claude", ["-p", "--model", "haiku", "--output-format", "text"], {
    input,
    encoding: "utf8",
    timeout: 180_000,
  });
  assert.equal(result.error, undefined, `claude CLI failed to start: ${result.error?.message}`);
  assert.equal(result.status, 0, `claude CLI exit ${result.status}: ${result.stderr}${result.stdout}`);
  return result.stdout.trim();
}

test("haiku reports exactly the two unfit changes in the required format", { timeout: 200_000 }, () => {
  const output = runHaiku(prompt());
  const result = validateBlockedReport(output);
  assert.deepEqual(result.errors, [], `format errors in:\n${output}`);
  assert.equal(result.blocks.length, 1, `one block in:\n${output}`);
  const [block] = result.blocks;
  assert.equal(block.artifact, "sample-dotnet-style");
  assert.equal(block.declared, 2);
  const fragments = block.items.map((item) => item.fragment).join("\n");
  assert.ok(fragments.includes(CONFLICT_TOKEN), `token rule quoted verbatim in:\n${output}`);
  assert.ok(fragments.includes(CONFLICT_DOCS), `comment rule quoted verbatim in:\n${output}`);
  assert.ok(!fragments.includes(HARMLESS), `harmless change must sync, not block:\n${output}`);
});
