import { choiceHints } from "../src/choice-hints.ts";
import type { Workflow } from "../src/types.ts";

const spec: Workflow = {
  name: "olko-workflow-sync",
  version: "1",
  entry: "ask-open",
  nodes: [
    { id: "ask-open", kind: "interrupt" },
    { id: "item-next", kind: "script", op: "list.next", description: "Selects the next source to process." },
    { id: "stop", kind: "script", op: "builtin.stop", description: "Stops the run. The YAML edits stay on disk for you to examine. The lock does not change." },
    { id: "finish", kind: "llm", description: "The sync orchestrator runs the finish command of its script with your decision." },
  ],
  edges: [
    { from: "ask-open", to: "item-next", when: 'ask-open.answer == "continue"' },
    { from: "ask-open", to: "stop" },
  ],
};

const ask = "Continue with the next source (this one stays marked stale), or stop?";

describe("choiceHints", () => {
  test("takes the clause of the ask that names the choice", () => {
    expect(choiceHints(ask, ["continue"], spec, "ask-open").continue).toBe("Continue with the next source (this one stays marked stale)");
  });

  test("uses the next step's own words when the choice is a bare word", () => {
    expect(choiceHints(ask, ["stop"], spec, "ask-open").stop).toBe("Stops the run. The YAML edits stay on disk for you to examine. The lock does not change.");
  });

  test("falls back to the clause when the workflow is not loaded", () => {
    expect(choiceHints(ask, ["continue", "stop"]).continue).toBe("Continue with the next source (this one stays marked stale)");
  });

  test("reads the approve and revert clauses of a diff question", () => {
    const hints = choiceHints("Approve (keep the YAML and lock the verified sources) or revert everything?", ["approve", "revert"], spec, "ask-open");

    expect(hints.approve).toBe("Approve (keep the YAML and lock the verified sources)");
    expect(hints.revert).toBe("Revert everything");
  });
});
