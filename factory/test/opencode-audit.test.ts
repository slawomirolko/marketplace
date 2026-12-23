import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tempDir } from "./helpers/temp.ts";

type AuditLayer = "project-rules" | "skill-catalogue" | "agent-prompt" | "memory";

interface AuditBlock {
  id: string;
  file: string;
  chars: number;
  tokens: number;
  owner: "marketplace" | "project-local";
  layer: AuditLayer;
  agents: string[];
  onDemandChars: number;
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

interface AuditModule {
  auditOpenCode: (input: { projectDir: string; workflow: string; workflowsDir: string }) => Audit;
  compareAudits: (before: Audit, after: Audit) => Comparison;
  charToTokens: (chars: number) => number;
}

const AUDIT_MODULE = path.resolve(import.meta.dirname, "../src/opencode-audit.ts");
const tokensOf = (chars: number): number => Math.ceil(chars / 4);

async function loadAudit(): Promise<AuditModule> {
  const loaded = (await import("../src/opencode-audit.ts")) as unknown as AuditModule;
  for (const name of ["auditOpenCode", "compareAudits", "charToTokens"] as const) {
    assert.equal(typeof loaded[name], "function", `opencode-audit.ts exports ${name}`);
  }
  return loaded;
}

const WORKFLOW_NAME = "audit-subject";
const UNLOCKED_WORKFLOW_NAME = "unlocked-subject";
const NESTED_WORKFLOW_NAME = "nested-subject";

const AGENTS_TEXT = `# Project rules\n\n## Memory\n\n${"m".repeat(4000)}\n\n## Rules\n\n${"a".repeat(160)}\n`;

function agentText(description: string, body: string, permission: string[] = ['    "*": deny']): string {
  return ["---", `description: ${description}`, "permission:", "  skill:", ...permission, "---", body].join("\n");
}

function skillText(name: string, description: string, body: string): string {
  return ["---", `name: ${name}`, `description: ${description}`, "---", body].join("\n");
}

function memoryText(header: Record<string, string> | null, body: string): string {
  const lines = header ? ["---", ...Object.entries(header).map(([key, value]) => `${key}: ${value}`), "---"] : [];
  return [...lines, body].join("\n");
}

const REVIEW_AGENT_BODY = `# Review agent\n\n${"r".repeat(60)}\n`;
const REVIEW_AGENT_TEXT = agentText("Reviews plans and code.", REVIEW_AGENT_BODY, ['    "*": deny', "    olko-sidekick: allow"]);
const LOCAL_AGENT_BODY = `# Local helper\n\n${"h".repeat(50)}\n`;
const LOCAL_AGENT_TEXT = agentText("A project-local helper.", LOCAL_AGENT_BODY, ["    olko-lint: allow"]);

const GROUP_AGENT_BODY = `# Group agent\n\n${"g".repeat(30)}\n`;
const GROUP_AGENT_TEXT = agentText("Runs inside a group step.", GROUP_AGENT_BODY);
const SUB_AGENT_BODY = `# Subgraph agent\n\n${"u".repeat(30)}\n`;
const SUB_AGENT_TEXT = agentText("Runs inside a subgraph step.", SUB_AGENT_BODY);
const CALL_AGENT_BODY = `# Call agent\n\n${"c".repeat(30)}\n`;
const CALL_AGENT_TEXT = agentText("Runs inside a call step.", CALL_AGENT_BODY);
const ONE_AGENT_BODY = `# First paired agent\n\n${"1".repeat(30)}\n`;
const ONE_AGENT_TEXT = agentText("Runs first in a paired step.", ONE_AGENT_BODY);
const TWO_AGENT_BODY = `# Second paired agent\n\n${"2".repeat(30)}\n`;
const TWO_AGENT_TEXT = agentText("Runs second in a paired step.", TWO_AGENT_BODY);

const SIDEKICK_DESCRIPTION = "Answers one project question from the installed docs";
const SIDEKICK_BODY = `# Sidekick\n\n${"k".repeat(80)}\n`;
const SIDEKICK_TEXT = skillText("olko-sidekick", SIDEKICK_DESCRIPTION, SIDEKICK_BODY);
const LINT_DESCRIPTION = "Lints the source tree for unused imports";
const LINT_BODY = `# Lint\n\n${"l".repeat(40)}\n`;
const LINT_TEXT = skillText("olko-lint", LINT_DESCRIPTION, LINT_BODY);
const OTHER_DESCRIPTION = "Formats the project files with the local rules";
const OTHER_BODY = `# Other\n\n${"o".repeat(40)}\n`;
const OTHER_TEXT = skillText("other-tool", OTHER_DESCRIPTION, OTHER_BODY);

const REVIEW_MEMORY = memoryText({ label: "olko-review" }, "m".repeat(4000));
const LINT_MEMORY = memoryText({ label: "olko-lint", limit: "5520" }, "x".repeat(5500));
const STRAY_MEMORY_BODY = "s".repeat(5200);
const STRAY_MEMORY = STRAY_MEMORY_BODY;
const NESTED_MEMORY = "nested memory is not a block\n";

const OPENCODE_TEXT = `${JSON.stringify(
  {
    mcp: { servers: { docs: { type: "remote", url: "https://example.com/mcp" } } },
    plugins: ["opencode-agent-memory@0.3.1"],
  },
  null,
  2,
)}\n`;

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

const UNLOCKED_WORKFLOW_TEXT = `name: ${UNLOCKED_WORKFLOW_NAME}
version: 0.1.0
description: "The workflow of an agent that loads the whole catalogue."
entry: review
roles:
  reviewer: medium
nodes:
  - id: review
    description: "Reviews with the unlocked agent."
    kind: llm
    role: reviewer
    agent: local-helper
    prompt: review
edges:
  - { from: review, to: END }
`;

const GROUP_INNER_TEXT = `name: group-inner
version: 0.1.0
description: "The workflow a group step inlines."
entry: group-review
roles:
  worker: low
nodes:
  - id: group-review
    description: "Runs the group agent."
    kind: llm
    role: worker
    agent: olko-group-agent
    prompt: group
edges:
  - { from: group-review, to: END }
`;

const SUB_INNER_TEXT = `name: sub-inner
version: 0.1.0
description: "The workflow a subgraph step inlines."
entry: sub-review
roles:
  worker: low
nodes:
  - id: sub-review
    description: "Runs the subgraph agent."
    kind: llm
    role: worker
    agent: olko-sub-agent
    prompt: sub
edges:
  - { from: sub-review, to: END }
`;

const CALL_INNER_TEXT = `name: call-inner
version: 0.1.0
description: "The workflow a call step inlines."
entry: call-review
roles:
  worker: low
nodes:
  - id: call-review
    description: "Runs the call agent."
    kind: llm
    role: worker
    agent: olko-call-agent
    prompt: call
edges:
  - { from: call-review, to: END }
`;

const NESTED_WORKFLOW_TEXT = `name: ${NESTED_WORKFLOW_NAME}
version: 0.1.0
description: "The workflow whose agents sit inside a group, a subgraph and a call."
entry: grp
roles:
  worker: low
nodes:
  - id: grp
    description: "A group step."
    kind: group
    workflow: group-inner
  - id: sub
    description: "A subgraph step."
    kind: subgraph
    workflow: sub-inner
  - id: cl
    description: "A call step."
    kind: call
    workflow: call-inner
  - id: pair
    description: "Two agents in one step."
    kind: llm
    role: worker
    prompt: pair
    agents:
      - { id: one, agent: olko-one-agent }
      - { id: two, agent: olko-two-agent }
  - id: lenses
    description: "Chooses its agents from state at run time."
    kind: llm
    role: worker
    prompt: lenses
    agentsFrom: state.agents
edges:
  - { from: grp, to: sub }
  - { from: sub, to: cl }
  - { from: cl, to: pair }
  - { from: pair, to: lenses }
  - { from: lenses, to: END }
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
    reviewMemory: writeFile(projectDir, ".opencode/memory/olko-review.md", REVIEW_MEMORY),
    lintMemory: writeFile(projectDir, ".opencode/memory/olko-lint.md", LINT_MEMORY),
    strayMemory: writeFile(projectDir, ".opencode/memory/stray.md", STRAY_MEMORY),
    nestedMemory: writeFile(projectDir, ".opencode/memory/nested/deep.md", NESTED_MEMORY),
    reviewAgent: writeFile(projectDir, ".opencode/agents/olko-review.md", REVIEW_AGENT_TEXT),
    localAgent: writeFile(projectDir, ".opencode/agents/local-helper.md", LOCAL_AGENT_TEXT),
    groupAgent: writeFile(projectDir, ".opencode/agents/olko-group-agent.md", GROUP_AGENT_TEXT),
    subAgent: writeFile(projectDir, ".opencode/agents/olko-sub-agent.md", SUB_AGENT_TEXT),
    callAgent: writeFile(projectDir, ".opencode/agents/olko-call-agent.md", CALL_AGENT_TEXT),
    oneAgent: writeFile(projectDir, ".opencode/agents/olko-one-agent.md", ONE_AGENT_TEXT),
    twoAgent: writeFile(projectDir, ".opencode/agents/olko-two-agent.md", TWO_AGENT_TEXT),
    lintSkill: writeFile(projectDir, ".agents/skills/olko-lint/SKILL.md", LINT_TEXT),
    sidekickSkill: writeFile(projectDir, ".agents/skills/olko-sidekick/SKILL.md", SIDEKICK_TEXT),
    otherSkill: writeFile(projectDir, ".agents/skills/other-tool/SKILL.md", OTHER_TEXT),
    workflow: writeFile(workflowsDir, `${WORKFLOW_NAME}.yaml`, WORKFLOW_TEXT),
    unlockedWorkflow: writeFile(workflowsDir, `${UNLOCKED_WORKFLOW_NAME}.yaml`, UNLOCKED_WORKFLOW_TEXT),
    nestedWorkflow: writeFile(workflowsDir, `${NESTED_WORKFLOW_NAME}.yaml`, NESTED_WORKFLOW_TEXT),
    groupInner: writeFile(workflowsDir, "group-inner.yaml", GROUP_INNER_TEXT),
    subInner: writeFile(workflowsDir, "sub-inner.yaml", SUB_INNER_TEXT),
    callInner: writeFile(workflowsDir, "call-inner.yaml", CALL_INNER_TEXT),
  };
  return { root, projectDir, workflowsDir, files };
}

const FIXTURE = fixture();

function auditOf(workflow: string, projectDir = FIXTURE.projectDir, workflowsDir = FIXTURE.workflowsDir): Promise<Audit> {
  return loadAudit().then(({ auditOpenCode }) => auditOpenCode({ projectDir, workflow, workflowsDir }));
}

function blockById(audit: Audit, id: string): AuditBlock {
  const block = audit.blocks.find((candidate) => candidate.id === id);
  assert.ok(block, `a block ${id} is measured (${audit.blocks.map((candidate) => candidate.id).join(", ")})`);
  return block;
}

function findingByRule(audit: Audit, rule: string, file?: string): AuditFinding {
  const finding = audit.findings.find((candidate) => candidate.rule === rule && (file === undefined || candidate.file === file));
  assert.ok(finding, `a ${rule} finding exists (${audit.findings.map((candidate) => `${candidate.rule}@${candidate.file}`).join(", ")})`);
  return finding;
}

function projectWithConfig({ plugins, plugin, mcp = { docs: { type: "remote", url: "https://example.com/mcp" } } }: { plugins?: unknown; plugin?: unknown; mcp?: unknown }) {
  const root = tempDir("factory-opencode-audit-config-");
  const projectDir = path.join(root, "project");
  const workflowsDir = path.join(root, "workflows");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(workflowsDir, { recursive: true });
  writeFile(projectDir, "AGENTS.md", "# Project rules\n");
  const config = { mcp, ...(plugins === undefined ? {} : { plugins }), ...(plugin === undefined ? {} : { plugin }) };
  const opencode = writeFile(projectDir, "opencode.json", `${JSON.stringify(config, null, 2)}\n`);
  writeFile(workflowsDir, `${WORKFLOW_NAME}.yaml`, WORKFLOW_TEXT);
  return { projectDir, workflowsDir, opencode };
}

test("measures only the blocks the selected workflow reaches, in the fixed, memory and on-demand totals", async () => {
  const audit = await auditOf(WORKFLOW_NAME);

  assert.deepEqual(
    audit.blocks.map((block) => block.id).sort(),
    ["agent:olko-review", "agents-md", "memory:olko-lint", "memory:olko-review", "memory:stray", "skill:olko-lint", "skill:olko-sidekick"],
    "the block set is the workflow's agents and their catalogue, the promoted skill body, the project rules and the memory blocks",
  );

  const rows: [string, string, number][] = [
    ["agents-md", FIXTURE.files.agents, AGENTS_TEXT.length],
    ["skill:olko-sidekick", FIXTURE.files.sidekickSkill, SIDEKICK_DESCRIPTION.length],
    ["agent:olko-review", FIXTURE.files.reviewAgent, REVIEW_AGENT_BODY.length],
    ["skill:olko-lint", FIXTURE.files.lintSkill, LINT_BODY.length],
    ["memory:olko-review", FIXTURE.files.reviewMemory, REVIEW_MEMORY.length],
    ["memory:olko-lint", FIXTURE.files.lintMemory, LINT_MEMORY.length],
    ["memory:stray", FIXTURE.files.strayMemory, STRAY_MEMORY.length],
  ];
  for (const [id, file, chars] of rows) {
    const block = blockById(audit, id);
    assert.equal(block.file, file, `${id} reads ${file}`);
    assert.equal(block.chars, chars, `${id} counts its loaded characters`);
    assert.equal(block.tokens, tokensOf(chars), `${id} uses the chars/4 estimate`);
  }
  assert.equal(blockById(audit, "memory:stray").chars, fs.statSync(FIXTURE.files.strayMemory).size, "a memory block counts its on-disk file size");

  const sumOf = (layer: AuditLayer) => audit.blocks.filter((block) => block.layer === layer).reduce((sum, block) => sum + block.tokens, 0);
  assert.equal(audit.fixedTokens, sumOf("project-rules") + sumOf("skill-catalogue") + sumOf("agent-prompt"), "fixedTokens is the project-rules, skill-catalogue and agent-prompt sum");
  assert.equal(audit.memoryTokens, sumOf("memory"), "memoryTokens is the memory sum");
  assert.equal(audit.total, audit.fixedTokens + audit.memoryTokens, "total is fixedTokens + memoryTokens");
  assert.equal(audit.onDemandTokens, tokensOf(SIDEKICK_BODY.length), "onDemandTokens is chars/4 of the summed onDemandChars");
  assert.ok(audit.onDemandTokens > 0, "the fixture has an on-demand skill body");
  assert.notEqual(audit.total, audit.fixedTokens + audit.memoryTokens + audit.onDemandTokens, "on-demand tokens are not part of the total");
});

test("every block names its layer, its agents and its on-demand characters", async () => {
  const audit = await auditOf(WORKFLOW_NAME);
  const order: AuditLayer[] = ["project-rules", "skill-catalogue", "agent-prompt", "memory"];
  let last = 0;
  for (const block of audit.blocks) {
    const index = order.indexOf(block.layer);
    assert.ok(index >= 0, `${block.id} has a known layer, got ${String(block.layer)}`);
    assert.ok(index >= last, `${block.id} is emitted in layer order`);
    last = index;
  }

  assert.deepEqual(blockById(audit, "agents-md").agents, [], "the project rules load for every agent, so they name none");
  assert.equal(blockById(audit, "agents-md").onDemandChars, 0, "the project rules have no on-demand body");

  const sidekick = blockById(audit, "skill:olko-sidekick");
  assert.equal(sidekick.layer, "skill-catalogue");
  assert.deepEqual(sidekick.agents, ["olko-review"], "the catalogue block names the agent whose permission grants it");
  assert.equal(sidekick.onDemandChars, SIDEKICK_BODY.length, "a catalogued-only skill keeps its body on demand");

  const review = blockById(audit, "agent:olko-review");
  assert.equal(review.layer, "agent-prompt");
  assert.deepEqual(review.agents, ["olko-review"]);
  assert.equal(review.onDemandChars, 0);

  const promoted = blockById(audit, "skill:olko-lint");
  assert.equal(promoted.layer, "agent-prompt", "a skill: step promotes the skill body to a prompt");
  assert.deepEqual(promoted.agents, ["olko-lint"]);
  assert.equal(promoted.onDemandChars, 0, "a promoted body is not also counted as on demand");

  assert.equal(blockById(audit, "agents-md").owner, "project-local");
  assert.equal(blockById(audit, "memory:olko-review").owner, "project-local");
  assert.equal(blockById(audit, "agent:olko-review").owner, "marketplace");
  assert.equal(blockById(audit, "skill:olko-sidekick").owner, "marketplace");
  assert.equal(audit.blocks.some((block) => block.file === FIXTURE.files.opencode), false, "opencode.json is configuration, not a prompt block");
  assert.equal(audit.blocks.some((block) => block.file === FIXTURE.files.localAgent), false, "an agent no step reaches has no block");
  assert.equal(audit.blocks.some((block) => block.id === "skill:other-tool"), false, "a skill no agent loads has no block");
});

test("an agent body is measured after its frontmatter and a promoted skill counts in the fixed tokens", async () => {
  const audit = await auditOf(WORKFLOW_NAME);

  const review = blockById(audit, "agent:olko-review");
  assert.equal(review.chars, REVIEW_AGENT_BODY.length, "the frontmatter is not part of the agent prompt");
  assert.ok(review.chars < REVIEW_AGENT_TEXT.length, "the measured body is smaller than the installed file");

  const promoted = blockById(audit, "skill:olko-lint");
  assert.equal(promoted.chars, LINT_BODY.length, "the promoted SKILL.md contributes its body, not its frontmatter");
  assert.ok(
    audit.blocks.filter((block) => block.layer === "agent-prompt").some((block) => block.id === "skill:olko-lint"),
    "the promoted body is an agent-prompt block and so counts in the fixed tokens",
  );
});

test("an agent without a skill deny loads the whole catalogue, and only the workflow's agents get the finding", async () => {
  const { charToTokens } = await loadAudit();

  const unlocked = await auditOf(UNLOCKED_WORKFLOW_NAME);
  const unlockedAgent = blockById(unlocked, "agent:local-helper");
  assert.equal(unlockedAgent.chars, LOCAL_AGENT_BODY.length, "the unlocked agent prompt is measured after its frontmatter");

  const catalogueDescriptions = [LINT_DESCRIPTION, SIDEKICK_DESCRIPTION, OTHER_DESCRIPTION];
  for (const name of ["olko-lint", "olko-sidekick", "other-tool"]) {
    const block = blockById(unlocked, `skill:${name}`);
    assert.equal(block.layer, "skill-catalogue");
    assert.deepEqual(block.agents, ["local-helper"], `the unlocked agent loads ${name}`);
  }
  assert.equal(blockById(unlocked, "skill:other-tool").chars, OTHER_DESCRIPTION.length, "a catalogued skill contributes its description");
  assert.equal(blockById(unlocked, "skill:other-tool").onDemandChars, OTHER_BODY.length, "and keeps its body on demand");

  const unlockedFindings = unlocked.findings.filter((finding) => finding.rule === "skill-catalogue-unlocked");
  assert.equal(unlockedFindings.length, 1, "one finding for the one unlocked workflow agent");
  assert.equal(unlockedFindings[0]!.file, FIXTURE.files.localAgent);
  assert.equal(unlockedFindings[0]!.estTokens, charToTokens(catalogueDescriptions.reduce((sum, description) => sum + description.length, 0)), "the finding counts every description the agent loads");

  const locked = await auditOf(WORKFLOW_NAME);
  assert.equal(locked.findings.some((finding) => finding.rule === "skill-catalogue-unlocked"), false, "the locked workflow agent has no catalogue finding");
  assert.equal(locked.findings.some((finding) => finding.file === FIXTURE.files.localAgent), false, "an unlocked agent outside the workflow has no finding");
});

test("group, subgraph and call steps contribute their llm agents and a dynamic step is reported unmeasured", async () => {
  const audit = await auditOf(NESTED_WORKFLOW_NAME);

  const ids = audit.blocks.map((block) => block.id);
  for (const id of ["agent:olko-group-agent", "agent:olko-sub-agent", "agent:olko-call-agent", "agent:olko-one-agent", "agent:olko-two-agent"]) {
    assert.ok(ids.includes(id), `${id} is reached through its step (${ids.join(", ")})`);
  }
  assert.equal(blockById(audit, "agent:olko-group-agent").chars, GROUP_AGENT_BODY.length);
  assert.equal(blockById(audit, "agent:olko-sub-agent").chars, SUB_AGENT_BODY.length);
  assert.equal(blockById(audit, "agent:olko-call-agent").chars, CALL_AGENT_BODY.length);
  assert.deepEqual(blockById(audit, "agent:olko-one-agent").agents, ["olko-one-agent"], "agents[].agent names a reached agent");
  assert.deepEqual(blockById(audit, "agent:olko-two-agent").agents, ["olko-two-agent"]);

  assert.equal(ids.includes("agent:olko-review"), false, "an agent of another workflow is not measured");
  assert.ok(
    audit.unmeasured.some((entry) => entry.includes("lenses")),
    `the agentsFrom step is named in unmeasured (${audit.unmeasured.join("; ")})`,
  );
});

test("opencode.json adds no block and its MCP servers are read from both shapes", async () => {
  const servers = projectWithConfig({ mcp: { servers: { factory: { type: "remote", url: "https://example.com/mcp" } } } });
  const serversAudit = await auditOf(WORKFLOW_NAME, servers.projectDir, servers.workflowsDir);
  assert.equal(serversAudit.blocks.some((block) => block.file === servers.opencode), false, "opencode.json adds no block");
  const serversFinding = findingByRule(serversAudit, "mcp-server-frozen", servers.opencode);
  assert.match(serversFinding.detail, /factory/, "the nested server is named");
  assert.equal(/"servers"/.test(serversFinding.detail), false, "no server is reported under the literal name servers");

  const flat = projectWithConfig({ mcp: { docs: { type: "remote", url: "https://example.com/mcp" } } });
  const flatAudit = await auditOf(WORKFLOW_NAME, flat.projectDir, flat.workflowsDir);
  const flatFinding = findingByRule(flatAudit, "mcp-server-frozen", flat.opencode);
  assert.match(flatFinding.detail, /docs/, "the flat server is named");
});

test("an unpinned or 0.2.0 memory plugin gets one finding and a pinned 0.3.1 gets none", async () => {
  const cases: [string, { plugins?: unknown; plugin?: unknown }, number][] = [
    ["a plain unpinned entry", { plugins: ["opencode-agent-memory"] }, 1],
    ["a pinned 0.2.0 entry", { plugins: ["opencode-agent-memory@0.2.0"] }, 1],
    ["a singular plugin object entry", { plugin: [{ package: "opencode-agent-memory@0.2.0", options: {} }] }, 1],
    ["a pinned 0.3.1 entry", { plugins: ["opencode-agent-memory@0.3.1"] }, 0],
  ];
  for (const [label, config, expected] of cases) {
    const project = projectWithConfig(config);
    const audit = await auditOf(WORKFLOW_NAME, project.projectDir, project.workflowsDir);
    const findings = audit.findings.filter((finding) => finding.rule === "memory-plugin-not-frozen");
    assert.equal(findings.length, expected, `${label} reports ${expected} finding(s)`);
    for (const finding of findings) assert.equal(finding.file, project.opencode, "the finding names opencode.json");
  }
});

test("memory blocks follow the declared plugin, its owners and its size limits", async () => {
  const audit = await auditOf(WORKFLOW_NAME);

  const ids = audit.blocks.map((block) => block.id).sort();
  assert.ok(ids.includes("memory:olko-review"), "a labelled memory file is a block named by its label");
  assert.equal(blockById(audit, "memory:olko-lint").file, FIXTURE.files.lintMemory, "a memory block reads the top-level file");
  assert.equal(audit.blocks.some((block) => block.file === FIXTURE.files.nestedMemory), false, "a nested memory folder is not a block");

  const outside = findingByRule(audit, "memory-outside-workflow", FIXTURE.files.strayMemory);
  assert.equal(outside.estTokens, blockById(audit, "memory:stray").tokens, "the finding counts the block it names");
  assert.match(outside.detail, /stray/, "the detail names the owner");

  assert.ok(audit.findings.some((finding) => finding.rule === "memory-too-large" && finding.file === FIXTURE.files.strayMemory), "a body above the default 5000 is too large");
  assert.equal(audit.findings.some((finding) => finding.rule === "memory-too-large" && finding.file === FIXTURE.files.lintMemory), false, "a body under its own limit is fine");
  assert.equal(audit.findings.some((finding) => finding.rule === "memory-too-large" && finding.file === FIXTURE.files.reviewMemory), false, "a body under the plugin default is fine");
  assert.ok(audit.findings.some((finding) => finding.rule === "memory-too-large" && finding.file === FIXTURE.files.agents), "the AGENTS.md memory section keeps its 2000 character threshold");
  assert.equal(audit.findings.some((finding) => finding.file === FIXTURE.files.nestedMemory), false, "a nested memory file reports no finding");

  const withoutPlugin = path.join(tempDir("factory-opencode-audit-noplugin-"), "project");
  fs.cpSync(FIXTURE.projectDir, withoutPlugin, { recursive: true });
  fs.writeFileSync(path.join(withoutPlugin, "opencode.json"), `${JSON.stringify({ mcp: { docs: { type: "remote", url: "https://example.com/mcp" } } }, null, 2)}\n`);

  const plain = await auditOf(WORKFLOW_NAME, withoutPlugin);
  assert.equal(plain.blocks.some((block) => block.layer === "memory"), false, "without the plugin no memory block is injected");
  assert.equal(plain.memoryTokens, 0, "without the plugin no memory tokens are counted");
  assert.equal(plain.total, plain.fixedTokens, "the total is the fixed content only");
  assert.equal(plain.findings.some((finding) => finding.rule === "memory-outside-workflow" || (finding.rule === "memory-too-large" && finding.file.startsWith(path.join(withoutPlugin, ".opencode", "memory")))), false, "without the plugin no memory finding is reported");
});

test("the unmeasured list names the MCP schemas, the memory plugin content and the dynamic steps", async () => {
  const audit = await auditOf(NESTED_WORKFLOW_NAME);
  const text = audit.unmeasured.join("\n");
  assert.match(text, /system prompt/i, "the base system prompt stays unmeasured");
  assert.match(text, /tool schema/i, "the tool schemas stay unmeasured");
  assert.match(text, /mcp/i, "the MCP tool schemas are unmeasured");
  assert.match(text, /memory/i, "the memory plugin content is unmeasured");
  assert.match(text, /global/i, "the global memory blocks are unmeasured");
  assert.match(text, /index 1/i, "the plugin injection point is unmeasured");
  assert.match(text, /cache/i, "the provider cache break is unmeasured");
  assert.ok(audit.unmeasured.some((entry) => entry.includes("lenses")), `the agentsFrom step id is named (${text})`);
});

test("findings name the file and the rule", async () => {
  const audit = await auditOf(WORKFLOW_NAME);
  assert.ok(audit.findings.length >= 6, `the fixture triggers several rules, got ${audit.findings.length}`);
  for (const finding of audit.findings) {
    assert.ok(finding.rule.length > 0, `${finding.file} names its rule`);
    assert.ok(finding.file.length > 0, `${finding.rule} names its file`);
    assert.ok(finding.detail.length > 0, `${finding.rule} on ${finding.file} explains itself`);
    assert.ok(finding.severity.length > 0, `${finding.rule} on ${finding.file} has a severity`);
    assert.ok(fs.existsSync(finding.file), `${finding.rule} reads the exact file ${finding.file}`);
  }
  for (const rule of ["root-agents-md", "memory-not-last", "memory-too-large", "mcp-server-frozen", "memory-outside-workflow", "agent-not-installed"]) {
    assert.ok(audit.findings.some((finding) => finding.rule === rule), `${rule} is reported`);
  }
  assert.equal(audit.findings.some((finding) => finding.rule === "memory-plugin-not-frozen"), false, "the pinned plugin is not reported");
  assert.ok(audit.findings.some((finding) => finding.file === FIXTURE.files.workflow && /olko-missing/.test(finding.detail)), "the workflow agent with no installed file is named");
});

function auditWithTotals(audit: Pick<Audit, "total">): Audit {
  return { ...audit, blocks: [], findings: [], fixedTokens: audit.total, memoryTokens: 0, onDemandTokens: 0, unmeasured: [] };
}

test("compare reports the saved tokens and percent, and no gain as not improved", async () => {
  const { compareAudits } = await loadAudit();

  const saved = compareAudits(auditWithTotals({ total: 1000 }), auditWithTotals({ total: 900 }));
  assert.deepEqual(saved, { beforeTokens: 1000, afterTokens: 900, savedTokens: 100, savedPercent: 10, improved: true });

  const rounded = compareAudits(auditWithTotals({ total: 1000 }), auditWithTotals({ total: 333 }));
  assert.equal(rounded.savedTokens, 667);
  assert.equal(rounded.savedPercent, 67, "the percent is a rounded integer");

  const worse = compareAudits(auditWithTotals({ total: 1000 }), auditWithTotals({ total: 1100 }));
  assert.deepEqual(worse, { beforeTokens: 1000, afterTokens: 1100, savedTokens: -100, savedPercent: -10, improved: false });

  const unchanged = compareAudits(auditWithTotals({ total: 1000 }), auditWithTotals({ total: 1000 }));
  assert.deepEqual(unchanged, { beforeTokens: 1000, afterTokens: 1000, savedTokens: 0, savedPercent: 0, improved: false }, "an unchanged total is not improved");
});

test("the CLI prints the audit with its layer totals and the comparison as JSON", () => {
  const before = path.join(tempDir("factory-opencode-audit-cli-"), "before.json");
  const after = path.join(before, "..", "after.json");
  fs.writeFileSync(before, JSON.stringify(auditWithTotals({ total: 1000 })));
  fs.writeFileSync(after, JSON.stringify(auditWithTotals({ total: 750 })));

  const auditRun = spawnSync(process.execPath, [AUDIT_MODULE, "--project", FIXTURE.projectDir, "--workflow", WORKFLOW_NAME, "--workflows-dir", FIXTURE.workflowsDir], { encoding: "utf8" });
  assert.equal(auditRun.status, 0, auditRun.stderr);
  const audit = JSON.parse(auditRun.stdout) as Audit;
  assert.ok(audit.blocks.length > 0, "the CLI prints the blocks");
  assert.equal(audit.total, audit.fixedTokens + audit.memoryTokens, "the CLI prints the fixed and memory totals");
  assert.equal(typeof audit.onDemandTokens, "number", "the CLI prints the on-demand tokens");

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
  const body = `# Colon skill\n\n${"b".repeat(24)}\n`;

