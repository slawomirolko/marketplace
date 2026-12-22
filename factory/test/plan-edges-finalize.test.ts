import "./helpers/no-turn-delay.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { driveWorkflow, fencedJson, stoppedBy, type PlanRun } from "./helpers/plan-driver.ts";

const { missingEdges, SCENARIOS_FILTERED } = await import("./edge-coverage.ts");

const RUNS: PlanRun[] = [];
const json = (body: unknown): string => fencedJson(body, "Reply.");
const BLOCKING_VALUES = ["implementation.md: Ready for implementation: no, BLOCKING open item GAP-1 remains", "tasks/T-1-implementation.md: the runner verdict for its acceptance manifest is not pass"];
const FINALIZE_QUESTION = "How should the package close the BLOCKING open item GAP-1?\n1. accept it as ACCEPTED-GAP (recommended)\n2. correct the plan\n3. keep it BLOCKING";
const REPLIES: Record<string, string> = {
  triage: "no tracker change",
  "knowledge-final": "Update notes/approval-gate.md for the gated op mechanism.",
  domain: "domain changes written",
  memory: "memory updated",
  open: "editor | opened | code -n plans/features/f-1",
  "report-gate": json({ ready: true, blockers: [] }),
  report: "Completion report: Ready for implementation: yes.",
};
const NOT_READY: Record<string, string> = {
  ...REPLIES,
  "report-gate": json({ ready: false, blockers: BLOCKING_VALUES }),
  "finalize-grill": FINALIZE_QUESTION,
  "finalize-blocker-record": "recorded | 2",
};

async function drive(switches: { tracker: boolean; editor: boolean }, replies: Record<string, string> = REPLIES) {
  return driveWorkflow({ workflow: "olko-plan-finalize", goal: "plan finalize", input: { project: "/repo", switches }, tempPrefix: "factory-plan-edges-finalize-", reply: ({ step }) => replies[step], answer: () => "1", runs: RUNS });
}

test("with the tracker and editor switches on, the triage runs first and the plan folder opens before the completion report", async () => {
  const { done, order } = await drive({ tracker: true, editor: true });
  assert.equal(done.status, "done", JSON.stringify(done.events.at(-1)));
  assert.deepEqual(order, ["triage", "knowledge-final", "domain", "memory", "open", "report-gate", "report"]);
});

test("with both switches off, neither the triage nor the editor runs and the report still ends the run", async () => {
  const { done, order } = await drive({ tracker: false, editor: false });
  assert.equal(done.status, "done", JSON.stringify(done.events.at(-1)));
  assert.deepEqual(order, ["knowledge-final", "domain", "memory", "report-gate", "report"]);
});

test("the Domain changes step gets the write-free knowledge recommendation", async () => {
  const { done, prompts } = await drive({ tracker: false, editor: true });
  assert.equal(done.status, "done", JSON.stringify(done.events.at(-1)));
  assert.match(prompts["domain"]![0]!, /Update notes\/approval-gate\.md for the gated op mechanism\./);
  assert.match(prompts["knowledge-final"]![0]!, /Do not change the vault/);
});

test("a report gate that finds blocking values turns them into one grill question, records the owner's answer and writes no report", async () => {
  const { done, prompts, asked, order } = await drive({ tracker: false, editor: true }, NOT_READY);
  assert.equal(done.status, "done", JSON.stringify(done.events.at(-1)));
  assert.deepEqual(asked, ["q-plan-finalize-blocker"]);
  assert.deepEqual(order, ["knowledge-final", "domain", "memory", "open", "report-gate", "finalize-grill", "finalize-blocker-record"]);
  assert.match(prompts["report-gate"]![0]!, /Ready for implementation/, "the gate reads the readiness before the report");
  assert.match(prompts["finalize-grill"]![0]!, /implementation\.md: Ready for implementation: no, BLOCKING open item GAP-1 remains/);
  assert.match(prompts["finalize-grill"]![0]!, /tasks\/T-1-implementation\.md: the runner verdict for its acceptance manifest is not pass/);
  assert.match(prompts["finalize-blocker-record"]![0]!, /How should the package close the BLOCKING open item GAP-1\?/);
  assert.match(prompts["finalize-blocker-record"]![0]!, /The owner's decision: option 1\./);
  assert.equal(prompts["report"], undefined, "the report never carries the blocking values");
});

test("a grill that cannot be loaded at the report gate stops the run without a report and without asking the user", async () => {
  const { done, prompts, asked } = await drive({ tracker: false, editor: false }, { ...NOT_READY, "finalize-grill": "blocker | grill-with-docs cannot be loaded" });
  assert.equal(done.status, "failed", JSON.stringify(done.events.at(-1)));
  assert.ok(stoppedBy(done, /grill-with-docs cannot be loaded/));
  assert.deepEqual(asked, []);
  assert.equal(prompts["report"], undefined);
  assert.equal(prompts["finalize-blocker-record"], undefined, "nothing is recorded without an owner answer");
});

test("the scenarios above take every edge of the finalize workflow", { skip: SCENARIOS_FILTERED }, () => {
  assert.deepEqual(missingEdges("olko-plan-finalize", RUNS), []);
});
