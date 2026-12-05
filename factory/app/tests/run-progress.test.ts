import { activeNode, stepTitle } from "../src/run-progress.ts";
import type { RunData, Workflow } from "../src/types.ts";

function run(events: RunData["events"], work: RunData["pendingWorkItems"] = []): RunData {
  return { runId: "r-0000sync", goal: "", status: "running", ledger: [], events, pendingWorkItems: work };
}

const spec: Workflow = {
  name: "olko-workflow-sync",
  version: "1",
  entry: "diff",
  nodes: [{ id: "diff", kind: "llm", description: "The sync orchestrator runs the diff command of its script. Then it makes a diff of each YAML file." }],
  edges: [],
};

describe("activeNode", () => {
  test("returns the node the run started and did not finish", () => {
    expect(activeNode(run([{ at: "1", type: "node_started", node: "olko-workflow-sync/diff", visit: 1 }]))).toEqual({ node: "diff", since: "1" });
  });

  test("returns nothing when the last started node has completed", () => {
    const events = [
      { at: "1", type: "node_started", node: "olko-workflow-sync/diff", visit: 1 },
      { at: "2", type: "node_completed", node: "olko-workflow-sync/diff", visit: 1 },
    ];
    expect(activeNode(run(events))).toBeNull();
  });

  test("returns the step reported as pending work when no event is open", () => {
    expect(activeNode(run([], [{ nodePath: "olko-workflow-sync/diff", agentId: "diff" }]))).toEqual({ node: "diff", since: "" });
  });
});

describe("stepTitle", () => {
  test("takes the first sentence of the step's description", () => {
    expect(stepTitle(spec, "diff")).toBe("The sync orchestrator runs the diff command of its script.");
  });

  test("returns nothing for a step the spec does not describe", () => {
    expect(stepTitle(spec, "missing")).toBeNull();
    expect(stepTitle(null, "diff")).toBeNull();
  });
});
