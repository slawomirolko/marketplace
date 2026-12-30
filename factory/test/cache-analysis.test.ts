import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { tempDir } from "./helpers/temp.ts";
import {
  AGENT,
  PREFIX_STEPS,
  WORKFLOW,
  fakeRunner,
  frontmatterOf,
  loadAnalysis,
  loadHistory,
  runIdOf,
  stageNamed,
  stagesOf,
  waitFor,
  writeProject,
} from "./helpers/cache-analysis.ts";

test("starts the baseline and every approved prefix step from a fresh mirror and finishes the run", async () => {
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const root = tempDir("analysis-lifecycle-");
  const project = writeProject(root, { approvals: PREFIX_STEPS });
  const runner = fakeRunner({
    systemChars: { baseline: 4_000, "m1-scope": 3_800, "m2-skills": 3_600, "m3-mcp": 3_800, "m4-memory": 3_700, "m5-optimizer": 3_900 },
  });
  const consent = await historyModule.environmentFingerprint(project, () => "image: absent");
  const configBefore = crypto.createHash("sha256").update(fs.readFileSync(path.join(project, "opencode.json"))).digest("hex");

  const runId = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent }, runner));

  const { runs, stages } = await waitFor(
    () => historyModule.history(project),
    (value) => value.runs.find((row) => row.id === runId)?.status !== "running",
    `run ${runId} to finish`,
  );
  const run = runs.find((row) => row.id === runId);
  assert.ok(run, "the run row is persisted");
  assert.equal(run.status, "completed");
  assert.equal(run.workflow, WORKFLOW);
  assert.equal(run.tool, "opencode");
  assert.equal(run.agent, AGENT);
  assert.equal(run.baselineTokens, 1_000);
  assert.ok(run.finishedAt, "a completed run carries finishedAt");
  assert.equal(run.error ?? null, null);
  assert.ok(run.fingerprint, "the run stores the resolved fingerprint");

  const resolved = await historyModule.environmentFingerprint(project, () => "sha256:resolved-image");
  assert.equal(run.fingerprint, resolved, "the run stores the fingerprint recomputed after the pull");
  assert.notEqual(String(consent), resolved, "a pre-pull fingerprint is not the resolved one");
  const consentFile = path.join(project, ".factory", "analysis-consent.json");
  assert.equal(fs.existsSync(consentFile), true, "the resolved consent is recorded per fingerprint");
  assert.ok(fs.readFileSync(consentFile, "utf8").includes(String(resolved)), "analysis-consent.json records the resolved fingerprint");

  assert.deepEqual(runner.stages.map((spec) => spec.stage), ["baseline", ...PREFIX_STEPS]);
  assert.equal(runner.pulls, 1, "the runner pulls the pinned image when it is not present");

  const baseline = stageNamed(stages, runId, "baseline");
  assert.equal(baseline.status, "completed");
  assert.equal(baseline.capturedTokens, 1_000);
  assert.equal(baseline.toolCount, 3);
  assert.equal(baseline.requestBytes, 8_000, "the baseline stage records the captured request size");
  assert.equal(baseline.deltaVsBaseline, 0);

  const expectedChars: Record<string, number> = { "m1-scope": 3_800, "m2-skills": 3_600, "m3-mcp": 3_800, "m4-memory": 3_700, "m5-optimizer": 3_900 };
  for (const step of PREFIX_STEPS) {
    const row = stageNamed(stages, runId, step);
    assert.equal(row.status, "completed", `${step} runs against its own mirror`);
    assert.equal(row.capturedTokens, Math.ceil(expectedChars[step]! / 4));
    assert.ok((row.deltaVsBaseline ?? 0) < 0, `${step} reports a smaller captured request than the baseline`);
    assert.equal(row.deltaVsBaseline, row.capturedTokens! - 1_000);
  }
  assert.equal(stagesOf(stages, runId)[0]?.stage, "baseline", "the baseline runs first");

  const configAfter = crypto.createHash("sha256").update(fs.readFileSync(path.join(project, "opencode.json"))).digest("hex");
  assert.equal(configAfter, configBefore, "the real project's opencode.json is unchanged");
  assert.equal(fs.existsSync(path.join(project, ".factory", "analysis", runId)), false, "a finished run removes its mirrors");
});

