/**
 * The measurement step catalogue (AC15): one machine-readable entry per step, so the details modal and the
 * `agent-steps` route read the same source. The plan names the fields but not the export identifier, so this
 * test finds the exported array whose entries carry the documented shape; any export name is accepted.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

interface MeasurementStep {
  id: string;
  tool: string;
  title: string;
  changes: string;
  workflow: string;
  agents: string[];
  test: string;
}

const MODULE = new URL("../src/measurement-steps.ts", import.meta.url).href;
const FACTORY_DIR = path.resolve(import.meta.dirname, "..");
const REPO_DIR = path.resolve(FACTORY_DIR, "..");
const STEP_IDS = ["m1-scope", "m2-skills", "m3-mcp", "m4-memory", "m5-optimizer"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStepShape(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.tool === "string" &&
    typeof value.title === "string" &&
    typeof value.changes === "string" &&
    typeof value.workflow === "string" &&
    Array.isArray(value.agents) &&
    value.agents.every((agent) => typeof agent === "string") &&
    typeof value.test === "string"
  );
}

async function loadCatalogue(): Promise<MeasurementStep[]> {
  let loaded: Record<string, unknown> = {};
  try {
    loaded = (await import(MODULE)) as Record<string, unknown>;
  } catch (error) {
    assert.fail(`factory/src/measurement-steps.ts must load: ${error instanceof Error ? error.message : String(error)}`);
  }
  const catalogue = Object.values(loaded)
    .filter(Array.isArray)
    .find((value) => value.length > 0 && value.every(isStepShape));
  assert.ok(catalogue, "factory/src/measurement-steps.ts exports the step catalogue as an array of { id, tool, title, changes, workflow, agents, test } entries");
  return catalogue as MeasurementStep[];
}

function coveringTestExists(value: string): boolean {
  if (!/\.test\.(ts|tsx|mjs)$/.test(value)) return true;
  if (path.isAbsolute(value)) return fs.existsSync(value);
  const candidates = [
    path.resolve(REPO_DIR, value),
    path.resolve(FACTORY_DIR, value),
    path.resolve(FACTORY_DIR, "test", value),
    path.resolve(REPO_DIR, "scripts", value),
  ];
  return candidates.some((candidate) => fs.existsSync(candidate));
}

test("catalogues every measurement step of olko-review in the documented order", async () => {
  const catalogue = await loadCatalogue();

  const ids = catalogue.map((step) => step.id);
  assert.deepEqual([...new Set(ids)], ids, `the step ids are unique (${ids.join(", ")})`);
  assert.deepEqual(
    catalogue.filter((step) => step.workflow === "olko-review").map((step) => step.id),
    STEP_IDS,
    "olko-review lists m1-scope, m2-skills, m3-mcp, m4-memory and m5-optimizer in that order",
  );
});

test("every catalogue entry carries the tool, the title, the change, the workflow, the agents and the covering test", async () => {
  const catalogue = await loadCatalogue();

  for (const step of catalogue) {
    assert.ok(step.id.length > 0, "a step names its id");
    assert.ok(["opencode", "codex"].includes(step.tool), `step ${step.id} names the opencode or codex tool, got ${step.tool}`);
    assert.ok(step.title.length > 0, `step ${step.id} has a title`);
    assert.ok(step.changes.length > 0, `step ${step.id} explains what it changes`);
    assert.ok(step.workflow.length > 0, `step ${step.id} names its workflow`);
    for (const agent of step.agents) {
      assert.ok(agent.length > 0, `step ${step.id} names a non-empty agent or leaves the list empty for a project-wide step`);
    }
    assert.ok(step.test.length > 0, `step ${step.id} names the test that covers it`);
    assert.ok(coveringTestExists(step.test), `step ${step.id} names an existing test (${step.test})`);
  }
});

test("catalogues the measured steps of every installed workflow, including olko-software-factory-feature", async () => {
  const { measurementStepsFor } = (await import(MODULE)) as { measurementStepsFor?: (workflow: string) => MeasurementStep[] };
  assert.equal(typeof measurementStepsFor, "function", "measurement-steps.ts exports measurementStepsFor");

  for (const workflow of ["olko-review", "olko-software-factory-feature"]) {
    const steps = measurementStepsFor!(workflow);
    assert.deepEqual(steps.map((step) => step.id), STEP_IDS, `${workflow} lists every measured step in fixed order`);
    for (const step of steps) {
      assert.equal(step.workflow, workflow, `${step.id} belongs to ${workflow}`);
    }
  }
});