  const source = writeFile(marketplace, path.join("skills", "marketplace", name, "SKILL.md"), skillText(name, description, body));
  writeFile(marketplace, "registry.json", `${JSON.stringify({ skills: [{ name, category: "marketplace", files: ["SKILL.md"] }] }, null, 2)}\n`);
  const installed = writeFile(projectDir, path.join(".agents", "skills", name, "SKILL.md"), fs.readFileSync(source, "utf8"));
  const localAgent = writeFile(projectDir, path.join(".opencode", "agents", "local-helper.md"), LOCAL_AGENT_TEXT);
  writeFile(projectDir, "AGENTS.md", "# Project rules\n");
  writeFile(workflowsDir, `${WORKFLOW_NAME}.yaml`, WORKFLOW_TEXT);
  writeFile(workflowsDir, `${UNLOCKED_WORKFLOW_NAME}.yaml`, UNLOCKED_WORKFLOW_TEXT);

  const result: { audit?: Audit } = {};
  assert.doesNotThrow(() => {
    result.audit = auditOpenCode({ projectDir, workflow: UNLOCKED_WORKFLOW_NAME, workflowsDir });
  }, "a description with a colon never fails the audit");
  assert.ok(result.audit, "the audit returned a result");
  const audit = result.audit;

  const block = blockById(audit, `skill:${name}`);
  assert.equal(block.file, installed, "the colon skill is measured as a catalogue block");
  assert.equal(block.chars, description.length, "the catalogue counts the description");
  assert.equal(block.onDemandChars, body.length, "the body stays on demand");
  assert.equal(block.owner, "marketplace");

  const catalogue = findingByRule(audit, "skill-catalogue-unlocked", localAgent);
  assert.equal(catalogue.estTokens, charToTokens(description.length), "the catalogue counts the colon skill description");
  assert.equal(audit.findings.some((finding) => /parse|frontmatter|yaml/i.test(`${finding.rule} ${finding.detail}`)), false, "no finding reports a parse failure");
});
