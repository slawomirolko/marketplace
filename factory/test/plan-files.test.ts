import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "./helpers/temp.ts";
import { driveWorkflow } from "./helpers/plan-driver.ts";

interface PlanFiles {
  hasUi: boolean;
  htmlFile: string;
  hasLink: boolean;
  steps: number;
  arrows: number;
  zoomed: boolean;
  filtered: boolean;
  hasArchitecture: boolean;
  diagrams: number;
  ok: boolean;
}

async function planFiles(plan: string): Promise<PlanFiles> {
  const loaded = (await import("../src/plan-files.ts")) as { planFiles?: (plan: string) => Partial<PlanFiles> };
  assert.equal(typeof loaded.planFiles, "function", "plan-files.ts exports planFiles");
  return loaded.planFiles!(plan) as PlanFiles;
}

async function planFilesProblem(plan: string, files: PlanFiles): Promise<string> {
  const loaded = (await import("../src/plan-files.ts")) as { planFilesProblem?: (plan: string, files: PlanFiles) => string };
  assert.equal(typeof loaded.planFilesProblem, "function", "plan-files.ts exports planFilesProblem");
  return loaded.planFilesProblem!(plan, files);
}

const GOAL = "## Goal\n\n- Preview of the UI change: [the preview](ui/preview.html)\n- Ship the smallest change\n\n";
const UI = "## UI\n\nView: **Workflows** — component `DetailsPanel`.\n\n```text\n+-----------+\n| [Optimize]|\n+-----------+\n```\n\nScreenshots: the toolbar button and the new tab.\n\n";
const NO_UI = "## UI\n\nNo UI change\n\n";
const DEPENDENCIES = "## Dependencies\n\n```mermaid\ngraph TD\n  A --> B\n```\n";
const ARCHITECTURE = "## Architecture\n\n```mermaid\ngraph TD\n  Plan --> Gate\n```\n\n```mermaid\ngraph LR\n  Gate --> Preview\n```\n\n";
const PLAN = `# Plan\n\n${GOAL}${UI}${DEPENDENCIES}${ARCHITECTURE}`;

const step = (number: number, extra = "") => `<section class="step" data-step="${number}"${extra}></section>`;
const arrow = '<div class="arrow" data-arrow="next"></div>';
const filter = '<script data-filter="step"></script>';
const VALID_PREVIEW = `${step(1)}${arrow}${step(2)}${arrow}${step(3, ' data-zoom="last"')}${filter}`;

function writePlan(plan: string, preview: string | null): string {
  const root = tempDir("factory-plan-files-");
  const planPath = path.join(root, "plan.md");
  fs.writeFileSync(planPath, plan);
  if (preview !== null) {
    fs.mkdirSync(path.join(root, "ui"), { recursive: true });
    fs.writeFileSync(path.join(root, "ui", "preview.html"), preview);
  }
  return planPath;
}

test("a complete UI plan with a three-step walkthrough is ok", async () => {
  const planPath = writePlan(PLAN, VALID_PREVIEW);

  assert.deepEqual(await planFiles(planPath), {
    hasUi: true,
    htmlFile: path.join(path.dirname(planPath), "ui", "preview.html"),
    hasLink: true,
    steps: 3,
    arrows: 2,
    zoomed: true,
    filtered: true,
    hasArchitecture: true,
    diagrams: 2,
    ok: true,
  });
});

test("a UI plan without its preview file is not ok", async () => {
  const result = await planFiles(writePlan(PLAN, null));

  assert.equal(result.hasUi, true);
  assert.equal(result.hasLink, true);
  assert.equal(result.steps, 0);
  assert.equal(result.ok, false);
});

test("a UI plan without the preview link is not ok", async () => {
  const plan = `# Plan\n\n## Goal\n\n- A plain goal\n- Ship it\n\n${UI}${DEPENDENCIES}${ARCHITECTURE}`;
  const result = await planFiles(writePlan(plan, VALID_PREVIEW));

  assert.equal(result.hasUi, true);
  assert.equal(result.hasLink, false);
  assert.equal(result.ok, false);
});

