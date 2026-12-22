import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publishFile = path.join(repoRoot, "factory", "workflows", "olko-skill-sync-publish.yaml");
const source = fs.readFileSync(publishFile, "utf8");
const CATALOG = "node --test scripts/*.test.mjs";

/** The text of one node: its item up to the next node item. */
function nodeText(id) {
  const start = source.indexOf(`  - id: ${id}\n`);
  assert.notEqual(start, -1, `the publish workflow declares the ${id} node`);
  const rest = source.slice(start);
  const end = rest.indexOf("\n  - id: ", 1);
  return end === -1 ? rest : rest.slice(0, end);
}

function nodeDescription(block) {
  const match = /^ {4}description: "(.+)"$/m.exec(block);
  assert.ok(match, "the node declares a description");
  return match[1];
}

const validate = nodeText("validate");

test("the publish validate prompt runs the full catalog evaluation whenever the marketplace changed", () => {
  assert.ok(validate.includes(CATALOG), `the validate prompt runs ${CATALOG}`);
  assert.match(validate, /When any marketplace file changed:[^\n]*the affected Node tests, then in addition the full catalog evaluation/);
  assert.match(validate, /When any marketplace file changed:[^\n]*`node --test scripts\/\*\.test\.mjs` from the marketplace root/);
});

test("a failed full catalog evaluation is counted in failed and blocks the publish question and pull request", () => {
  assert.match(validate, /A non-zero exit of the full catalog evaluation is a failed check/);
  assert.match(validate, /failed check:[^\n]*it blocks the publish question and the pull request/);
  assert.match(validate, /count it in `failed`/);
  assert.match(validate, /name it in `summary` as FAIL/);
  assert.match(validate, /parse: \{ json: \[[^\]]*failed\] \}/, "the node parses the failed count it is asked to report");
});

test("the validate node and workflow descriptions name the full catalog evaluation", () => {
  const node = nodeDescription(validate);
  assert.ok(node.includes("full catalog evaluation"), `validate node description names it: ${node}`);
  assert.match(node, /whenever the marketplace changed/);
  assert.match(node, /non-zero exit blocks the publish question and the pull request/);

  const workflow = /^description: "(.+)"$/m.exec(source);
  assert.ok(workflow, "the workflow declares a description");
  assert.ok(workflow[1].includes("full catalog evaluation"), "the workflow description names the full catalog evaluation");
  assert.match(workflow[1], /whenever the marketplace changed/);
  assert.ok(workflow[1].includes(CATALOG), "the workflow description names the catalog command");
});

test("the publish workflow keeps its name, version and entry", () => {
  assert.match(source, /^name: olko-skill-sync-publish$/m);
  assert.match(source, /^version: 0\.8\.0$/m);
  assert.match(source, /^entry: [a-z0-9-]+$/m);
});
