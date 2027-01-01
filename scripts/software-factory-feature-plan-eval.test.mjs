import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { agentBody, normalizeText } from "../skills/software-factory/olko-factory-project/scripts/installed-artifacts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLAN_WORKFLOW = path.join(root, "factory", "workflows", "olko-software-factory-feature-plan.yaml");
const DELIVER_WORKFLOW = path.join(root, "factory", "workflows", "olko-software-factory-feature-deliver.yaml");
const MERGE_WORKFLOW = path.join(root, "factory", "workflows", "olko-software-factory-feature-merge.yaml");
const IMPL_EDITOR_WORKFLOW = path.join(root, "factory", "workflows", "olko-impl-editor.yaml");
const FEATURE_WORKFLOW = path.join(root, "factory", "workflows", "olko-software-factory-feature.yaml");
const PLAN_TEMPLATE = path.join(root, "skills", "software-factory", "olko-software-factory-feature-workflow", "plan-template.md");
const SKILL_WORKFLOW = path.join(root, "skills", "software-factory", "olko-software-factory-feature-workflow", "workflow.md");
const FEATURE_SKILL = path.join(root, "skills", "software-factory", "olko-software-factory-feature-workflow");
const PR_GATES = path.join(root, "skills", "workflow", "olko-implementation-pr-gates", "SKILL.md");
const TASK_WORKFLOW = path.join(root, "skills", "workflow", "olko-task-implementation-workflow", "workflow.md");
const FEATURE_AGENT = path.join(root, "agents", "opencode", "olko-software-factory-feature.md");
const ORCHESTRATOR_AGENT = path.join(root, "agents", "opencode", "olko-implementation-orchestrator.md");
const QUESTION_REVIEWER_AGENT = path.join(root, "agents", "opencode", "olko-question-reviewer.md");
const LOCK = path.join(root, "factory", "workflows.lock.json");
const TRUST_FLAG = "--disable-workspace-trust";
const INSTALL_COMMAND = "node scripts/install-opencode-agents.mjs --project <root> --agent olko-software-factory-feature --agent olko-implementation-orchestrator --force";
const LOCK_SOURCES = ["agents/opencode/olko-software-factory-feature.md", "agents/opencode/olko-implementation-orchestrator.md", "skills/workflow/olko-implementation-pr-gates/SKILL.md"];
const LOCKED_WORKFLOW = /^olko-(impl-|software-factory-feature|implementation$)/;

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

function textFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return textFiles(full);
    return /\.(md|ya?ml)$/.test(entry.name) ? [full] : [];
  });
}

function nodeDescription(text, id) {
  const description = nodeBlock(text, id).match(/^\s+description: "(.*)"$/m)?.[1] ?? null;
  assert.ok(description, `the node ${id} carries a description`);
  return description;
}

function workflowDescription(text) {
  const description = text.match(/^description: "(.*)"$/m)?.[1] ?? null;
  assert.ok(description, "the workflow carries a description");
  return description;
}

function paragraphWith(text, pattern) {
  return text.split(/\n\s*\n/).find((block) => pattern.test(block)) ?? null;
}

