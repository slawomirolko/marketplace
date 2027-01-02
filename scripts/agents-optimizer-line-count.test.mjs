import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const script = path.join(repoRoot, "skills", "ai", "olko-agents-optimizer", "scripts", "line-count.mjs");

function measure(content, ...extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "line-count-"));
  const file = path.join(dir, "target.md");
  fs.writeFileSync(file, content);
  const result = spawnSync(process.execPath, [script, file, ...extra], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("agent prompt: type, allowed skills, numbered sections and token estimate", () => {
  const stats = measure([
    "---",
    "description: Example agent.",
    "mode: subagent",
    "permission:",
    "  skill:",
    '    "*": deny',
    "    olko-test: allow",
    "  bash: deny",
    "---",
    "HARD RULE — EXAMPLE: never do it.",
    "1. First step does one thing.",
    "2. Second step does another thing.",
  ].join("\n"));

  assert.equal(stats.type, "agent");
  assert.deepEqual(stats.allowedSkills, ["olko-test"]);
  assert.equal(stats.sectionCount, 3);
  assert.ok(stats.estimatedTokens > 0);
  assert.ok(stats.words > 0);
});

test("prefix issues flag dates and absolute paths outside code fences", () => {
  const stats = measure([
    "# Context",
    "## Notes",
    "User rule 2026-01-02 applies.",
    "Read C:/Users/someone/file.md first.",
    "```",
    "2026-03-04 inside a fence is ignored",
    "```",
  ].join("\n"));

  assert.equal(stats.type, "context");
  assert.deepEqual(stats.prefixIssues.map((issue) => issue.rule).sort(), ["absolute-path", "date"]);
});

test("registry option reports allowed skill description lengths", () => {
  const stats = measure(
    ["---", "mode: subagent", "permission:", "  skill:", "    olko-test: allow", "---", "Body."].join("\n"),
    "--registry",
    path.join(repoRoot, "registry.json"),
  );

  assert.equal(stats.skillDescriptions.length, 1);
  assert.ok(stats.skillDescriptionChars > 0);
});

test("exact stats: evidence parsed from stdout before the exit code is checked", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "line-count-exact-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "target.md");
  fs.writeFileSync(file, "## Notes\n\n- alpha\n- beta\n");
  const result = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
  const stats = JSON.parse(result.stdout);
  assert.equal(stats.file, path.resolve(file));
  assert.equal(stats.type, "context");
  assert.equal(stats.totalLines, 5);
  assert.equal(stats.nonEmptyLines, 3);
  assert.equal(stats.words, 6);
  assert.equal(stats.estimatedTokens, 7);
  assert.equal(stats.sectionCount, 1);
  assert.deepEqual(stats.sections.map((section) => section.heading), ["Notes"]);
  assert.equal(stats.sections[0].lines, 5);
  assert.deepEqual(stats.prefixIssues, []);
  assert.equal(result.stderr, "");
  assert.equal(result.status, 0);
});

test("missing path and missing file return JSON errors on stderr with exit 1", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "line-count-errors-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const usage = "node line-count.mjs <path> [--registry <registry.json>]";
  const noPath = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(noPath.stdout, "");
  const noPathBody = JSON.parse(noPath.stderr);
  assert.equal(noPathBody.error, "No file path provided");
  assert.equal(noPathBody.usage, usage);
  assert.equal(noPath.status, 1);

  const missing = path.join(dir, "absent.md");
  const notFound = spawnSync(process.execPath, [script, missing], { encoding: "utf8" });
  assert.equal(notFound.stdout, "");
  const notFoundBody = JSON.parse(notFound.stderr);
  assert.equal(notFoundBody.error, `File not found: ${path.resolve(missing)}`);
  assert.equal(notFoundBody.usage, usage);
  assert.equal(notFound.status, 1);
});

test("an unreadable registry returns a JSON error on stderr with exit 1", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "line-count-registry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "agent.md");
  fs.writeFileSync(
    target,
    ["---", "mode: subagent", "permission:", "  skill:", "    olko-test: allow", "---", "Body."].join("\n"),
  );
  const missingRegistry = path.join(dir, "missing-registry.json");
  const result = spawnSync(process.execPath, [script, target, "--registry", missingRegistry], { encoding: "utf8" });
  assert.equal(result.stdout, "");
  const body = JSON.parse(result.stderr);
  assert.match(body.error, /^Cannot read registry: /);
  assert.ok(body.error.includes(missingRegistry));
  assert.equal(body.usage, "node line-count.mjs <path> [--registry <registry.json>]");
  assert.equal(result.status, 1);
});

test("success writes one JSON object with the stable keys to stdout and nothing to stderr", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "line-count-keys-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "target.md");
  fs.writeFileSync(file, "## Notes\n\nOne line.\n");
  const result = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
  const stats = JSON.parse(result.stdout);
  for (const key of [
    "file", "type", "totalLines", "nonEmptyLines", "words", "estimatedTokens",
    "codeBlockLines", "tableLines", "sectionCount", "sections", "allowedSkills", "prefixIssues",
  ]) {
    assert.ok(Object.hasOwn(stats, key), key);
  }
  assert.equal(result.stderr, "");
  assert.equal(result.status, 0);
});
