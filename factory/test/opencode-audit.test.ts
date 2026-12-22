import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tempDir } from "./helpers/temp.ts";

interface AuditBlock {
  id: string;
  file: string;
  chars: number;
  tokens: number;
  owner: "marketplace" | "project-local";
}

interface AuditFinding {
  rule: string;
  file: string;
  detail: string;
  severity: string;
  estTokens: number;
}

interface Audit {
  blocks: AuditBlock[];
  findings: AuditFinding[];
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

interface AuditModule {
  auditOpenCode: (input: { projectDir: string; workflow: string; workflowsDir: string }) => Audit;
  compareAudits: (before: Audit, after: Audit) => Comparison;
  charToTokens: (chars: number) => number;
}

const AUDIT_MODULE = path.resolve(import.meta.dirname, "../src/opencode-audit.ts");

async function loadAudit(): Promise<AuditModule> {
  const loaded = (await import("../src/opencode-audit.ts")) as AuditModule;
  for (const name of ["auditOpenCode", "compareAudits", "charToTokens"] as const) {
    assert.equal(typeof loaded[name], "function", `opencode-audit.ts exports ${name}`);
  }
  return loaded;
}

const WORKFLOW_NAME = "audit-subject";
const AGENTS_TEXT = `# Project rules\n\n## Memory\n\n${"m".repeat(4000)}\n\n## Rules\n\n${"a".repeat(160)}\n`;
const OPENCODE_TEXT = `${JSON.stringify({ mcp: { docs: { type: "remote", url: "https://example.com/mcp" } } }, null, 2)}\n`;
const MEMORY_TEXT = `# Memory\n\n${"m".repeat(4000)}\n`;
const REVIEW_AGENT_TEXT = [
  "---",
  "description: Reviews plans and code.",
  "permission:",
  "  skill:",
  '    "*": deny',
  "    olko-lint: allow",
  "---",
  "",
  "# Review agent",
  "",
  "r".repeat(60),
  "",
].join("\n");
const LOCAL_AGENT_TEXT = [
  "---",
  "description: A project-local helper.",
  "permission:",
  "  skill:",
  "    olko-lint: allow",
  "---",
  "",
  "# Local helper",
  "",
  "h".repeat(50),
  "",
].join("\n");
const LINT_DESCRIPTION = "Lints the source tree for unused imports";
const OTHER_DESCRIPTION = "Formats the project files with the local rules";
const LINT_SKILL_TEXT = ["---", "name: olko-lint", `description: ${LINT_DESCRIPTION}`, "---", "", "l".repeat(40), ""].join("\n");
const OTHER_SKILL_TEXT = ["---", "name: other-tool", `description: ${OTHER_DESCRIPTION}`, "---", "", "o".repeat(40), ""].join("\n");
const WORKFLOW_TEXT = `name: ${WORKFLOW_NAME}
version: 0.1.0
description: "The workflow the audit measures."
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
  - id: lint
    description: "Promotes a skill to an agent."
    kind: llm
    role: reviewer
    skill: olko-lint
    prompt: lint
  - id: missing
    description: "Names an agent with no installed file."
    kind: llm
    role: reviewer
    agent: olko-missing
    prompt: missing
edges:
  - { from: review, to: lint }
  - { from: lint, to: missing }
  - { from: missing, to: END }
`;

function writeFile(root: string, relative: string, text: string): string {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function fixture() {
  const root = tempDir("factory-opencode-audit-");
  const projectDir = path.join(root, "project");
  const workflowsDir = path.join(root, "workflows");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(workflowsDir, { recursive: true });
  const files = {
    agents: writeFile(projectDir, "AGENTS.md", AGENTS_TEXT),
    opencode: writeFile(projectDir, "opencode.json", OPENCODE_TEXT),
    memory: writeFile(projectDir, ".opencode/memory/rules.md", MEMORY_TEXT),
    reviewAgent: writeFile(projectDir, ".opencode/agents/olko-review.md", REVIEW_AGENT_TEXT),
    localAgent: writeFile(projectDir, ".opencode/agents/local-helper.md", LOCAL_AGENT_TEXT),
    lintSkill: writeFile(projectDir, ".agents/skills/olko-lint/SKILL.md", LINT_SKILL_TEXT),
    otherSkill: writeFile(projectDir, ".agents/skills/other-tool/SKILL.md", OTHER_SKILL_TEXT),
    workflow: writeFile(workflowsDir, `${WORKFLOW_NAME}.yaml`, WORKFLOW_TEXT),
  };
  return { root, projectDir, workflowsDir, files };
}

const FIXTURE = fixture();

function blockFor(audit: Audit, file: string): AuditBlock {
  const block = audit.blocks.find((candidate) => candidate.file === file);
  assert.ok(block, `a block for ${file} is measured`);
  return block;
}

test("measures the file-backed blocks and the token total of one workflow", async () => {
  const { auditOpenCode } = await loadAudit();

  const audit = auditOpenCode({ projectDir: FIXTURE.projectDir, workflow: WORKFLOW_NAME, workflowsDir: FIXTURE.workflowsDir });

  const expectedFiles = [
    [FIXTURE.files.agents, AGENTS_TEXT.length],
    [FIXTURE.files.opencode, OPENCODE_TEXT.length],
    [FIXTURE.files.memory, MEMORY_TEXT.length],
    [FIXTURE.files.reviewAgent, REVIEW_AGENT_TEXT.length],
    [FIXTURE.files.lintSkill, LINT_SKILL_TEXT.length],
  ] as const;
  for (const [file, chars] of expectedFiles) {
    const block = blockFor(audit, file);
    assert.equal(block.chars, chars, `${file} keeps its exact character count`);
    assert.equal(block.tokens, Math.ceil(chars / 4), `${file} uses the chars/4 estimate`);
    assert.ok(block.id.length > 0, `${file} has an id`);
  }
  assert.equal(audit.total, audit.blocks.reduce((sum, block) => sum + block.tokens, 0), "the total is the sum of the blocks");
});

test("an agent without a skill deny counts the whole catalogue", async () => {
  const { auditOpenCode, charToTokens } = await loadAudit();

  const audit = auditOpenCode({ projectDir: FIXTURE.projectDir, workflow: WORKFLOW_NAME, workflowsDir: FIXTURE.workflowsDir });
  const finding = audit.findings.find((candidate) => candidate.file === FIXTURE.files.localAgent);
  assert.ok(finding, "the agent without \"*\": deny has a finding");
  assert.match(`${finding.rule} ${finding.detail}`, /skill|deny/i);

  const catalogueTokens = [charToTokens(LINT_DESCRIPTION.length + OTHER_DESCRIPTION.length), charToTokens(LINT_DESCRIPTION.length) + charToTokens(OTHER_DESCRIPTION.length)];
  assert.ok(catalogueTokens.includes(finding.estTokens), `the finding counts every installed skill description (${catalogueTokens.join(" or ")}, got ${finding.estTokens})`);
});

test("findings name the file and the rule", async () => {
  const { auditOpenCode } = await loadAudit();

  const audit = auditOpenCode({ projectDir: FIXTURE.projectDir, workflow: WORKFLOW_NAME, workflowsDir: FIXTURE.workflowsDir });
  assert.ok(audit.findings.length >= 4, `the fixture triggers several rules, got ${audit.findings.length}`);
  for (const finding of audit.findings) {
    assert.ok(finding.rule.length > 0, `${finding.file} names its rule`);
    assert.ok(finding.file.length > 0, `${finding.rule} names its file`);
    assert.ok(finding.detail.length > 0, `${finding.rule} on ${finding.file} explains itself`);
    assert.ok(finding.severity.length > 0, `${finding.rule} on ${finding.file} has a severity`);
    assert.ok(fs.existsSync(finding.file), `${finding.rule} reads the exact file ${finding.file}`);
  }

  assert.ok(audit.findings.some((finding) => /memory/i.test(finding.rule)), "the memory rules report a finding");
  assert.ok(audit.findings.some((finding) => finding.file === FIXTURE.files.opencode && /docs/.test(finding.detail)), "the declared MCP server is named");
  assert.ok(audit.findings.some((finding) => finding.file === FIXTURE.files.agents), "the root AGENTS.md has a finding");
  assert.ok(audit.findings.some((finding) => finding.file === FIXTURE.files.workflow && /olko-missing/.test(finding.detail)), "the workflow agent with no installed file is named");
});

test("each block takes its owner from its path and the unmeasured list names the base prompt and the tool schemas", async () => {
  const { auditOpenCode } = await loadAudit();

  const audit = auditOpenCode({ projectDir: FIXTURE.projectDir, workflow: WORKFLOW_NAME, workflowsDir: FIXTURE.workflowsDir });

  assert.equal(blockFor(audit, FIXTURE.files.agents).owner, "project-local");
  assert.equal(blockFor(audit, FIXTURE.files.opencode).owner, "project-local");
  assert.equal(blockFor(audit, FIXTURE.files.memory).owner, "project-local");
  assert.equal(blockFor(audit, FIXTURE.files.localAgent).owner, "project-local");
  assert.equal(blockFor(audit, FIXTURE.files.reviewAgent).owner, "marketplace");
  assert.equal(blockFor(audit, FIXTURE.files.lintSkill).owner, "marketplace");
  assert.equal(blockFor(audit, FIXTURE.files.otherSkill).owner, "project-local");

  assert.ok(Array.isArray(audit.unmeasured), "the unmeasured list is an array");
  assert.ok(audit.unmeasured.some((entry) => /system prompt/i.test(entry)), `the base system prompt is unmeasured (${audit.unmeasured.join("; ")})`);
  assert.ok(audit.unmeasured.some((entry) => /tool schema/i.test(entry)), `the tool schemas are unmeasured (${audit.unmeasured.join("; ")})`);
});

function auditWithTotal(total: number): Audit {
  return { blocks: [], findings: [], total, unmeasured: [] };
}

test("compare reports the saved tokens and percent, and no gain as not improved", async () => {
  const { compareAudits } = await loadAudit();

  const saved = compareAudits(auditWithTotal(1000), auditWithTotal(900));
  assert.deepEqual(saved, { beforeTokens: 1000, afterTokens: 900, savedTokens: 100, savedPercent: 10, improved: true });

  const rounded = compareAudits(auditWithTotal(1000), auditWithTotal(333));
  assert.equal(rounded.savedTokens, 667);
  assert.equal(rounded.savedPercent, 67, "the percent is a rounded integer");

  const worse = compareAudits(auditWithTotal(1000), auditWithTotal(1100));
  assert.deepEqual(worse, { beforeTokens: 1000, afterTokens: 1100, savedTokens: -100, savedPercent: -10, improved: false });
});

test("the CLI prints the audit and the comparison as JSON", () => {
  const before = path.join(tempDir("factory-opencode-audit-cli-"), "before.json");
  const after = path.join(before, "..", "after.json");
  fs.writeFileSync(before, JSON.stringify(auditWithTotal(1000)));
  fs.writeFileSync(after, JSON.stringify(auditWithTotal(750)));

  const auditRun = spawnSync(process.execPath, [AUDIT_MODULE, "--project", FIXTURE.projectDir, "--workflow", WORKFLOW_NAME, "--workflows-dir", FIXTURE.workflowsDir], { encoding: "utf8" });
  assert.equal(auditRun.status, 0, auditRun.stderr);
  const audit = JSON.parse(auditRun.stdout) as Audit;
  assert.ok(audit.blocks.length > 0, "the CLI prints the blocks");
  assert.equal(audit.total, audit.blocks.reduce((sum, block) => sum + block.tokens, 0));

  const compareRun = spawnSync(process.execPath, [AUDIT_MODULE, "--compare", before, after], { encoding: "utf8" });
  assert.equal(compareRun.status, 0, compareRun.stderr);
  assert.deepEqual(JSON.parse(compareRun.stdout), { beforeTokens: 1000, afterTokens: 750, savedTokens: 250, savedPercent: 25, improved: true });
});

test("a skill whose description holds a colon still counts and never fails the audit", async () => {
  const { auditOpenCode, charToTokens } = await loadAudit();
  const root = tempDir("factory-opencode-audit-colon-");
  const marketplace = path.join(root, "marketplace");
  const projectDir = path.join(root, "project");
  const workflowsDir = path.join(root, "workflows");
  const name = "olko-colon-skill";
  const description = "Send one local change upstream. Triggers: 'upstream this skill change', 'olko-marketplace-upstream'.";
  const skillText = ["---", `name: ${name}`, `description: ${description}`, "---", "", "# Colon skill", "", "body", ""].join("\n");

  const source = writeFile(marketplace, path.join("skills", "marketplace", name, "SKILL.md"), skillText);
  writeFile(marketplace, "registry.json", `${JSON.stringify({ skills: [{ name, category: "marketplace", files: ["SKILL.md"] }] }, null, 2)}\n`);
  const installed = writeFile(projectDir, path.join(".agents", "skills", name, "SKILL.md"), fs.readFileSync(source, "utf8"));
  const localAgent = writeFile(projectDir, path.join(".opencode", "agents", "local-helper.md"), LOCAL_AGENT_TEXT);
  writeFile(projectDir, "AGENTS.md", "# Project rules\n");
  writeFile(workflowsDir, `${WORKFLOW_NAME}.yaml`, WORKFLOW_TEXT);

  const result: { audit?: Audit } = {};
  assert.doesNotThrow(() => {
    result.audit = auditOpenCode({ projectDir, workflow: WORKFLOW_NAME, workflowsDir });
  }, "a description with a colon never fails the audit");
  assert.ok(result.audit, "the audit returned a result");
  const audit = result.audit;

  const block = blockFor(audit, installed);
  assert.equal(block.chars, skillText.length, "the colon skill is measured as a block");
  assert.equal(block.owner, "marketplace");

  const catalogue = audit.findings.find((finding) => finding.file === localAgent);
  assert.ok(catalogue, "the unlocked catalogue finding exists");
  assert.equal(catalogue.estTokens, charToTokens(description.length), "the catalogue counts the colon skill description");
  assert.equal(audit.findings.some((finding) => /parse|frontmatter|yaml/i.test(`${finding.rule} ${finding.detail}`)), false, "no finding reports a parse failure");
});
