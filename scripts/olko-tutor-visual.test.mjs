import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pluginRoot = path.join(repoRoot, "plugins", "olko-tutor");
const protocolPath = path.join(pluginRoot, "skills", "olko-tutor-state", "references", "tutoring-protocol.md");
const VISUAL_HEADING = "## Visual first";
const teachingSkills = ["olko-tutor-learn", "olko-tutor-quiz", "olko-tutor-review"];

function readProtocol() {
  return fs.readFileSync(protocolPath, "utf8");
}

function visualSection() {
  const protocol = readProtocol();
  const start = protocol.indexOf(VISUAL_HEADING);
  assert.notEqual(start, -1, `missing "${VISUAL_HEADING}"`);
  const next = protocol.indexOf("\n## ", start + VISUAL_HEADING.length);
  return protocol.slice(start, next === -1 ? undefined : next);
}

test("tutoring protocol puts the visual-first rule before grounding and the question loop", () => {
  const protocol = readProtocol();
  const visualAt = protocol.indexOf(VISUAL_HEADING);
  assert.ok(visualAt !== -1 && visualAt < protocol.indexOf("## Grounding"));
  assert.ok(visualAt < protocol.indexOf("## Question loop"));
});

test("visual-first rule requires a visual in every explanation and caps the text", () => {
  const section = visualSection();
  for (const phrase of [
    "minimize text, maximize visual examples",
    "Every explanation is built around at least one visual",
    "at most 3 short sentences per visual",
  ]) {
    assert.ok(section.includes(phrase), `visual-first rule must state: ${phrase}`);
  }
});

test("visual-first rule names the visual kinds and the rendering fallback order", () => {
  const section = visualSection();
  for (const kind of ["Mermaid", "flowchart", "sequenceDiagram", "ASCII", "table", "annotated code excerpt"]) {
    assert.ok(section.includes(kind), `visual-first rule must name: ${kind}`);
  }
  assert.match(section, /widget tool[^]*else a\s+fenced `mermaid` block; else ASCII/);
});

test("visual-first rule covers questions and feedback without leaking the model answer", () => {
  const section = visualSection();
  assert.match(section, /Questions show the visual/);
  assert.match(section, /never shows the\s+model answer/);
  assert.match(section, /Feedback after `partial` or `wrong` shows the gap visually/);
});

test("every teaching skill reads the protocol that holds the visual-first rule", () => {
  for (const skill of teachingSkills) {
    const text = fs.readFileSync(path.join(pluginRoot, "skills", skill, "SKILL.md"), "utf8");
    assert.match(text, /olko-tutor-state\/references\/tutoring-protocol\.md/, `${skill} must read the protocol`);
  }
  const learn = fs.readFileSync(path.join(pluginRoot, "skills", "olko-tutor-learn", "SKILL.md"), "utf8");
  assert.match(learn, /"Visual first"/);
});
