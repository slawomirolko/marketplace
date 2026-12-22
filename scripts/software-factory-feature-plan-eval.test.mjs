import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLAN_WORKFLOW = path.join(root, "factory", "workflows", "olko-software-factory-feature-plan.yaml");
const DELIVER_WORKFLOW = path.join(root, "factory", "workflows", "olko-software-factory-feature-deliver.yaml");
const PLAN_TEMPLATE = path.join(root, "skills", "software-factory", "olko-software-factory-feature-workflow", "plan-template.md");
const SKILL_WORKFLOW = path.join(root, "skills", "software-factory", "olko-software-factory-feature-workflow", "workflow.md");
const FEATURE_AGENT = path.join(root, "agents", "opencode", "olko-software-factory-feature.md");

const read = (file) => fs.readFileSync(file, "utf8");

function sectionAt(text, pattern) {
  const match = pattern.exec(text);
  if (!match) return null;
  const start = match.index;
  const rest = text.slice(start + match[0].length);
  const next = /\n##\s/.exec(rest);
  return text.slice(start, next ? start + match[0].length + next.index : undefined);
}

function nodeBlock(text, id) {
  const marker = new RegExp(`^  - id: ${id}\\s*$`, "m");
  const match = marker.exec(text);
  assert.ok(match, `the workflow has node ${id}`);
  const start = match.index;
  const rest = text.slice(start + match[0].length);
  const next = /\n  - id: /.exec(rest);
  return text.slice(start, next ? start + match[0].length + next.index : undefined);
}

function editorNode(text) {
  const ids = [...text.matchAll(/^  - id: ([\w-]+)\s*$/gm)].map((match) => match[1]);
  for (const id of ids) {
    const block = nodeBlock(text, id);
    if (/code --new-window/.test(block)) return { id, block };
  }
  assert.fail("an agent node runs `code --new-window` on the plan");
}