test("a preview link that is not the first goal item is not ok", async () => {
  const plan = `# Plan\n\n## Goal\n\n- A plain goal\n- Preview: [the preview](ui/preview.html)\n\n${UI}${DEPENDENCIES}${ARCHITECTURE}`;
  const result = await planFiles(writePlan(plan, VALID_PREVIEW));

  assert.equal(result.hasLink, false);
  assert.equal(result.ok, false);
});

test("a link in the UI section instead of the first goal item does not count", async () => {
  const plan = `# Plan\n\n## Goal\n\n- A plain goal\n\n## UI\n\nPreview: [the preview](ui/preview.html)\n\n${DEPENDENCIES}${ARCHITECTURE}`;
  const result = await planFiles(writePlan(plan, VALID_PREVIEW));

  assert.equal(result.hasUi, true);
  assert.equal(result.hasLink, false);
  assert.equal(result.ok, false);
});

test("a link to another file does not count", async () => {
  const plan = `# Plan\n\n## Goal\n\n- Preview: [the preview](ui/other.html)\n\n${UI}${DEPENDENCIES}${ARCHITECTURE}`;
  const result = await planFiles(writePlan(plan, VALID_PREVIEW));

  assert.equal(result.hasLink, false);
  assert.equal(result.ok, false);
});

test("a preview with fewer than three steps is not ok", async () => {
  const preview = `${step(1)}${arrow}${step(2, ' data-zoom="last"')}${filter}`;
  const result = await planFiles(writePlan(PLAN, preview));

  assert.equal(result.steps, 2);
  assert.equal(result.arrows, 1);
  assert.equal(result.ok, false);
});

test("steps out of order or repeated are not ok", async () => {
  const outOfOrder = `${step(1)}${arrow}${step(3)}${arrow}${step(2, ' data-zoom="last"')}${filter}`;
  const outOfOrderResult = await planFiles(writePlan(PLAN, outOfOrder));
  assert.equal(outOfOrderResult.ok, false);

  const repeated = `${step(1)}${arrow}${step(1)}${arrow}${step(2, ' data-zoom="last"')}${filter}`;
  const repeatedResult = await planFiles(writePlan(PLAN, repeated));
  assert.equal(repeatedResult.ok, false);
});

test("two arrows between two steps are not ok", async () => {
  const preview = `${step(1)}${arrow}${arrow}${step(2)}${arrow}${step(3, ' data-zoom="last"')}${filter}`;
  const result = await planFiles(writePlan(PLAN, preview));

  assert.equal(result.steps, 3);
  assert.equal(result.arrows, 3);
  assert.notEqual(result.arrows, result.steps - 1);
  assert.equal(result.ok, false);
});

test("a walkthrough without the zoomed last screen is not ok", async () => {
  const preview = `${step(1)}${arrow}${step(2)}${arrow}${step(3)}${filter}`;
  const result = await planFiles(writePlan(PLAN, preview));

  assert.equal(result.zoomed, false);
  assert.equal(result.ok, false);
});

test("a preview without the step filter is not ok", async () => {
  const preview = `${step(1)}${arrow}${step(2)}${arrow}${step(3, ' data-zoom="last"')}`;
  const result = await planFiles(writePlan(PLAN, preview));

  assert.equal(result.filtered, false);
  assert.equal(result.ok, false);
});

test("a plan that states no UI change needs no preview file", async () => {
  const plan = `# Plan\n\n## Goal\n\n- A plain goal\n\n${NO_UI}${DEPENDENCIES}${ARCHITECTURE}`;
  const result = await planFiles(writePlan(plan, null));

  assert.equal(result.hasUi, false);
  assert.equal(result.ok, true);
});

test("a fenced wireframe is not read as the UI declaration", async () => {
  const plan = `# Plan\n\n${GOAL}## UI\n\n\`\`\`text\nNo UI change\n\`\`\`\n\n${DEPENDENCIES}${ARCHITECTURE}`;
  const result = await planFiles(writePlan(plan, VALID_PREVIEW));

  assert.equal(result.hasUi, true);
  assert.equal(result.ok, true);
});

