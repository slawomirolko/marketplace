import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillPath = path.join(repoRoot, "skills", "workflow", "grill-with-docs", "SKILL.md");
const registryPath = path.join(repoRoot, "registry.json");

const GATE_HEADING = "## Answered-question recall (MANDATORY)";
const CONTENT_HEADING = "## Question content (MANDATORY)";

function readSkill() {
  return fs.readFileSync(skillPath, "utf8");
}

test("grill-with-docs carries the answered-question recall gate before the question content", () => {
  const skill = readSkill();
  const gateAt = skill.indexOf(GATE_HEADING);
  const contentAt = skill.indexOf(CONTENT_HEADING);

  assert.notEqual(gateAt, -1, `missing "${GATE_HEADING}"`);
  assert.notEqual(contentAt, -1, `missing "${CONTENT_HEADING}"`);
  assert.ok(gateAt < contentAt, "the recall gate must run before any question is drafted");
});

test("grill-with-docs recall gate names every source of an answer and every re-ask path", () => {
  const skill = readSkill();
  const required = [
    "re-read the whole conversation",
    "a decision list",
    "a directive",
    "a rejection naming the wanted outcome",
    "this conversation, the tracker, the decision registry",
    "Ambiguity is not absence",
    "A rejected question is an answer",
    "Do not apologise and then re-ask it in another turn, under another number, or inside a report",
    "Report lines are not questions",
  ];

  for (const phrase of required) {
    assert.ok(skill.includes(phrase), `recall gate must state: ${phrase}`);
  }
});

test("grill-with-docs recall gate is a blocking rule, not advice", () => {
  const skill = readSkill();
  const gateAt = skill.indexOf(GATE_HEADING);

  assert.notEqual(gateAt, -1);
  const gate = skill.slice(gateAt, skill.indexOf(CONTENT_HEADING, gateAt));
  assert.match(gate, /skill violation/);
  assert.match(gate, /defect of the same class as a fabricated fact/);
});

test("grill-with-docs registry version matches the skill frontmatter", () => {
  const skill = readSkill();
  const version = skill.match(/^version:\s*(\S+)$/m)?.[1];
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const entry = registry.skills.find((skill) => skill.name === "grill-with-docs");

  assert.ok(entry, "registry must list grill-with-docs");
  assert.equal(entry.version, version, "registry version must match SKILL.md frontmatter");
});