function edgesOf(text) {
  return [...text.matchAll(/^\s*-\s*\{\s*from:\s*([\w-]+)\s*,\s*to:\s*([\w-]+)/gm)].map((match) => ({ from: match[1], to: match[2] }));
}

function pathsTo(edges, entry, target) {
  const found = [];
  const walk = (node, trail) => {
    if (node === target) {
      found.push([...trail, node]);
      return;
    }
    for (const edge of edges) {
      if (edge.from !== node || trail.includes(edge.to)) continue;
      walk(edge.to, [...trail, node]);
    }
  };
  walk(entry, []);
  return found;
}

function expects(text, patterns, label) {
  for (const pattern of patterns) assert.match(text, pattern, `${label} carries ${pattern}`);
}

const PR_BODY_SURFACES = [
  { file: DELIVER_WORKFLOW, section: (text) => nodeBlock(text, "delivery-pr") },
  { file: SKILL_WORKFLOW, section: (text) => sectionAt(text, /^#{1,6}\s*(?:Step\s*)?9\b/im) },
  { file: FEATURE_AGENT, section: (text) => sectionAt(text, /AUTOMATIC DELIVERY/i) },
];

function prBodySection(surface) {
  const text = surface.section(read(surface.file));
  assert.ok(text, `${path.relative(root, surface.file)} has the section that writes the pull request body`);
  return text;
}

const UI_PATTERNS = [/## UI/, /## Goal/, /ui\/preview\.html/, /wireframe/i, /screenshot/i, /first/i];
const CLICK_PATH_PATTERNS = [/data-step/, /data-arrow/, /data-zoom/, /data-filter/, /## Dependencies/, /mermaid/i];
const DELIVERY_PATTERNS = [/Plan walkthrough/i, /plan-shots\.mjs/, /e2e-screenshots/, /plan\/<slug>\//, /proof/i, /never replaces/i];

test("the plan phase opens the plan in Visual Studio Code before the approval question", () => {
  const text = read(PLAN_WORKFLOW);
  const editor = editorNode(text);

  assert.match(editor.block, /agent: olko-software-factory-feature/);
  assert.match(editor.block, /tools:\s*\[read, bash\]/);
  assert.match(editor.block, /parse:\s*\{\s*json:\s*\[opened, planFile, detail\]\s*\}/);
  assert.match(editor.block, /code --new-window/);
  assert.match(editor.block, /planFile|state\.write-plan/);

  nodeBlock(text, "ask-plan");
  const entry = text.match(/^entry:\s*([\w-]+)/m)?.[1];
  assert.ok(entry, "the plan workflow names its entry");
  const routes = pathsTo(edgesOf(text), entry, "ask-plan");
  assert.ok(routes.length > 0, "the approval question is reachable from the entry");
  for (const route of routes) {
    assert.ok(route.includes(editor.id), `every path to the approval question passes through ${editor.id}: ${route.join(" -> ")}`);
  }
});

test("a missing editor is recorded as the exact error, not a skipped step", () => {
  const editor = editorNode(read(PLAN_WORKFLOW));

  assert.match(editor.block, /exact error/i);
  assert.match(editor.block, /--wait/);
  assert.match(editor.block, /main checkout/i);
  assert.match(editor.block, /record/i);
});

test("the plan phase requires the UI view, a wireframe, the screenshots and the preview link in each prompt", () => {
  const text = read(PLAN_WORKFLOW);

  for (const id of ["write-plan", "fold-plan", "revise-plan"]) {
    expects(nodeBlock(text, id), UI_PATTERNS, `the ${id} prompt`);
  }
});

test("the plan phase requires a click-path mockup with numbered steps and a dependency diagram in each prompt", () => {
  const text = read(PLAN_WORKFLOW);

  for (const id of ["write-plan", "fold-plan", "revise-plan"]) {
    expects(nodeBlock(text, id), CLICK_PATH_PATTERNS, `the ${id} prompt`);
  }
});

test("the plan template opens the Goal list with the preview link", () => {
  const text = read(PLAN_TEMPLATE);
  const goal = sectionAt(text, /^## Goal\s*$/m);

  assert.ok(goal, "plan-template.md has an exact level-2 Goal section");
  const firstItem = goal.split("\n").find((line) => /^\s*[-*]\s+/.test(line));
  assert.ok(firstItem, "the Goal section holds a list");
  assert.match(firstItem, /\]\(ui\/preview\.html\)/);
});

test("the plan template carries the UI, click-path and dependency sections", () => {
  expects(read(PLAN_TEMPLATE), [...UI_PATTERNS, ...CLICK_PATH_PATTERNS, /No UI change/], "plan-template.md");
});

test("the skill workflow step 4 names the Visual Studio Code step and the two new sections", () => {
  const text = read(SKILL_WORKFLOW);
  const step4 = sectionAt(text, /^#{1,6}\s*(?:Step\s*)?4\b/im);

  assert.ok(step4, "workflow.md has a step 4");
  expects(step4, [/code --new-window/, ...UI_PATTERNS, ...CLICK_PATH_PATTERNS], "workflow.md step 4");
});

test("the skill workflow step 9 names the walkthrough renderer and the plan image prefix", () => {
  const text = read(SKILL_WORKFLOW);
  const step9 = sectionAt(text, /^#{1,6}\s*(?:Step\s*)?9\b/im);

  assert.ok(step9, "workflow.md has a step 9");
  expects(step9, [/node scripts\/plan-shots\.mjs/, /--preview/, /--out/, /plan\/<slug>\//, ...DELIVERY_PATTERNS], "workflow.md step 9");
});

test("the feature agent PLAN-FIRST GATE names the editor and the two new sections", () => {
  const gate = sectionAt(read(FEATURE_AGENT), /PLAN-FIRST GATE/i);

  assert.ok(gate, "the feature agent has a PLAN-FIRST GATE section");
  expects(gate, [/code --new-window/, ...UI_PATTERNS, ...CLICK_PATH_PATTERNS], "the PLAN-FIRST GATE");
});

test("the feature agent AUTOMATIC DELIVERY keeps the walkthrough separate from the proof", () => {
  const delivery = sectionAt(read(FEATURE_AGENT), /AUTOMATIC DELIVERY/i);

  assert.ok(delivery, "the feature agent has an AUTOMATIC DELIVERY section");
  expects(delivery, DELIVERY_PATTERNS, "the AUTOMATIC DELIVERY section");
});

test("the delivery phase puts the plan walkthrough first in the pull request", () => {
  const text = read(DELIVER_WORKFLOW);

  assert.match(text, /Plan walkthrough/i);
  assert.match(text, /raw\.githubusercontent\.com/);
  assert.match(text, /plan\/<slug>\/step-/);
  assert.match(text, /(before (every|all) other|first section|starts with|opens the (pull request|body))/i);
});

test("the delivery phase names the renderer and the plan branch push", () => {
  const text = read(DELIVER_WORKFLOW);

  expects(text, [/node scripts\/plan-shots\.mjs/, /--preview/, /--out/, /e2e-screenshots/, /publish-shots\.mjs/, /--comment none/, /plan\/<slug>\//], "the delivery workflow");
});

test("the mockup images never replace the proof screenshots", () => {
  const text = read(DELIVER_WORKFLOW);

  assert.match(text, /proof/i);
  assert.match(text, /(never replaces|not replace|instead of)/i);
  assert.match(text, /--comment none/);
});

test("the delivery puts a real proof screenshot in the pull request when the interface changed", () => {
  for (const surface of PR_BODY_SURFACES) {
    const label = `the section that writes the pull request body in ${path.relative(root, surface.file)}`;
    expects(prBodySection(surface), [/proof/i, /real cypress screenshot/i, /never replaces/i], label);
  }
});

test("the walkthrough stays the plan mockup and the proof stays the evidence", () => {
  for (const surface of PR_BODY_SURFACES) {
    const text = prBodySection(surface);
    const label = `the section that writes the pull request body in ${path.relative(root, surface.file)}`;

    assert.match(text, /Plan walkthrough/, `${label} keeps the Plan walkthrough label`);
    assert.match(text, /Proof/, `${label} keeps the Proof label`);
  }
});

test("the proof screenshot shows the working screen and never an error state", () => {
  for (const surface of PR_BODY_SURFACES) {
    const label = `the section that writes the pull request body in ${path.relative(root, surface.file)}`;

    expects(prBodySection(surface), [/working screen/i, /error/i, /not proof/i], label);
  }
});

test("the delivery runs the browser E2E before it publishes the proof", () => {
  for (const surface of PR_BODY_SURFACES) {
    const file = path.relative(root, surface.file);
    const text = prBodySection(surface);

    assert.match(text, /test:e2e/, `${file} names the test:e2e command that produces the proof`);
    assert.match(text, /FACTORY_E2E_PROJECT/, `${file} seeds the browser E2E with FACTORY_E2E_PROJECT`);
    assert.match(text, /fresh/i, `${file} takes the proof from a run made now, never from an earlier e2e/out`);
  }
});
