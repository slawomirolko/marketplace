import "./helpers/no-turn-delay.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { runReaches } from "./helpers/poll.ts";
import { tempDir } from "./helpers/temp.ts";

const dir = tempDir("workflow-yaml-");
fs.writeFileSync(path.join(dir, "child.yaml"), `
name: child
version: 1.0.0
entry: ask
nodes:
  - id: ask
    kind: interrupt
    question: { id: q-pick, text: "Pick for {{input.pick}}", allowed: [a, b] }
  - id: done
    kind: script
    op: builtin.pass
edges:
  - { from: ask, to: done }
  - { from: done, to: END }
`);
fs.writeFileSync(path.join(dir, "parent.yaml"), `
name: parent
version: 1.0.0
entry: items
nodes:
  - { id: items, kind: script, op: builtin.values, with: { values: [x, y] } }
  - { id: next, kind: script, op: list.next, maxVisits: 5, with: { over: items.values } }
  - { id: review, kind: call, workflow: child, maxVisits: 5, input: { pick: "{{state.next.item}}" } }
edges:
  - { from: items, to: next }
  - { from: next, to: review, when: "next.done == false" }
  - { from: next, to: END, when: "next.done == true" }
  - { from: review, to: next }
`);
fs.writeFileSync(path.join(dir, "list-child.yaml"), `
name: list-child
version: 1.0.0
entry: ask
nodes:
  - id: ask
    kind: interrupt
    question: { id: q-list, text: "List {{input.names.length}}: {{#input.names}}{{.}} {{/input.names}}", allowed: [ok] }
edges:
  - { from: ask, to: END }
`);
fs.writeFileSync(path.join(dir, "list-parent.yaml"), `
name: list-parent
version: 1.0.0
entry: review
nodes:
  - id: review
    kind: call
    workflow: list-child
    input: { names: '["a","b"]' }
edges:
  - { from: review, to: END }
`);
fs.writeFileSync(path.join(dir, "leaf.yaml"), `
name: leaf
version: 1.0.0
entry: ask
nodes:
  - id: ask
    kind: interrupt
    question: { id: q-leaf, text: "Leaf", allowed: [go, halt] }
edges:
  - { from: ask, to: END }
`);
fs.writeFileSync(path.join(dir, "outer-child.yaml"), `
name: outer-child
version: 1.0.0
entry: inner
nodes:
  - { id: inner, kind: call, workflow: leaf }
  - { id: probe, kind: script, op: builtin.pass }
  - { id: took, kind: script, op: builtin.pass }
edges:
  - { from: inner, to: probe }
  - { from: probe, to: took, when: 'inner.ask.answer == "go"' }
  - { from: probe, to: END, when: 'inner.ask.answer != "go"' }
  - { from: took, to: END }
`);
fs.writeFileSync(path.join(dir, "outer-parent.yaml"), `
name: outer-parent
version: 1.0.0
entry: outer
nodes:
  - { id: outer, kind: call, workflow: outer-child }
edges:
  - { from: outer, to: END }
`);
process.env.FACTORY_WORKFLOWS_DIR = dir;

test("a call runs another workflow once per loop item with its own input, state and question ids", async () => {
    const { Factory } = await import("../src/engine.ts");
  const factory = new Factory(tempDir("factory-call-"), { backend: "delegate" });
  const { run } = factory.start("call twice", undefined, { workflow: "parent" });
  factory.confirm(run.runId);
  let current: any = await runReaches(factory, run.runId, "waiting_for_user");
  assert.equal(current.pendingQuestion.id, "review#1:q-pick");
  assert.equal(current.pendingQuestion.text, "Pick for x");
  factory.answer(run.runId, "review#1:q-pick", "a");
  current = await runReaches(factory, run.runId, "waiting_for_user");
  assert.equal(current.pendingQuestion.id, "review#2:q-pick");
  assert.equal(current.pendingQuestion.text, "Pick for y");
  assert.equal(current.state.review.ask, undefined, "a new call starts with empty state");
  factory.answer(run.runId, "review#2:q-pick", "b");
  current = await runReaches(factory, run.runId, "done");
  assert.deepEqual(current.state.review.ask, { answer: "b" });
  assert.equal(current.state.next.done, true);
});

test("a step of a parent scope reads the answer of a call made inside it", async () => {
  const { Factory } = await import("../src/engine.ts");
  const factory = new Factory(tempDir("factory-call-nested-"), { backend: "delegate" });
  const { run } = factory.start("nested call", undefined, { workflow: "outer-parent" });
  factory.confirm(run.runId);
  const current: any = await runReaches(factory, run.runId, "waiting_for_user");
  assert.equal(current.pendingQuestion.id, "outer/inner#1:q-leaf");
  factory.answer(run.runId, current.pendingQuestion.id, "go");
  const done: any = await runReaches(factory, run.runId, "done");
  assert.deepEqual(done.state["outer/inner"].ask, { answer: "go" });
  assert.equal(done.state.outer.took.passed, true, "the parent scope saw the nested answer and took the branch");
});

test("a call input that renders a JSON array reaches the child as an array", async () => {
  const { Factory } = await import("../src/engine.ts");
  const factory = new Factory(tempDir("factory-call-list-"), { backend: "delegate" });
  const { run } = factory.start("call with a list", undefined, { workflow: "list-parent" });
  factory.confirm(run.runId);
  const current: any = await runReaches(factory, run.runId, "waiting_for_user");
  assert.equal(current.pendingQuestion.text, "List 2: a b ");
  factory.answer(run.runId, current.pendingQuestion.id, "ok");
  await runReaches(factory, run.runId, "done");
});
