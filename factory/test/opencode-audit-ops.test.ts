import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tempDir } from "./helpers/temp.ts";
import { OPERATIONS } from "../src/ops.ts";
import { missingField, OPERATION_CONTRACTS } from "../src/contract.ts";
import { checkWorkflow } from "../src/validate-workflows.ts";

interface Audit {
  blocks: { id: string; file: string; chars: number; tokens: number; owner: string }[];
  findings: unknown[];
  total: number;
  fixedTokens: number;
  memoryTokens: number;
  onDemandTokens: number;
  unmeasured: string[];
}

interface Comparison {
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  savedPercent: number;
  improved: boolean;
}

const FACTORY_ROOT = path.resolve(import.meta.dirname, "..");
const WORKFLOW_NAME = "audit-subject";
const AGENTS_TEXT = `# Project rules\n\n${"a".repeat(80)}\n`;
const AGENT_TEXT = ["---", "description: Reviews plans.", "permission:", "  skill:", '    "*": deny', "---", "", "agent body", ""].join("\n");
const WORKFLOW_TEXT = `name: ${WORKFLOW_NAME}
version: 0.1.0
description: "The workflow the operations measure."
entry: review
roles:
  reviewer: medium
nodes:
  - id: review
    description: "Reviews the plan."
    kind: llm
    role: reviewer
    agent: olko-review
    prompt: review
edges:
  - { from: review, to: END }
`;

const CHECK_WORKFLOW = `name: audit-check
version: 0.1.0
description: "Reads the state the two audit operations set."
source: "factory/test/opencode-audit-ops.test.ts"
entry: before
nodes:
  - id: before
    description: "Measures the project."
    kind: script
    op: builtin.opencodeAudit
    with: { project: "{{input.project}}", workflow: "{{input.workflow}}" }
  - id: after
    description: "Measures the project again."
    kind: script
    op: builtin.opencodeAudit
    with: { project: "{{input.project}}", workflow: "{{input.workflow}}" }
  - id: compare
    description: "Compares both audits."
    kind: script
    op: builtin.opencodeCompare
    with: { before: before, after: after }
  - id: route
    description: "Reads the audit totals and the saved tokens."
    kind: script
    op: builtin.pass
    with: { note: "{{state.before.fixedTokens}} fixed + {{state.before.memoryTokens}} memory, {{state.before.onDemandTokens}} on demand; {{state.after.total}} after; {{state.compare.savedTokens}} saved" }
edges:
  - { from: before, to: after }
  - { from: after, to: compare }
  - { from: compare, to: route }
  - { from: route, to: END }
`;

