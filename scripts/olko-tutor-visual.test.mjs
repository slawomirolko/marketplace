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

function protocolSection(heading) {
  const protocol = readProtocol();
  const start = protocol.indexOf(heading);
  assert.notEqual(start, -1, `missing "${heading}"`);
  const level = heading.match(/^#+/)[0];
  const next = protocol.slice(start + heading.length).search(new RegExp(`\\n#{2,${level.length}} `));
  return protocol.slice(start, next === -1 ? undefined : start + heading.length + next);
}

test("flow and architecture questions always show a graph, never only ASCII art", () => {
  const section = visualSection();
  assert.match(section, /Graph for flow questions \(blocking\)/);
  assert.match(section, /every question about architecture or a\s+flow \(a data path, a request path,\s+components and how they connect\) always\s+shows a graph/);
  assert.match(section, /rendered diagram via a widget tool when one is available,\s+else a fenced `mermaid` block/);
  assert.match(section, /Plain ASCII art is not enough for these\s+questions/);
});

test("an open question stays frozen word for word until the learner answers it", () => {
  const section = protocolSection("### Frozen question (blocking)");
  assert.match(section, /stays word for word the same until the learner\s+answers it or explicitly asks to change it/);
  assert.match(section, /asks for a visual, a simpler view or a clarification/);
  assert.match(section, /repeat the SAME question verbatim/);
  assert.match(section, /Never reword, narrow or replace the open question by your own choice/);
  assert.match(section, /A request for help is not an answer/);
  const protocol = readProtocol();
  assert.ok(protocol.indexOf("### Frozen question") > protocol.indexOf("## Question loop"));
  assert.ok(protocol.indexOf("### Frozen question") < protocol.indexOf("## Grading"));
});

test("the narrower-question step of grading runs only after a real answer", () => {
  const grading = protocolSection("## Grading");
  assert.match(grading, /ask one narrower question\s+that exposes the gap\. This step applies only once the learner has actually\s+answered; until then the question stays frozen \(see "Frozen question"\)/);
});

test("a question about a graph shows that graph directly above it, in the same message", () => {
  const section = visualSection();
  assert.match(section, /Graph directly above the question \(blocking\)/);
  assert.match(section, /render that graph in the SAME message, directly above the\s+question line/);
  assert.match(section, /nothing else between them except at most one short\s+sentence/);
  assert.match(section, /A graph shown in an earlier message, or earlier in the same message\s+with other content in between, does not count/);
  assert.match(section, /When the open question is\s+repeated, render the graph again directly above it/);
  assert.match(section, /widget tool, the question line follows that widget\s+immediately/);
  assert.ok(
    section.indexOf("Graph directly above the question") > section.indexOf("Graph for flow questions"),
    "the rule must sit next to the graph-for-flow-questions rule",
  );
});

test("a repeated frozen question shows its graph again directly above it", () => {
  const section = protocolSection("### Frozen question (blocking)");
  assert.match(section, /render the graph again\s+directly above it \(see "Graph directly above the question"\)/);
});

test("each visual shows one idea and a pipeline is split into one visual per stage", () => {
  const section = visualSection();
  assert.match(section, /One idea per visual: each visual shows one stage, one change or one\s+connection/);
  assert.match(section, /one visual per stage instead of one big\s+table of all stages/);
});

test("a transformation is shown before -> after with only the changed part highlighted", () => {
  const section = visualSection();
  assert.match(section, /Before -> after for every transformation/);
  assert.match(section, /highlight only the changed part/);
  assert.match(section, /The unchanged part stays plain/);
  assert.match(section, /Show a filter as a row of items with the\s+dropped ones crossed out/);
});

test("long JSON is shortened to the fields that matter and tables stay narrow", () => {
  const section = visualSection();
  assert.match(section, /Short values: never paste a long JSON or log line/);
  assert.match(section, /Cut it to the 1-3 fields\s+that matter for this step and write `…` for the rest/);
  assert.match(section, /No table cell holds more than one short value/);
  assert.match(section, /Never a wide table of long strings: a markdown table has at most 3 columns/);
});

test("plain-language labels come before code identifiers", () => {
  const section = visualSection();
  assert.match(section, /Plain-language label first, code identifier second/);
  assert.match(section, /never the identifier alone/);
});

test("explanations are one-sentence captions, never prose paragraphs", () => {
  const section = visualSection();
  assert.match(section, /No prose paragraphs: an explanation is a caption of at most one short\s+sentence per visual element/);
  assert.match(section, /placed next to that element/);
  assert.match(section, /does not narrate the visual/);
  const style = protocolSection("## Writing style");
  assert.match(style, /never a\s+prose paragraph \(see "Visual first"\)/);
});

test("pipelines are taught in small steps with a visual glossary before new terms", () => {
  const section = visualSection();
  assert.match(section, /Segmenting: teach a pipeline or architecture one step per message/);
  assert.match(section, /step 2\/5: input -> stage -> output/);
  assert.match(section, /Pre-training for new terms: before a new term is first used, show a one-line\s+visual glossary/);
  assert.match(section, /At most 3 new\s+terms per step/);
  assert.match(section, /Worked example, then fade/);
});

test("readability rules sit before the blocking graph rules, which stay intact", () => {
  const section = visualSection();
  const readabilityAt = section.indexOf("One idea per visual");
  assert.ok(readabilityAt !== -1 && readabilityAt < section.indexOf("Graph for flow questions (blocking)"));
  assert.ok(section.indexOf("Graph for flow questions (blocking)") < section.indexOf("Graph directly above the question (blocking)"));
  assert.match(readProtocol(), /### Frozen question \(blocking\)/);
  assert.match(section, /strict at levels 0-2/);
});

test("a tutor session never opens an external editor and shows all code inline", () => {
  const section = visualSection();
  assert.match(section, /No external editor during learning \(blocking\)/);
  assert.match(section, /never open files in an\s+external editor or IDE \(for example `code -g path:line`\) during a tutor\s+session/);
  assert.match(section, /All code the learner needs is shown inline in the conversation/);
});

test("code a question relies on sits under the graph and above the question", () => {
  const section = visualSection();
  assert.match(section, /Code placement \(blocking\)/);
  assert.match(section, /the code excerpt\s+sits UNDER the graph and ABOVE the question line/);
  assert.match(section, /in this order: graph -> key\s+code -> question/);
  assert.match(section, /Nothing else between them except at most one short caption/);
  const order = section.match(/graph -> key\s+code -> question/)[0].split("->").map((part) => part.trim().replace(/\s+/g, " "));
  assert.deepEqual(order, ["graph", "key code", "question"]);
  const loop = protocolSection("## Question loop");
  assert.match(loop, /directly above the question line, under the graph/);
  assert.doesNotMatch(loop, /under the question when it helps/);
});

test("only the key lines of code are shown, cut with an ellipsis and captioned with path:line", () => {
  const section = visualSection();
  assert.match(section, /Key code only \(blocking\)/);
  assert.match(section, /show only the few lines that matter for the\s+question \(typically 1-5\)/);
  assert.match(section, /cut the rest with `…`/);
  assert.match(section, /keep `path:line` as a\s+small caption/);
});

test("decisive code tokens are bold and coloured, with colours matching the graph", () => {
  const section = visualSection();
  assert.match(section, /Highlighting \(blocking\)/);
  assert.match(section, /emphasized\s+with bold AND colour/);
  assert.match(section, /same widget as the graph\s+with coloured, bold spans, or in a widget of its own directly under it/);
  assert.match(section, /the same colour marks the same concept in the\s+graph and in the code/);
  assert.match(section, /A plain fenced code block with no emphasis is not\s+enough when a widget tool is available/);
  assert.match(section, /use bold plus\s+a marker such as `◀` on the key line/);
});

test("code rules sit after the blocking graph rules in the visual-first section", () => {
  const section = visualSection();
  const graphAbove = section.indexOf("Graph directly above the question (blocking)");
  const rules = [
    "No external editor during learning (blocking)",
    "Code placement (blocking)",
    "Key code only (blocking)",
    "Highlighting (blocking)",
  ].map((rule) => section.indexOf(rule));
  assert.ok(rules.every((at) => at > graphAbove), "code rules must follow the graph rules");
  assert.deepEqual([...rules].sort((a, b) => a - b), rules, "code rules keep their order");
});

test("a repeated frozen question shows the graph and the key code again, in that order", () => {
  const section = protocolSection("### Frozen question (blocking)");
  assert.match(section, /render the graph and the key code\s+again in that order directly above it \(see "Code placement"\)/);
});

test("olko-tutor plugin and state skill are at version 1.5.0", () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(plugin.version, "1.5.0");
  const skill = fs.readFileSync(path.join(pluginRoot, "skills", "olko-tutor-state", "SKILL.md"), "utf8");
  assert.match(skill, /^version: 1\.5\.0$/m);
});
