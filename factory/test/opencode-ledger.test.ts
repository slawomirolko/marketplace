/**
 * The step ledger (AC12): one entry per workflow step, keyed by workflow and step, with the audit totals,
 * the delta against the previous step of the same workflow and one verdict. The CLI records a step only
 * with --approved, because a recorded step is a change the user has seen and accepted.
 *
 * Assumed contract:
 *   recordAuditStep({ ledger, workflow, step, audit, note? }) writes or replaces one entry in `ledger`.
 *   readAuditLedger({ ledger, workflow }) returns the steps of that workflow in insertion order, each with
 *   `deltaTokens` and `verdict` (first | improved | worse | unchanged).
 *   The CLI default ledger is <project>/.factory/opencode-steps.json.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tempDir } from "./helpers/temp.ts";

interface LedgerAudit {
  blocks: unknown[];
  findings: unknown[];
  total: number;
  fixedTokens: number;
  memoryTokens: number;
  onDemandTokens: number;
  unmeasured: string[];
}

interface LedgerEntry {
  workflow?: string;
  step: string;
  fixedTokens: number;
  memoryTokens: number;
  onDemandTokens: number;
  totalTokens: number;
  blocks: number;
  findings: number;
  recordedAt: string;
  note?: string | null;
  deltaTokens: number;
  verdict: string;
}

interface LedgerModule {
  recordAuditStep: (input: { ledger: string; workflow: string; step: string; audit: LedgerAudit; note?: string }) => unknown;
  readAuditLedger: (input: { ledger: string; workflow: string }) => unknown;
}

const LEDGER_MODULE = new URL("../src/opencode-ledger.ts", import.meta.url).href;
const AUDIT_MODULE = path.resolve(import.meta.dirname, "../src/opencode-audit.ts");

async function loadLedger(): Promise<LedgerModule> {
  let loaded: Record<string, unknown> = {};
  try {
    loaded = (await import(LEDGER_MODULE)) as Record<string, unknown>;
  } catch (error) {
    assert.fail(`factory/src/opencode-ledger.ts must load: ${error instanceof Error ? error.message : String(error)}`);
  }
  const recordAuditStep = loaded.recordAuditStep;
  const readAuditLedger = loaded.readAuditLedger;
  assert.equal(typeof recordAuditStep, "function", "factory/src/opencode-ledger.ts exports recordAuditStep");
  assert.equal(typeof readAuditLedger, "function", "factory/src/opencode-ledger.ts exports readAuditLedger");
  return { recordAuditStep: recordAuditStep as LedgerModule["recordAuditStep"], readAuditLedger: readAuditLedger as LedgerModule["readAuditLedger"] };
}

function auditOf(total: number, { blocks = 0, findings = 0, memory = 100, onDemand = 42 }: { blocks?: number; findings?: number; memory?: number; onDemand?: number } = {}): LedgerAudit {
  return {
    blocks: Array.from({ length: blocks }, (_, index) => ({ id: `block-${index}`, file: `file-${index}`, chars: 4, tokens: 1, owner: "project-local" })),
    findings: Array.from({ length: findings }, (_, index) => ({ rule: `rule-${index}`, file: `file-${index}`, detail: "detail", severity: "info", estTokens: 0 })),
    total,
    fixedTokens: total - memory,
    memoryTokens: memory,
    onDemandTokens: onDemand,
    unmeasured: [],
  };
}

function stepsOf(read: unknown): LedgerEntry[] {
  if (Array.isArray(read)) return read as LedgerEntry[];
  const nested = (read as { steps?: unknown } | null)?.steps;
  assert.ok(Array.isArray(nested), "readAuditLedger returns the steps as an array");
  return nested as LedgerEntry[];
}

test("records one entry with the audit totals, the block and finding counts and the first verdict", async () => {
  const ledger = path.join(tempDir("factory-ledger-record-"), "opencode-steps.json");
  const { readAuditLedger } = await loadLedger();
  const workflow = "olko-review";

  const { recordAuditStep } = await loadLedger();
  await recordAuditStep({ ledger, workflow, step: "m1-scope", audit: auditOf(1000, { blocks: 3, findings: 2, memory: 200, onDemand: 77 }) });

  const steps = stepsOf(await readAuditLedger({ ledger, workflow }));
  assert.equal(steps.length, 1, "one recorded step reads back");
  const entry = steps[0]!;
  assert.equal(entry.step, "m1-scope");
  assert.equal(entry.fixedTokens, 800, "fixed tokens come from the audit");
  assert.equal(entry.memoryTokens, 200, "memory tokens come from the audit");
  assert.equal(entry.onDemandTokens, 77, "on-demand tokens come from the audit");
  assert.equal(entry.totalTokens, 1000, "the entry keeps the audit total");
  assert.equal(entry.blocks, 3, "blocks are stored as a count, not the list");
  assert.equal(entry.findings, 2, "findings are stored as a count, not the list");
  assert.equal(typeof entry.recordedAt, "string", "the entry records when it was measured");
  assert.equal(Number.isNaN(Date.parse(entry.recordedAt)), false, `recordedAt is a parseable timestamp (${entry.recordedAt})`);
  assert.equal(entry.note ?? null, null, "an entry without a note has no note");
  assert.equal(entry.verdict, "first", "the first step of a workflow has the first verdict");
});

test("verdicts each step against the previous step of the same workflow", async () => {
  const ledger = path.join(tempDir("factory-ledger-delta-"), "opencode-steps.json");
  const { readAuditLedger } = await loadLedger();
  const { recordAuditStep } = await loadLedger();

  await recordAuditStep({ ledger, workflow: "olko-review", step: "m1-scope", audit: auditOf(1000) });
  await recordAuditStep({ ledger, workflow: "olko-review", step: "m2-skills", audit: auditOf(700) });
  await recordAuditStep({ ledger, workflow: "olko-review", step: "m3-mcp", audit: auditOf(700) });
  await recordAuditStep({ ledger, workflow: "olko-review", step: "m4-memory", audit: auditOf(950) });
  await recordAuditStep({ ledger, workflow: "other-workflow", step: "m1-scope", audit: auditOf(500) });
  await recordAuditStep({ ledger, workflow: "other-workflow", step: "m2-skills", audit: auditOf(600) });

  const steps = stepsOf(await readAuditLedger({ ledger, workflow: "olko-review" }));
  assert.deepEqual(steps.map((entry) => entry.step), ["m1-scope", "m2-skills", "m3-mcp", "m4-memory"], "the steps keep their insertion order");
  assert.deepEqual(steps.map((entry) => entry.verdict), ["first", "improved", "unchanged", "worse"]);
  assert.equal(steps[0]!.deltaTokens, 0, "the first step has no previous step");
  assert.equal(steps[1]!.deltaTokens, -300, "a smaller total reads as a negative delta");
  assert.equal(steps[2]!.deltaTokens, 0, "the same total reads as no delta");
  assert.equal(steps[3]!.deltaTokens, 250, "a larger total reads as a positive delta");

  const other = stepsOf(await readAuditLedger({ ledger, workflow: "other-workflow" }));
  assert.deepEqual(other.map((entry) => entry.step), ["m1-scope", "m2-skills"], "another workflow keeps its own steps");
  assert.deepEqual(other.map((entry) => entry.verdict), ["first", "worse"], "the other workflow has its own first step");
  assert.equal(other[1]!.deltaTokens, 100, "the other workflow's delta is against its own previous step");
});

test("re-recording a step replaces that entry, keeps its place and recomputes the following deltas", async () => {
  const ledger = path.join(tempDir("factory-ledger-replace-"), "opencode-steps.json");
  const { readAuditLedger } = await loadLedger();
  const { recordAuditStep } = await loadLedger();

  await recordAuditStep({ ledger, workflow: "olko-review", step: "m1-scope", audit: auditOf(1000, { blocks: 1 }) });
  await recordAuditStep({ ledger, workflow: "olko-review", step: "m5-optimizer", audit: auditOf(800, { blocks: 1 }) });
  await recordAuditStep({ ledger, workflow: "olko-review", step: "m1-scope", audit: auditOf(600, { blocks: 4 }), note: "re-measured" });

  const steps = stepsOf(await readAuditLedger({ ledger, workflow: "olko-review" }));
  assert.deepEqual(steps.map((entry) => entry.step), ["m1-scope", "m5-optimizer"], "a repeated label replaces its entry instead of appending one");
  assert.equal(steps.length, 2, "the repeated label leaves one entry");
  assert.equal(steps[0]!.totalTokens, 600, "the replaced entry keeps the newer total");
  assert.equal(steps[0]!.blocks, 4, "the replaced entry keeps the newer counts");
  assert.equal(steps[0]!.note, "re-measured", "the replaced entry keeps the newer note");
  assert.equal(steps[0]!.verdict, "first", "the replaced first step still has no previous step");
  assert.equal(steps[1]!.deltaTokens, 200, "the following step is re-deltaed against the replaced total");
  assert.equal(steps[1]!.verdict, "worse");
});

test("a missing ledger file is empty and a malformed file names its path", async () => {
  const root = tempDir("factory-ledger-malformed-");
  const missing = path.join(root, "no-such-ledger.json");
  const malformed = path.join(root, "opencode-steps.json");
  const { readAuditLedger } = await loadLedger();

  assert.deepEqual(stepsOf(await readAuditLedger({ ledger: missing, workflow: "olko-review" })), [], "a missing ledger reads as an empty one");

  fs.writeFileSync(malformed, '{ "steps": [\n');
  assert.throws(
    () => readAuditLedger({ ledger: malformed, workflow: "olko-review" }),
    (error: unknown) => error instanceof Error && error.message.includes(malformed),
    "a malformed ledger throws with its path",
  );
});

function cliFixture(prefix: string) {
  const root = tempDir(prefix);
  const projectDir = path.join(root, "project");
  const workflowsDir = path.join(root, "workflows");
  fs.mkdirSync(path.join(projectDir, ".opencode", "agents"), { recursive: true });
  fs.mkdirSync(workflowsDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, "AGENTS.md"), `# Project rules\n\n${"a".repeat(120)}\n`);
  fs.writeFileSync(path.join(projectDir, ".opencode", "agents", "olko-review.md"), ["---", "description: Reviews a change.", "permission:", "  skill:", '    "*": deny', "---", "", "review body", ""].join("\n"));
  fs.writeFileSync(path.join(workflowsDir, "ledger-subject.yaml"), `name: ledger-subject
version: 0.1.0
description: "The workflow the step ledger records."
entry: review
roles:
  reviewer: medium
nodes:
  - id: review
    description: "Reviews the change."
    kind: llm
    role: reviewer
    agent: olko-review
    prompt: review
edges:
  - { from: review, to: END }
`);
  return { projectDir, workflowsDir, ledger: path.join(projectDir, ".factory", "opencode-steps.json") };
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [AUDIT_MODULE, ...args], { encoding: "utf8" });
}

function approvalSteps(file: string): string[] {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  const list = Array.isArray(parsed) ? parsed : (parsed as { approvals?: unknown } | null)?.approvals;
  assert.ok(Array.isArray(list), `the approvals file ${file} holds a list`);
  return (list as unknown[]).map((item) => (typeof item === "string" ? item : String((item as { step?: unknown } | null)?.step ?? "")));
}

test("the CLI refuses a step without --approved and writes it after printing with the flag", async () => {
  const fixture = cliFixture("factory-ledger-cli-");
  const base = ["--project", fixture.projectDir, "--workflow", "ledger-subject", "--workflows-dir", fixture.workflowsDir];

  const refused = runCli([...base, "--step", "m1-scope", "--note", "not approved"]);
  assert.notEqual(refused.status, 0, `a step without --approved fails (stdout: ${refused.stdout})`);
  assert.match(`${refused.stderr}${refused.stdout}`, /approved/i, "the refusal says the step needs --approved");
  assert.equal(fs.existsSync(fixture.ledger), false, "a refused step writes no ledger file");
  assert.equal(fs.existsSync(path.join(fixture.projectDir, ".factory", "opencode-approvals.json")), false, "a refused step records no approval either");

  const recorded = runCli([...base, "--step", "m1-scope", "--approved", "--note", "first look"]);
  assert.equal(recorded.status, 0, recorded.stderr);
  const printed = JSON.parse(recorded.stdout) as { total?: unknown; blocks?: unknown };
  assert.equal(typeof printed.total, "number", "the report is printed as before");
  assert.ok(Array.isArray(printed.blocks), "the printed report keeps its blocks");
  assert.ok(fs.existsSync(fixture.ledger), "the step is recorded at the default <project>/.factory/opencode-steps.json path");
  const approvals = path.join(fixture.projectDir, ".factory", "opencode-approvals.json");
  assert.ok(fs.existsSync(approvals), "--approved also feeds <project>/.factory/opencode-approvals.json");
  assert.deepEqual(approvalSteps(approvals), ["m1-scope"], "the approval file names the approved step");

  const { readAuditLedger } = await loadLedger();
  const steps = stepsOf(await readAuditLedger({ ledger: fixture.ledger, workflow: "ledger-subject" }));
  assert.equal(steps.length, 1, "the CLI records one step");
  assert.equal(steps[0]!.step, "m1-scope");
  assert.equal(steps[0]!.note, "first look", "the note reaches the ledger");
  assert.equal(steps[0]!.totalTokens, printed.total, "the recorded total is the printed audit total");
});

test("the CLI --ledger flag writes the entry to that file", async () => {
  const fixture = cliFixture("factory-ledger-cli-custom-");
  const custom = path.join(tempDir("factory-ledger-cli-custom-file-"), "steps.json");
  const run = runCli(["--project", fixture.projectDir, "--workflow", "ledger-subject", "--workflows-dir", fixture.workflowsDir, "--step", "m2-skills", "--approved", "--ledger", custom]);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(fs.existsSync(custom), `the step is written to ${custom}`);
  assert.equal(fs.existsSync(fixture.ledger), false, "the default ledger stays untouched when --ledger is passed");

  const { readAuditLedger } = await loadLedger();
  const steps = stepsOf(await readAuditLedger({ ledger: custom, workflow: "ledger-subject" }));
  assert.deepEqual(steps.map((entry) => entry.step), ["m2-skills"]);
});
