import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadWorkflowSpecs } from "../src/workflow-yaml.ts";

const WORKFLOWS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "workflows");

test("a workflow-sync review finding cannot reach the merge question", () => {
  const spec = loadWorkflowSpecs(WORKFLOWS).find((candidate) => candidate.name === "olko-workflow-sync");
  assert.ok(spec, "olko-workflow-sync is missing");
  const review = spec.edges.filter((edge) => edge.from === "review");
  const merge = review.find((edge) => edge.to === "pr");
  const fix = review.find((edge) => edge.to === "fix");
  assert.match(merge?.when ?? "", /verdict == "pass"/);
  assert.match(fix?.when ?? "", /fixableCount > 0/);
  assert.match(fix?.when ?? "", /blockingCount == 0/);
  assert.match(fix?.when ?? "", /fixRound < 2/);
  assert.ok(review.some((edge) => edge.to === "END"), "review needs an END edge for blocking findings");
  assert.equal(spec.edges.find((edge) => edge.from === "fix" && edge.to === "review")?.when, "fix.fix.fixed == true");
  assert.ok(spec.edges.some((edge) => edge.from === "fix" && edge.to === "END"));
  assert.equal(spec.nodes.find((node) => node.id === "review")?.maxVisits, 4);
  assert.equal(spec.nodes.find((node) => node.id === "fix")?.maxVisits, 3);
});

test("a clean workflow-sync diff is kept without asking and an open source still asks", () => {
  const spec = loadWorkflowSpecs(WORKFLOWS).find((candidate) => candidate.name === "olko-workflow-sync");
  assert.ok(spec, "olko-workflow-sync is missing");
  assert.equal(spec.nodes.find((node) => node.id === "ask-open"), undefined, "an open source must not stop the run");
  const clean = spec.edges.find((edge) => edge.from === "diff" && edge.to === "finish");
  assert.match(clean?.when ?? "", /open == "none"/);
  assert.match(clean?.when ?? "", /needsOp == "none"/);
  assert.ok(spec.edges.some((edge) => edge.from === "diff" && edge.to === "ask-apply" && !edge.when));
  assert.ok(spec.edges.some((edge) => edge.from === "ask-apply" && edge.to === "finish"));
  const openSource = spec.edges.find((edge) => edge.from === "verify" && edge.to === "item-next");
  assert.match(openSource?.when ?? "", /map\.map\.round >= 3/, "a source still open after three rounds must continue without asking");
});
