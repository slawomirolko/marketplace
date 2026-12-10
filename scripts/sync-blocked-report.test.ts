import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { validateBlockedReport } from "./sync-blocked-report.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const managerPath = path.join(root, "plugins", "olko-sync", "agents", "olko-claude-sync-manager.md");

function manager(): string {
  return fs.readFileSync(managerPath, "utf8").replace(/\r\n/g, "\n");
}

function section(text: string, heading: string): string {
  const start = text.indexOf(`\n## ${heading}`);
  assert.notEqual(start, -1, `section "## ${heading}"`);
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next === -1 ? undefined : next);
}

const fragment = (code: string) => `<details><summary>Fragment</summary>\n\n\`\`\`md\n${code}\n\`\`\`\n</details>`;

const VALID = [
  "**olko-dotnet-style** — 2 changes are unfit to sync",
  "",
  "- It requires the full `cancellationToken` name, but the user's convention is `ct`.",
  "",
  fragment("- Name CancellationToken parameters `cancellationToken`."),
  "",
  "1. It bans every `///` comment, but the user allows one-line `///` summaries.",
  "",
  fragment("- No `///` or `//` comments anywhere."),
].join("\n");

test("valid report with two items passes and exposes both fragments", () => {
  const result = validateBlockedReport(VALID);
  assert.deepEqual(result.errors, []);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.blocks[0].artifact, "olko-dotnet-style");
  assert.equal(result.blocks[0].declared, 2);
  assert.deepEqual(
    result.blocks[0].items.map((item) => item.fragment),
    ["- Name CancellationToken parameters `cancellationToken`.", "- No `///` or `//` comments anywhere."],
  );
});

test("two artifacts in one report are parsed as two blocks", () => {
  const second = ["**olko-question-reviewer** — 1", "", "- It drops the local grill step the user relies on.", "", fragment("2b. Run grill-with-docs locally.")].join("\n");
  const result = validateBlockedReport(`${VALID}\n\n${second}`);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.blocks.map((block) => [block.artifact, block.items.length]), [["olko-dotnet-style", 2], ["olko-question-reviewer", 1]]);
});

test("report must start with the bold artifact name", () => {
  const result = validateBlockedReport(VALID.replace("**olko-dotnet-style**", "olko-dotnet-style"));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /must start with/);
});

test("header without a count fails", () => {
  const result = validateBlockedReport(VALID.replace("— 2 changes are unfit to sync", "has problems"));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /must start with/);
});

test("header count must equal the number of items", () => {
  const result = validateBlockedReport(VALID.replace("— 2", "— 3"));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /header count 3 does not match 2 items/);
});

test("item with two sentences fails", () => {
  const result = validateBlockedReport(VALID.replace("convention is `ct`.", "convention is `ct`. It also renames fields."));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /exactly one sentence/);
});

test("dots inside inline code do not split the sentence", () => {
  const result = validateBlockedReport(VALID.replace("the full `cancellationToken` name", "the `SKILL-dotnet.md` file"));
  assert.deepEqual(result.errors, []);
});

test("item glued to the previous line is not a new paragraph", () => {
  const result = validateBlockedReport(VALID.replace("sync\n\n- It requires", "sync\n- It requires"));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /new paragraph/);
});

test("item without a collapsible block fails", () => {
  const result = validateBlockedReport(VALID.replace(fragment("- No `///` or `//` comments anywhere."), "```md\n- No comments.\n```"));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /missing <details> block/);
});

test("collapsible block without code fails", () => {
  const result = validateBlockedReport(VALID.replace("```md\n- No `///` or `//` comments anywhere.\n```", "No comments allowed."));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /no non-empty fenced code/);
});

test("collapsible block without summary fails", () => {
  const result = validateBlockedReport(VALID.replaceAll("<summary>Fragment</summary>", ""));
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /no <summary>/);
});

test("empty report fails", () => {
  assert.deepEqual(validateBlockedReport("  \n").errors, ["report is empty"]);
});

test("manager applies olko->user rows automatically without per-file confirmation", () => {
  const text = manager();
  const apply = section(text, "Phase 4");
  assert.match(apply, /olko->user[^\n]*automatic/i);
  assert.doesNotMatch(apply, /Ask before each write/);
});

test("manager defines the blocked fragment report format", () => {
  const spec = section(manager(), "Blocked fragment report");
  assert.match(spec, /\*\*<artifact>\*\* — <count>/);
  assert.match(spec, /one sentence/i);
  assert.match(spec, /<details>/);
  assert.match(spec, /verbatim/i);
});
