import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const agentFile = path.join(repoRoot, "agents", "opencode", "olko-implementation-orchestrator.md");
const prompt = fs.readFileSync(agentFile, "utf8");

function block(heading) {
  const lines = prompt.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().startsWith(heading));
  assert.notEqual(start, -1, `prompt is missing a '${heading}' block`);
  const rest = lines.slice(start);
  const end = rest.findIndex((line, index) => index > 0 && line.trim() === "");
  return rest.slice(0, end === -1 ? rest.length : end).join(" ");
}

test("delivery runs without owner input and stops only at the two human gates", () => {
  const autonomy = block("DELIVERY AUTONOMY");
  for (const step of ["commit", "push", "pull request", "CI watch", "PR-feedback"]) {
    assert.ok(autonomy.includes(step), `autonomy must name ${step}`);
  }
  assert.match(autonomy, /WITHOUT asking the owner/);
  assert.match(autonomy, /interrupted ONLY at the two human gates/);
  assert.match(autonomy, /8b/);
  assert.match(autonomy, /8c/);
  assert.match(autonomy, /NOT confirmations/);
});

test("commit, CI watch and plan removal are no longer listed as confirmations", () => {
  assert.doesNotMatch(
    prompt,
    /operational confirmations \(commit/,
    "commit must never be offered as a confirmation again",
  );
  assert.doesNotMatch(prompt, /Feature-plan removal, CI watch/);
  assert.doesNotMatch(prompt, /approval, 8c inspection, Feature-plan removal/);
});

test("only the human gates and the adapter merge gate remain confirmations", () => {
  const confirmations = block("The remaining operational confirmations");
  assert.match(confirmations, /8b/);
  assert.match(confirmations, /8c/);
  assert.match(confirmations, /merge-gate/);
  assert.doesNotMatch(confirmations, /\bcommit\b/i);
  assert.doesNotMatch(confirmations, /feature-plan/i);
});

test("merge stays delegated behind the merge gate", () => {
  assert.match(prompt, /MERGE GATE \(HARD STOP\)/);
  assert.match(prompt, /only `olko-worktree-lifecycle-manager` performs it/);
});

test("business scope and trade-offs still go through the question gate", () => {
  assert.match(block("DELIVERY AUTONOMY"), /USER QUESTION GATE/);
  assert.match(prompt, /USER QUESTION GATE \(HARD\)/);
});