function hashOf(file) {
  return crypto.createHash("sha256").update(read(file).replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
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

test("the delivery skips the walkthrough render when the plan declares no UI change", () => {
  const deliver = read(DELIVER_WORKFLOW);
  assert.match(deliver, /No UI change[^\n]*skip the walkthrough render and push/, "the delivery workflow skips walkthrough rendering for a no-UI plan");
  const delivery = sectionAt(read(FEATURE_AGENT), /AUTOMATIC DELIVERY/i);
  assert.match(delivery, /No UI change`[^\n]*skip the walkthrough render and push/, "the feature agent skips walkthrough rendering for a no-UI plan");
  const step9 = sectionAt(read(SKILL_WORKFLOW), /^#{1,6}\s*(?:Step\s*)?9\b/im);
  assert.match(step9, /No UI change`[^\n]*skip the walkthrough render and push/, "workflow.md step 9 skips walkthrough rendering for a no-UI plan");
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

test("the delivery runs the browser E2E against the real viewer process before it publishes the proof", () => {
  for (const surface of PR_BODY_SURFACES) {
    const file = path.relative(root, surface.file);
    const text = prBodySection(surface);

    assert.match(text, /test:e2e/, `${file} names the test:e2e command that produces the proof`);
    assert.match(text, /7340/, `${file} names the real viewer port 7340`);
    assert.match(text, /real (running )?viewer/i, `${file} names the real running viewer process`);
    assert.match(text, /\.skill-factory|FACTORY_DATA_DIR/, `${file} names the real data directory`);
    assert.match(text, /fresh/i, `${file} takes the proof from a run made now, never from an earlier e2e/out`);
    assert.doesNotMatch(text, /FACTORY_E2E_PROJECT/, `${file} never seeds the browser E2E with FACTORY_E2E_PROJECT`);
    assert.doesNotMatch(text, /id:\s*["']?e2e-project|seedProject/, `${file} never seeds a synthetic e2e-project`);
  }
});

test("the verify and deliver workflows require the real-process browser E2E and its trigger paths", () => {
  const verify = read(path.join(root, "factory", "workflows", "olko-software-factory-feature-verify.yaml"));
  const deliver = read(path.join(root, "factory", "workflows", "olko-software-factory-feature-deliver.yaml"));

  expects(verify, [/test:e2e/, /factory\/app\/e2e/, /factory\/app\/cypress/, /7340/, /FACTORY_VIEWER_PORT/, /FACTORY_DATA_DIR/, /\.skill-factory/, /real (running )?viewer/i, /not a skip|never a skip/i], "the verify workflow");
  assert.doesNotMatch(verify, /starts the built viewer/);
  assert.doesNotMatch(verify, /FACTORY_E2E_PROJECT/);
  expects(deliver, [/cd factory && pnpm --dir app test:e2e/, /7340/, /FACTORY_VIEWER_PORT/, /FACTORY_DATA_DIR/, /\.skill-factory/, /real (running )?viewer/i, /fresh/i], "the deliver workflow");
  assert.doesNotMatch(deliver, /FACTORY_E2E_PROJECT/);
});

test("the feature workflow skill, plan template and agent carry the real-process browser E2E gate", () => {
  const skill = read(SKILL_WORKFLOW);
  const step7 = sectionAt(skill, /^#{1,6}\s*(?:Step\s*)?7\b/im);
  const overview = read(path.join(root, "skills", "software-factory", "olko-software-factory-feature-workflow", "overview.md"));
  const template = read(PLAN_TEMPLATE);
  const agent = read(FEATURE_AGENT);

  assert.ok(step7, "workflow.md has a step 7");
  expects(step7, [/test:e2e/, /7340/, /FACTORY_VIEWER_PORT/, /FACTORY_DATA_DIR/, /\.skill-factory/, /real (running )?viewer/i], "workflow.md step 7");
  expects(overview, [/test:e2e/, /7340/, /real (running )?viewer/i], "overview.md verification matrix");
  assert.doesNotMatch(overview, /No E2E acceptance manifest or browser matrix/);
  expects(template, [/test:e2e/, /7340/, /real viewer/i], "plan-template.md verification checklist");
  const verification = paragraphWith(agent, /^VERIFICATION \(HARD\)/m);
  const delivery = sectionAt(agent, /AUTOMATIC DELIVERY/i);
  assert.ok(verification, "the feature agent has a VERIFICATION section");
  expects(verification, [/test:e2e/, /7340/, /FACTORY_VIEWER_PORT/, /FACTORY_DATA_DIR/, /\.skill-factory/, /real (running )?viewer/i], "the feature agent VERIFICATION section");
  assert.ok(delivery, "the feature agent has an AUTOMATIC DELIVERY section");
  expects(delivery, [/test:e2e/, /7340/, /FACTORY_VIEWER_PORT/, /FACTORY_DATA_DIR/, /\.skill-factory/, /real (running )?viewer/i], "the feature agent AUTOMATIC DELIVERY section");
  const skillRoot = read(path.join(root, "skills", "software-factory", "olko-software-factory-feature-workflow", "SKILL.md"));
  assert.match(skillRoot, /e2eCommand/);
  assert.match(skillRoot, /7340/);
});

const INSTALLED_SKILLS = [
  { label: "the feature workflow skill", source: FEATURE_SKILL, installed: path.join(root, ".agents", "skills", "olko-software-factory-feature-workflow"), files: null },
  { label: "olko-implementation-pr-gates", source: path.join(root, "skills", "workflow", "olko-implementation-pr-gates"), installed: path.join(root, ".agents", "skills", "olko-implementation-pr-gates"), files: ["SKILL.md"] },
  { label: "olko-task-implementation-workflow", source: path.join(root, "skills", "workflow", "olko-task-implementation-workflow"), installed: path.join(root, ".agents", "skills", "olko-task-implementation-workflow"), files: ["workflow.md"] },
];

const INSTALLED_AGENTS = [
  { label: "the feature agent", source: FEATURE_AGENT, installed: path.join(root, ".opencode", "agents", "olko-software-factory-feature.md") },
  { label: "the implementation orchestrator", source: ORCHESTRATOR_AGENT, installed: path.join(root, ".opencode", "agents", "olko-implementation-orchestrator.md") },
];

for (const pair of INSTALLED_SKILLS) {
  test(`the installed copy of ${pair.label} matches its marketplace source`, (t) => {
    if (!fs.existsSync(pair.installed)) {
      t.skip(`the installed ${pair.label} folder is absent; install it with \`${INSTALL_COMMAND}\``);
      return;
    }
    const names = pair.files ?? fs.readdirSync(pair.source).filter((name) => name.endsWith(".md")).sort();
    for (const name of names) {
      const sourceFile = path.join(pair.source, name);
      const installedFile = path.join(pair.installed, name);
      assert.ok(fs.existsSync(installedFile), `${path.relative(root, installedFile)} is missing; ${path.relative(root, sourceFile)} has no installed copy there; refresh it with \`${INSTALL_COMMAND}\``);
      assert.equal(normalizeText(read(installedFile)), normalizeText(read(sourceFile)), `${path.relative(root, installedFile)} is stale against ${path.relative(root, sourceFile)}; refresh it with \`${INSTALL_COMMAND}\``);
    }
  });
}

for (const pair of INSTALLED_AGENTS) {
  test(`the installed copy of ${pair.label} matches its marketplace source`, (t) => {
    if (!fs.existsSync(pair.installed)) {
      t.skip(`the installed ${pair.label} file is absent; install it with \`${INSTALL_COMMAND}\``);
      return;
    }
    assert.equal(agentBody(read(pair.installed)), agentBody(read(pair.source)), `${path.relative(root, pair.installed)} is stale against ${path.relative(root, pair.source)}; refresh it with \`${INSTALL_COMMAND}\``);
  });
}

test("the three editor nodes open Visual Studio Code without the workspace-trust prompt", () => {
  for (const { file, id } of [
    { file: PLAN_WORKFLOW, id: "open-plan-editor" },
    { file: MERGE_WORKFLOW, id: "open-editor" },
    { file: IMPL_EDITOR_WORKFLOW, id: "open" },
  ]) {
    assert.match(nodeBlock(read(file), id), new RegExp(`code --new-window ${TRUST_FLAG}`), `${path.relative(root, file)} node ${id} runs the flagged command`);
  }
});

test("no code --new-window under factory/workflows, skills or agents omits the workspace-trust flag", () => {
  const offenders = [];
  let found = 0;
  for (const file of ["factory/workflows", "skills", "agents"].flatMap((dir) => textFiles(path.join(root, dir)))) {
    const text = read(file);
    for (const match of text.matchAll(/code --new-window/g)) {
      found += 1;
      const rest = text.slice(match.index + match[0].length);
      if (!new RegExp(`^\\s+${TRUST_FLAG}`).test(rest)) offenders.push(`${path.relative(root, file)}: ${text.slice(match.index, match.index + 160).split("\n")[0]}`);
    }
  }
  assert.ok(found > 0, "the three trees hold at least one code --new-window invocation");
  assert.deepEqual(offenders, [], `these invocations open Visual Studio Code without ${TRUST_FLAG}:\n${offenders.join("\n")}`);
});

test("the editor-gate instructions name the workspace-trust flag and the lock pins their sources", () => {
  for (const [label, section, step] of [
    ["workflow.md step 4", sectionAt(read(SKILL_WORKFLOW), /^#{1,6}\s*(?:Step\s*)?4\b/im), null],
    ["workflow.md step 10", sectionAt(read(SKILL_WORKFLOW), /^#{1,6}\s*(?:Step\s*)?10\b/im), null],
    ["the feature agent PLAN-FIRST GATE", read(FEATURE_AGENT).match(/^.*PLAN-FIRST GATE.*$/m)?.[0], null],
    ["the feature agent VS CODE AND MERGE GATE", read(FEATURE_AGENT).match(/^.*VS CODE AND MERGE GATE.*$/m)?.[0], null],
    ["olko-implementation-orchestrator step 8c", paragraphWith(read(ORCHESTRATOR_AGENT), /code --new-window/), "8c"],
    ["olko-implementation-pr-gates step 8c", paragraphWith(read(PR_GATES), /code --new-window/), "8c"],
    ["olko-task-implementation-workflow step 12", read(TASK_WORKFLOW).match(/^12\..*$/m)?.[0], null],
  ]) {
    assert.ok(section, `${label} is present`);
    assert.match(section, new RegExp(`code --new-window ${TRUST_FLAG}`), `${label} names the flagged command`);
    if (step !== null) assert.match(section, new RegExp(`\\b${step}\\b`), `${label} stays the ${step} gate`);
  }
  for (const [label, description] of [
    ["factory/workflows/olko-software-factory-feature-plan.yaml node open-plan-editor", nodeDescription(read(PLAN_WORKFLOW), "open-plan-editor")],
    ["factory/workflows/olko-software-factory-feature-merge.yaml description", workflowDescription(read(MERGE_WORKFLOW))],
    ["factory/workflows/olko-impl-editor.yaml node open", nodeDescription(read(IMPL_EDITOR_WORKFLOW), "open")],
    ["factory/workflows/olko-software-factory-feature.yaml node merge", nodeDescription(read(FEATURE_WORKFLOW), "merge")],
  ]) {
    assert.match(description, new RegExp(`code --new-window ${TRUST_FLAG}`), `${label} quotes the flagged command`);
  }

  const lock = JSON.parse(read(LOCK));
  let named = 0;
  for (const [workflow, entry] of Object.entries(lock)) {
    if (!LOCKED_WORKFLOW.test(workflow)) continue;
    for (const source of LOCK_SOURCES) {
      const pinned = entry.files[source];
      if (pinned === undefined) continue;
      named += 1;
      assert.equal(pinned, hashOf(path.join(root, source)), `${workflow} pins ${source} at ${pinned}; refresh the lock with \`cd factory && node src/sources-lock.ts lock --commit "$(git rev-parse HEAD)" --sources ${LOCK_SOURCES.join(",")}\``);
    }
  }
  assert.ok(named > 0, "a workflow lock entry names the editor-gate sources");
});

test("the plan template carries the Architecture section with two example Mermaid diagrams", () => {
  const architecture = sectionAt(read(PLAN_TEMPLATE), /^## Architecture\s*$/m);

  assert.ok(architecture, "plan-template.md has an exact level-2 Architecture section");
  assert.equal([...architecture.matchAll(/```mermaid/g)].length, 2, "the Architecture section shows two example Mermaid diagrams");
});

test("the skill workflow and the feature agent require the Architecture section with two diagrams", () => {
  for (const file of [SKILL_WORKFLOW, FEATURE_AGENT]) {
    expects(read(file), [/## Architecture/, /mermaid/i, /(at least two|two (fenced )?(mermaid|diagram))/i], path.relative(root, file));
  }
});

test("every user question of the feature workflow goes through grill-with-docs and the question reviewer", () => {
  const workflowsDir = path.join(root, "factory", "workflows");
  const files = fs.readdirSync(workflowsDir).filter((name) => /^olko-software-factory-feature.*\.ya?ml$/.test(name));
  assert.ok(files.length > 0, "the feature workflow files exist");
  let questions = 0;
  for (const name of files) {
    const text = read(path.join(workflowsDir, name));
    const starts = [...text.matchAll(/^  - id: ([\w-]+)\s*$/gm)];
    const nodes = starts.map((match, index) => ({
      id: match[1],
      body: text.slice(match.index, starts[index + 1]?.index ?? text.length),
    }));
    for (const node of nodes.filter((candidate) => /^    kind: interrupt\s*$/m.test(candidate.body))) {
      questions += 1;
      const asked = node.body.match(/^\s+askedBy:\s*\[([^\]]*)\]/m) ?? node.body.match(/^\s+askedBy:\s*([\w-]+)\s*$/m);
      assert.ok(asked, `${name} node ${node.id} names its mediator through askedBy`);
      const askedIds = [...asked[1].matchAll(/[\w-]+/g)].map((match) => match[0]);
      const mediators = nodes.filter((candidate) => askedIds.includes(candidate.id));
      assert.ok(mediators.some((candidate) => /^    skill: grill-with-docs\s*$/m.test(candidate.body)), `${name} node ${node.id} is asked by a grill-with-docs node`);
      assert.ok(mediators.some((candidate) => /^    agent: olko-question-reviewer\s*$/m.test(candidate.body)), `${name} node ${node.id} is asked by an olko-question-reviewer node`);
    }
    for (const reviewer of nodes.filter((candidate) => /^    agent: olko-question-reviewer\s*$/m.test(candidate.body))) {
      assert.match(reviewer.body, /^    parse: \{ line: \[gate, verdict, detail\] \}\s*$/m, `${name} node ${reviewer.id} parses the trailing gate line`);
      assert.match(reviewer.body, /Write your table, then end with one final line as the very last line of your reply/, `${name} node ${reviewer.id} asks for the table and the trailing gate line`);
      assert.match(reviewer.body, /never omit it/, `${name} node ${reviewer.id} requires the trailing gate line`);
      assert.match(reviewer.body, /skip the registry and gate command/, `${name} node ${reviewer.id} skips the registry and gate command when the gate is off`);
    }
    for (const grill of nodes.filter((candidate) => /^    skill: grill-with-docs\s*$/m.test(candidate.body))) {
      assert.match(grill.body, /unique semantics tag and effect exactly "advance"/, `${name} node ${grill.id} fixes the proposal option contract`);
      assert.match(grill.body, /\(never descriptive prose\)/, `${name} node ${grill.id} forbids prose option effects`);
    }
  }
  assert.ok(questions >= 6, "the feature workflow asks its approval, revision, blocked, paid-test, scope-change and merge questions");
  const reviewerAgent = read(QUESTION_REVIEWER_AGENT);
  assert.match(reviewerAgent, /When the caller asks for a final `gate \| <ask\|none\|blocked> \| <detail>` line/, "the question reviewer follows the caller's trailing gate line");
  assert.match(reviewerAgent, /put it after `BATCH` as the very last line of your reply/, "the question reviewer puts the trailing gate line after the batch line");
  assert.match(reviewerAgent, /a `kind: confirmation` offers its exact legal options \(two or three\)/, "the question reviewer accepts two-option and three-option confirmations");
  assert.match(reviewerAgent, /each carries a unique `semantics` tag and an `effect` of `advance` or `alter`/, "the question reviewer enforces the option effect contract");
  assert.match(reviewerAgent, /Gate off: when `\.agents\/skill-config\.md` is absent or sets neither `questionReviewerAgent` nor `questionGateCommand`/, "the question reviewer approves well-formed questions without a registry when the gate is off");
  const intakeWorkflow = read(path.join(root, "factory", "workflows", "olko-software-factory-feature-intake.yaml"));
  assert.match(intakeWorkflow, /Use the input slug `\{\{input\.slug\}\}` verbatim when it is non-empty/, "the scope gate uses the supplied feature slug");
  const rootWorkflow = read(FEATURE_WORKFLOW);
  const version = rootWorkflow.match(/^version:\s*(\d+)\.(\d+)\.(\d+)/m);
  assert.ok(version, "the root feature workflow carries a semantic version");
  assert.ok(Number(version[1]) > 0 || Number(version[2]) >= 2, `the root feature workflow version is bumped past 0.1.0 (got ${version[0]})`);
  const agent = read(FEATURE_AGENT);
  assert.match(agent, /^\s+question: deny\s*$/m, "the feature agent cannot ask the question tool directly");
  assert.match(agent, /^\s+grill-with-docs: allow\s*$/m, "the feature agent may load grill-with-docs");
  assert.match(agent, /USER QUESTION GATE \(HARD\)/, "the feature agent states the question mediator gate");
});

test("a test dispute and a failing-test repair go to the test author of the chunk stack", () => {
  const implement = read(path.join(root, "factory", "workflows", "olko-software-factory-feature-implement.yaml"));
  assert.match(implement, /"disputeAgents": \[\{"id": "<stack>", "agentName": "<the test author of that stack>"\}\]/, "chunk-plan asks for the test author of each chunk stack");
  assert.match(implement, /agentsFrom: state\.chunk-next\.item\.disputeAgents/, "chunk-dispute routes to the chunk's disputeAgents");
  assert.doesNotMatch(implement, /- id: chunk-dispute[\s\S]*?\n    agent: olko-test-first-author\n/, "chunk-dispute does not hard-code the React test author");
  const review = read(path.join(root, "factory", "workflows", "olko-software-factory-feature-review.yaml"));
  const verify = read(path.join(root, "factory", "workflows", "olko-software-factory-feature-verify.yaml"));
  for (const [name, text] of [["review", review], ["verify", verify]]) {
    assert.match(text, /olko-test-first-author` for a (?:failing )?viewer test that is itself wrong, and `olko-software-factory-typescript-implementer` for a (?:failing )?Node test that is itself wrong/, `${name} routes a wrong test to the author of its stack`);
  }
});

test("the plan gate rejects a plan whose Architecture section carries no diagram", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-eval-architecture-"));
  fs.mkdirSync(path.join(dir, "ui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "ui", "preview.html"), '<section data-step="1"></section><i data-arrow="next"></i><section data-step="2"></section><i data-arrow="next"></i><section data-step="3" data-zoom="last"></section><script data-filter="step"></script>');
  fs.writeFileSync(path.join(dir, "plan.md"), "# Plan\n\n## Goal\n\n- Preview: [the preview](ui/preview.html)\n\n## UI\n\nNo UI change\n\n## Architecture\n\nProse only.\n");

  const { planFiles, planFilesProblem } = await import("../factory/src/plan-files.ts");
  const planPath = path.join(dir, "plan.md");
  const result = planFiles(planPath);

  assert.equal(result.ok, false, "a plan whose Architecture section carries no diagram is not ready for approval");
  assert.match(planFilesProblem(planPath, result), /## Architecture/);
});
