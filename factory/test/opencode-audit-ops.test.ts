import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "./helpers/temp.ts";
import { OPERATIONS } from "../src/ops.ts";
import { missingField, OPERATION_CONTRACTS } from "../src/contract.ts";
import { checkWorkflow } from "../src/validate-workflows.ts";

interface Audit {
  blocks: { id: string; file: string; chars: number; tokens: number; owner: string }[];
  findings: unknown[];
  total: number;
  unmeasured: string[];
}

interface Comparison {
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  savedPercent: number;
  improved: boolean;
}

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
    with: { note: "{{state.before.total}} -> {{state.after.total}}: {{state.compare.savedTokens}} estimated tokens saved" }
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

test("opencodeAudit stores the audit and opencodeCompare reads two state paths", async () => {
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

  const agentsBlock = stored.blocks.find((block) => block.file === FIXTURE.agents);
  assert.ok(agentsBlock, "the audit measured the project AGENTS.md");
  assert.equal(agentsBlock.file, FIXTURE.agents, "the rendered path keeps its slashes and is not HTML-escaped");
  assert.equal(agentsBlock.file.includes("&#x2F;"), false, "a slash in a rendered path is not escaped");

  const compare = operation("builtin.opencodeCompare");
  assert.ok(compare);

  const compared = await compare({
    args: { before: "measure-before", after: "measure-after" },
    state: {
      "measure-before": { blocks: [], findings: [], total: 1000, unmeasured: [] },
      "measure-after": { blocks: [], findings: [], total: 800, unmeasured: [] },
    },
    input: {},
    answers: {},
    exec: undefined,
  });
  assert.deepEqual(compared.state as Comparison, { beforeTokens: 1000, afterTokens: 800, savedTokens: 200, savedPercent: 20, improved: true });
});

test("a workflow reading both states passes workflow validation", () => {
  const dir = tempDir("factory-opencode-audit-ops-workflows-");
  fs.writeFileSync(path.join(dir, "audit-check.yaml"), CHECK_WORKFLOW);

  assert.ok(OPERATION_CONTRACTS["builtin.opencodeAudit"], "builtin.opencodeAudit has a contract");
  assert.ok(OPERATION_CONTRACTS["builtin.opencodeCompare"], "builtin.opencodeCompare has a contract");
  assert.equal(missingField(OPERATION_CONTRACTS["builtin.opencodeAudit"]!, ["total"]), null, "the audit contract holds total");
  assert.equal(missingField(OPERATION_CONTRACTS["builtin.opencodeCompare"]!, ["savedTokens"]), null, "the compare contract holds savedTokens");
  assert.equal(missingField(OPERATION_CONTRACTS["builtin.opencodeCompare"]!, ["absent"]), "absent", "the compare contract rejects an absent field");

  const check = checkWorkflow(dir, "audit-check", () => true);
  assert.equal(check.ok, true, check.errors.join("; "));
});