test("records an unapproved prefix step without running it", async () => {
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const root = tempDir("analysis-unapproved-");
  const project = writeProject(root, { approvals: ["m2-skills"] });
  const runner = fakeRunner();
  const consent = await historyModule.environmentFingerprint(project, () => "image: absent");

  const runId = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent }, runner));
  const { stages } = await waitFor(
    () => historyModule.history(project),
    (value) => value.runs.find((row) => row.id === runId)?.status !== "running",
    `run ${runId} to finish`,
  );

  assert.deepEqual(runner.stages.map((spec) => spec.stage), ["baseline", "m2-skills"]);
  for (const step of ["m1-scope", "m3-mcp", "m4-memory", "m5-optimizer"]) {
    const row = stageNamed(stages, runId, step);
    assert.equal(row.status, "unapproved");
    assert.equal(row.capturedTokens ?? null, null);
  }
  assert.equal(stageNamed(stages, runId, "m2-skills").status, "completed");
});

test("applies each approved step to its own mirror only", async () => {
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const root = tempDir("analysis-mirror-");
  const project = writeProject(root, { approvals: PREFIX_STEPS });
  const realAgent = fs.readFileSync(path.join(project, ".opencode", "agents", `${AGENT}.md`), "utf8");
  const realConfig = fs.readFileSync(path.join(project, "opencode.json"), "utf8");
  const realSkill = fs.readFileSync(path.join(project, ".agents", "skills", "olko-lint", "SKILL.md"), "utf8");
  const realMemory = fs.readFileSync(path.join(project, ".opencode", "memory", "olko-army-python-implementer.md"), "utf8");
  const seen: Record<string, { agent: string; config: string; skill: string; hasOutsideMemory: boolean; hasWorkflowMemory: boolean; memoryConfig: string | null }> = {};
  const runner = fakeRunner();
  const capture = runner.runStage;
  runner.runStage = async (spec) => {
    seen[spec.stage] = {
      agent: fs.readFileSync(path.join(spec.mirrorDir, ".opencode", "agents", `${AGENT}.md`), "utf8"),
      config: fs.readFileSync(path.join(spec.mirrorDir, "opencode.json"), "utf8"),
      skill: fs.readFileSync(path.join(spec.mirrorDir, ".agents", "skills", "olko-lint", "SKILL.md"), "utf8"),
      hasOutsideMemory: fs.existsSync(path.join(spec.mirrorDir, ".opencode", "memory", "olko-army-python-implementer.md")),
      hasWorkflowMemory: fs.existsSync(path.join(spec.mirrorDir, ".opencode", "memory", `${AGENT}.md`)),
      memoryConfig: fs.existsSync(path.join(spec.stateDir, ".config", "opencode", "agent-memory.json")) ? "global disabled" : null,
    };
    return capture(spec);
  };
  const consent = await historyModule.environmentFingerprint(project, () => "image: absent");

  const runId = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent }, runner));
  await waitFor(
    () => historyModule.history(project),
    (value) => value.runs.find((row) => row.id === runId)?.status !== "running",
    `run ${runId} to finish`,
  );

  assert.equal(seen.baseline?.agent, realAgent, "the baseline mirror keeps the installed agent");
  assert.equal(seen.baseline?.skill, realSkill, "the baseline mirror keeps the installed skill");
  assert.equal(seen.baseline?.hasOutsideMemory, true, "the baseline mirror keeps every memory block");
  assert.equal(seen.baseline?.hasWorkflowMemory, true, "the baseline mirror keeps the workflow memory block");
  assert.match(seen["m1-scope"]?.agent ?? "", /opencode_\*.*deny|deny.*opencode_\*/);
  assert.match(seen["m2-skills"]?.agent ?? "", /"\*": deny|'\*': deny/);
  assert.match(seen["m2-skills"]?.agent ?? "", /olko-lint/);
  assert.doesNotMatch(seen["m2-skills"]?.agent ?? "", /olko-other-lint/);
  assert.match(seen["m2-skills"]?.skill ?? "", /description: Lints things\.\n/);
  assert.doesNotMatch(seen["m2-skills"]?.skill ?? "", /Use when linting a project/);
  const baselineConfig = JSON.parse(seen.baseline!.config) as Record<string, unknown>;
  const m3Config = JSON.parse(seen["m3-mcp"]?.config ?? "") as Record<string, unknown>;
  assert.equal(m3Config.mcp, undefined, "m3 removes mcp from the mirror config");
  assert.deepEqual(
    Object.keys(m3Config).sort(),
    Object.keys(baselineConfig).filter((key) => key !== "mcp").sort(),
    "m3 removes only the mcp key",
  );
  for (const key of Object.keys(m3Config)) {
    assert.deepEqual(m3Config[key], baselineConfig[key], `m3 keeps ${key} unchanged`);
  }
  assert.deepEqual(m3Config.plugins, baselineConfig.plugins, "m3 leaves the plugin list alone");
  assert.match(seen["m4-memory"]?.config ?? "", /opencode-agent-memory@0\.3\.1/);
  assert.doesNotMatch(seen["m4-memory"]?.config ?? "", /opencode-agent-memory@0\.2\.0/);
  assert.equal(seen["m4-memory"]?.hasOutsideMemory, false, "m4 removes memory blocks outside the workflow agents");
  assert.equal(seen["m4-memory"]?.hasWorkflowMemory, true, "m4 keeps the workflow memory block");
  assert.match(seen["m5-optimizer"]?.agent ?? "", /factory_\*.*deny|deny.*factory_\*/);
  assert.equal(seen["m5-optimizer"]?.agent.includes("opencode_*"), false, "m5 leaves the built-in tools for its own step");
  assert.ok(JSON.parse(seen["m5-optimizer"]?.config ?? "{}").mcp, "m5 keeps the MCP declaration");

  assert.equal(fs.readFileSync(path.join(project, ".opencode", "agents", `${AGENT}.md`), "utf8"), realAgent, "the real agent file is unchanged");
  assert.equal(fs.readFileSync(path.join(project, "opencode.json"), "utf8"), realConfig, "the real config is unchanged");
  assert.equal(fs.readFileSync(path.join(project, ".agents", "skills", "olko-lint", "SKILL.md"), "utf8"), realSkill, "the real skill file is unchanged");
  assert.equal(fs.readFileSync(path.join(project, ".opencode", "memory", "olko-army-python-implementer.md"), "utf8"), realMemory, "the real memory file is unchanged");
});