test("a plan without the Architecture section is not ok and the problem names the section", async () => {
  const plan = `# Plan\n\n${GOAL}${UI}${DEPENDENCIES}`;
  const planPath = writePlan(plan, VALID_PREVIEW);
  const result = await planFiles(planPath);

  assert.equal(result.hasArchitecture, false);
  assert.equal(result.diagrams, 0);
  assert.equal(result.ok, false);
  assert.match(await planFilesProblem(planPath, result), /## Architecture/);
});

test("an empty Architecture section is not ok and the problem names the diagram count", async () => {
  const plan = `# Plan\n\n${GOAL}${UI}${DEPENDENCIES}## Architecture\n\nDescribe the change in prose only.\n\n`;
  const planPath = writePlan(plan, VALID_PREVIEW);
  const result = await planFiles(planPath);

  assert.equal(result.hasArchitecture, true);
  assert.equal(result.diagrams, 0);
  assert.equal(result.ok, false);
  assert.match(await planFilesProblem(planPath, result), /## Architecture/);
  assert.match(await planFilesProblem(planPath, result), /(two|2)/i);
  assert.match(await planFilesProblem(planPath, result), /(\b0\b|\bno\b|\bnone\b)/i);
});

test("an Architecture section with one diagram is not ok and the problem names the count", async () => {
  const one = "## Architecture\n\n```mermaid\ngraph TD\n  Plan --> Gate\n```\n\n";
  const plan = `# Plan\n\n${GOAL}${UI}${DEPENDENCIES}${one}`;
  const planPath = writePlan(plan, VALID_PREVIEW);
  const result = await planFiles(planPath);

  assert.equal(result.hasArchitecture, true);
  assert.equal(result.diagrams, 1);
  assert.equal(result.ok, false);
  assert.match(await planFilesProblem(planPath, result), /## Architecture/);
  assert.match(await planFilesProblem(planPath, result), /(two|2)/i);
  assert.match(await planFilesProblem(planPath, result), /(\b1\b|\bone\b)/i);
});

test("an Architecture section with two diagrams is ok", async () => {
  const result = await planFiles(writePlan(PLAN, VALID_PREVIEW));

  assert.equal(result.hasArchitecture, true);
  assert.equal(result.diagrams, 2);
  assert.equal(result.ok, true);
});

const GATE_WORKFLOW = `name: plan-files-gate
version: 0.1.0
description: "Stops before the approval question when the plan has no preview."
source: "factory/test/plan-files.test.ts"
entry: plan-files
nodes:
  - id: plan-files
    description: "Checks the plan and its walkthrough."
    kind: script
    op: builtin.planFiles
    with: { plan: "{{input.plan}}" }
  - id: approve
    description: "The approval question."
    kind: interrupt
    question:
      id: q-approve
      text: "Approve the plan?"
      allowed: [yes, no]
edges:
  - { from: plan-files, to: approve }
  - { from: approve, to: END }
`;

test("a workflow case stops before the approval question when the preview is missing", async () => {
  const dir = tempDir("factory-plan-files-gate-workflows-");
  fs.writeFileSync(path.join(dir, "plan-files-gate.yaml"), GATE_WORKFLOW);
  const { loadWorkflowDir } = await import("../src/workflow-yaml.ts");
  const { loadedWorkflows } = await import("../src/engine.ts");
  const gate = loadWorkflowDir(dir).get("plan-files-gate");
  assert.ok(gate, "the gate workflow loads");
  loadedWorkflows().set("plan-files-gate", gate!);

  const planPath = writePlan(PLAN, null);
  const { done, asked } = await driveWorkflow({
    workflow: "plan-files-gate",
    goal: "check the plan",
    input: { plan: planPath },
    tempPrefix: "factory-plan-files-gate-",
    reply: () => undefined,
  });

  assert.equal(asked.length, 0, "the question is never asked");
  assert.equal(done.status, "failed", JSON.stringify(done.events.at(-1)));
  const errors = done.events.map((event) => String((event as { error?: unknown }).error ?? ""));
  assert.ok(errors.some((error) => /ui[/\\]preview\.html/.test(error)), `the run stops with the exact missing preview path (${errors.join(" | ")})`);
});