function writeFile(root: string, relative: string, text: string): string {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function fixture() {
  const root = tempDir("factory-opencode-audit-ops-");
  const projectDir = path.join(root, "project");
  const workflowsDir = path.join(root, "workflows");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(workflowsDir, { recursive: true });
  const agents = writeFile(projectDir, "AGENTS.md", AGENTS_TEXT);
  const agent = writeFile(projectDir, ".opencode/agents/olko-review.md", AGENT_TEXT);
  writeFile(workflowsDir, `${WORKFLOW_NAME}.yaml`, WORKFLOW_TEXT);
  return { root, projectDir, workflowsDir, agents, agent };
}

const FIXTURE = fixture();

function operation(name: string) {
  const found = OPERATIONS[name];
  assert.equal(typeof found, "function", `${name} is registered in OPERATIONS`);
  return found;
}

test("opencodeAudit stores the audit with its layer totals and opencodeCompare reads two state paths", async () => {
  process.env.FACTORY_WORKFLOWS_DIR = FIXTURE.workflowsDir;
  const audit = operation("builtin.opencodeAudit");
  assert.ok(audit);

  const measured = await audit({
    args: { project: "{{input.project}}", workflow: "{{input.workflow}}" },
    state: {},
    input: { project: FIXTURE.projectDir, workflow: WORKFLOW_NAME },
    answers: {},
    exec: undefined,
  });
  const stored = measured.state as Audit;
  assert.equal(typeof stored.total, "number", "the audit total is stored");
  assert.ok(Array.isArray(stored.blocks) && stored.blocks.length > 0, "the audit blocks are stored");
  assert.ok(Array.isArray(stored.findings), "the audit findings are stored");
  assert.ok(Array.isArray(stored.unmeasured), "the audit unmeasured list is stored");
  assert.equal(typeof stored.fixedTokens, "number", "the fixed tokens are stored");
  assert.equal(typeof stored.memoryTokens, "number", "the memory tokens are stored");
  assert.equal(typeof stored.onDemandTokens, "number", "the on-demand tokens are stored");
  assert.equal(stored.total, stored.fixedTokens + stored.memoryTokens, "the total holds the fixed and memory content");
  assert.match(String(measured.output), /fixed/i, "the output names the fixed tokens");
  assert.match(String(measured.output), /memory/i, "the output names the memory tokens");

  const agentsBlock = stored.blocks.find((block) => block.file === FIXTURE.agents);
  assert.ok(agentsBlock, "the audit measured the project AGENTS.md");
  assert.equal(agentsBlock.file, FIXTURE.agents, "the rendered path keeps its slashes and is not HTML-escaped");
  assert.equal(agentsBlock.file.includes("&#x2F;"), false, "a slash in a rendered path is not escaped");

  const compare = operation("builtin.opencodeCompare");
  assert.ok(compare);

  const compared = await compare({
    args: { before: "measure-before", after: "measure-after" },
    state: {
      "measure-before": { blocks: [], findings: [], total: 1000, fixedTokens: 1000, memoryTokens: 0, onDemandTokens: 0, unmeasured: [] },
      "measure-after": { blocks: [], findings: [], total: 800, fixedTokens: 800, memoryTokens: 0, onDemandTokens: 0, unmeasured: [] },
    },
    input: {},
    answers: {},
    exec: undefined,
  });
  assert.deepEqual(compared.state as Comparison, { beforeTokens: 1000, afterTokens: 800, savedTokens: 200, savedPercent: 20, improved: true });
});

test("the audit contracts hold the layer totals and the block fields", () => {
  const auditContract = OPERATION_CONTRACTS["builtin.opencodeAudit"]!;
  for (const segments of [["total"], ["fixedTokens"], ["memoryTokens"], ["onDemandTokens"], ["blocks", "layer"], ["blocks", "agents"], ["blocks", "onDemandChars"]]) {
    assert.equal(missingField(auditContract, segments), null, `the audit contract holds ${segments.join(".")}`);
  }
  assert.equal(missingField(auditContract, ["absent"]), "absent", "the audit contract rejects an absent field");
  assert.ok(OPERATION_CONTRACTS["builtin.opencodeCompare"], "builtin.opencodeCompare has a contract");
});

test("a workflow reading the new audit totals passes workflow validation", () => {
  const dir = tempDir("factory-opencode-audit-ops-workflows-");
  fs.writeFileSync(path.join(dir, "audit-check.yaml"), CHECK_WORKFLOW);

  assert.ok(OPERATION_CONTRACTS["builtin.opencodeAudit"], "builtin.opencodeAudit has a contract");
  assert.equal(missingField(OPERATION_CONTRACTS["builtin.opencodeCompare"]!, ["savedTokens"]), null, "the compare contract holds savedTokens");
  assert.equal(missingField(OPERATION_CONTRACTS["builtin.opencodeCompare"]!, ["absent"]), "absent", "the compare contract rejects an absent field");

  const check = checkWorkflow(dir, "audit-check", () => true);
  assert.equal(check.ok, true, check.errors.join("; "));
});

test("importing the operations does not load the audit module", () => {
  const dir = tempDir("factory-opencode-audit-import-");
  const script = path.join(dir, "probe.mjs");
  fs.writeFileSync(
    script,
    [
      'import { registerHooks } from "node:module";',
      'import path from "node:path";',
      'import { pathToFileURL } from "node:url";',
      "const loaded = [];",
      "registerHooks({",
      "  resolve(specifier, context, next) {",
      "    const result = next(specifier, context);",
      '    if (result.url?.endsWith("/opencode-audit.ts")) loaded.push(result.url);',
      "    return result;",
      "  },",
      "});",
      'await import(pathToFileURL(path.join(process.argv[2], "src", "ops.ts")).href);',
      "console.log(JSON.stringify(loaded));",
    ].join("\n"),
  );

  const run = spawnSync(process.execPath, [script, FACTORY_ROOT], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [], "builtin.opencodeAudit reaches the audit through a deferred import");
});