test("rewrites the mirror agent permissions with the audit allow list and pins the memory plugin", async () => {
  const analysis = await loadAnalysis();
  const root = tempDir("analysis-apply-step-");
  const mirror = path.join(root, "mirror");
  fs.mkdirSync(path.join(mirror, ".opencode", "agents"), { recursive: true });
  fs.mkdirSync(path.join(mirror, ".opencode", "memory"), { recursive: true });
  for (const skill of ["olko-lint", "olko-other"]) {
    fs.mkdirSync(path.join(mirror, ".agents", "skills", skill), { recursive: true });
    fs.writeFileSync(path.join(mirror, ".agents", "skills", skill, "SKILL.md"), `---\nname: ${skill}\ndescription: ${skill === "olko-lint" ? "Checks lint rules. Use when linting code." : "Checks other rules. Use when checking code."}\n---\n\nBody.\n`);
  }
  const agentFile = path.join(mirror, ".opencode", "agents", "subject-agent.md");
  const otherFile = path.join(mirror, ".opencode", "agents", "other-agent.md");
  const frontmatter = (description: string): string => ["---", `description: ${description}`, "permission:", "  skill:", "    olko-lint: allow", "---", "", "Body.", ""].join("\n");
  fs.writeFileSync(agentFile, frontmatter("Subject agent."));
  fs.writeFileSync(otherFile, frontmatter("Other agent."));
  fs.writeFileSync(path.join(mirror, ".opencode", "memory", "subject-agent.md"), "---\nlabel: subject-agent\n---\n\nOwn memory.\n");
  fs.writeFileSync(path.join(mirror, ".opencode", "memory", "outside-agent.md"), "---\nlabel: outside-agent\n---\n\nOther memory.\n");
  fs.writeFileSync(path.join(mirror, ".opencode", "memory", "project.md"), "---\nlabel: project\n---\n\nProject memory.\n");
  fs.writeFileSync(path.join(mirror, "opencode.json"), `${JSON.stringify({
    plugins: ["opencode-agent-memory@0.2.0", "other-plugin@1.0.0"],
    mcp: { factory: { type: "local", command: ["node", "server.mjs"] } },
    provider: { stub: { npm: "@ai-sdk/openai-compatible" } },
  }, null, 2)}\n`);
  const audit = {
    blocks: [
      { id: "agents-md", layer: "project-rules", agents: [], chars: 10 },
      { id: "agent:subject-agent", layer: "agent-prompt", agents: ["subject-agent"], chars: 10 },
      { id: "agent:other-agent", layer: "agent-prompt", agents: ["other-agent"], chars: 10 },
      { id: "skill:olko-lint", layer: "skill-catalogue", agents: ["subject-agent"], chars: 10 },
      { id: "skill:olko-other", layer: "skill-catalogue", agents: ["other-agent"], chars: 10 },
      { id: "memory:subject-agent", layer: "memory", agents: [], chars: 10 },
      { id: "memory:outside-agent", layer: "memory", agents: [], chars: 10 },
    ],
  };
  const noteOf = (value: unknown): string => (typeof value === "string" ? value : String((value as { note?: unknown } | undefined)?.note ?? ""));
  const headersOf = (): Record<string, { permission?: Record<string, unknown> }> => ({
    subject: parseYaml(frontmatterOf(fs.readFileSync(agentFile, "utf8"))) as { permission?: Record<string, unknown> },
    other: parseYaml(frontmatterOf(fs.readFileSync(otherFile, "utf8"))) as { permission?: Record<string, unknown> },
  });

  const scopeNote = noteOf(analysis.applyStep("m1-scope", mirror, audit));
  assert.equal(headersOf().subject!.permission?.["opencode_*"], "deny", "m1 denies the unused built-in OpenCode tools");
  assert.equal(headersOf().other!.permission?.["opencode_*"], "deny");
  assert.match(scopeNote, /subject-agent\.md/);

  const skillNote = noteOf(analysis.applyStep("m2-skills", mirror, audit));
  const skillHeader = parseYaml(frontmatterOf(fs.readFileSync(agentFile, "utf8"))) as {
    description?: string;
    permission?: { skill?: Record<string, string>; [key: string]: unknown };
  };
  assert.equal(skillHeader.description, "Subject agent.");
  assert.equal(skillHeader.permission?.skill?.["*"], "deny");
  assert.equal(skillHeader.permission?.skill?.["olko-lint"], "allow");
  assert.equal(skillHeader.permission?.skill?.["olko-other"], undefined, "a skill granted to another agent is not allowed here");
  assert.equal(skillHeader.permission?.["opencode_*"], "deny", "m2 keeps the earlier permission entries");
  const otherHeader = parseYaml(frontmatterOf(fs.readFileSync(otherFile, "utf8"))) as {
    permission?: { skill?: Record<string, string> };
  };
  assert.equal(otherHeader.permission?.skill?.["*"], "deny");
  assert.equal(otherHeader.permission?.skill?.["olko-other"], "allow");
  assert.equal(otherHeader.permission?.skill?.["olko-lint"], undefined);
  assert.match(skillNote, /subject-agent\.md/, "the note names a rewritten file");
  assert.match(skillNote, /other-agent\.md/);
  const compactedSkill = fs.readFileSync(path.join(mirror, ".agents", "skills", "olko-lint", "SKILL.md"), "utf8");
  assert.match(compactedSkill, /description: Checks lint rules\.\n/);
  assert.doesNotMatch(compactedSkill, /Use when linting code/);
  assert.match(skillNote, /olko-lint/);

  const mcpToolNote = noteOf(analysis.applyStep("m5-optimizer", mirror, audit));
  assert.equal(headersOf().subject!.permission?.["factory_*"], "deny", "m5 denies unreferenced MCP tools");
  assert.equal(headersOf().other!.permission?.["factory_*"], "deny");
  assert.match(mcpToolNote, /factory_\*/);

  const mcpNote = noteOf(analysis.applyStep("m3-mcp", mirror, audit));
  const config = JSON.parse(fs.readFileSync(path.join(mirror, "opencode.json"), "utf8")) as Record<string, unknown>;
  assert.equal("mcp" in config, false, "m3 removes the mcp key");
  assert.deepEqual(config.plugins, ["opencode-agent-memory@0.2.0", "other-plugin@1.0.0"], "m3 leaves the plugin list alone");
  assert.ok(config.provider, "m3 keeps the stub provider");
  assert.ok(mcpNote.length > 0);

  const memoryNote = noteOf(analysis.applyStep("m4-memory", mirror, audit));
  const pinned = JSON.parse(fs.readFileSync(path.join(mirror, "opencode.json"), "utf8")) as { plugins: string[] };
  assert.ok(pinned.plugins.includes("opencode-agent-memory@0.3.1"), "m4 pins the memory plugin to 0.3.1");
  assert.ok(pinned.plugins.includes("other-plugin@1.0.0"), "m4 keeps the other configured plugin");
  assert.equal(JSON.stringify(pinned).includes("opencode-agent-memory@0.2.0"), false);
  assert.equal(fs.existsSync(path.join(mirror, ".opencode", "memory", "subject-agent.md")), true, "m4 keeps workflow memory");
  assert.equal(fs.existsSync(path.join(mirror, ".opencode", "memory", "project.md")), true, "m4 keeps the shared project memory");
  assert.equal(fs.existsSync(path.join(mirror, ".opencode", "memory", "outside-agent.md")), false, "m4 removes out-of-workflow memory");
  assert.match(memoryNote, /outside-agent\.md/);
});
