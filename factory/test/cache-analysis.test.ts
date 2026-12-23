import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { tempDir } from "./helpers/temp.ts";
import { withEnv } from "./helpers/env.ts";

const WORKFLOW = "olko-review";
const AGENT = "olko-review-orchestrator";
const PINNED_IMAGE = "node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202";
const PREFIX_STEPS = ["m1-scope", "m2-skills", "m3-mcp", "m4-memory", "m5-optimizer"];

const opencodeStub = path.join(tempDir("analysis-opencode-bin-"), "opencode");
fs.writeFileSync(opencodeStub, "#!/bin/sh\necho 'opencode test'\n", { mode: 0o755 });
process.env.OPENCODE_BIN = opencodeStub;

interface StageSpec {
  name: string;
  args: string[];
  logFile: string;
  mirrorDir: string;
  stateDir: string;
  stage: string;
  runId: string;
  agent: string;
}

interface StageCapture {
  systemChars: number;
  toolCount: number;
  requestBytes: number;
}

interface AnalysisRunner {
  imageComponent: () => Promise<string> | string;
  pull: () => Promise<void> | void;
  runStage: (spec: StageSpec) => Promise<StageCapture> | StageCapture;
  remove: (name: string) => Promise<void> | void;
  recover: (projectId: string, liveRunIds: string[]) => Promise<string[]> | string[];
}

interface StartInput {
  projectDir: string;
  workflow: string;
  tool: "opencode" | "codex";
  consent: string;
}

interface DockerStageInput {
  projectId: string;
  runId: string;
  stage: string;
  runDir: string;
  cacheDir: string;
  opencodeBin: string;
  uid: number;
  gid: number;
  agent: string;
  model: string;
  mcpPaths: string[];
  port?: number;
  mcpServers?: number;
}

interface DockerStage {
  name: string;
  args: string[];
  logFile: string;
  mirrorDir: string;
  stateDir: string;
}

interface CacheAnalysisModule {
  startAnalysis: (input: StartInput, runner?: AnalysisRunner) => Promise<unknown>;
  stopAnalysis: (runId: string) => Promise<void>;
  applyStep: (stepId: string, mirrorDir: string, audit: unknown) => unknown;
  dockerStageArgs: (input: DockerStageInput) => DockerStage;
  recoverAnalysis: (input: { projectDir: string; projectId: string }, runner?: AnalysisRunner) => Promise<{ removed?: string[] } | void>;
}

interface RunRow {
  id: string;
  projectId: string;
  workflow: string;
  tool: string;
  agent: string;
  status: string;
  startedAt: string;
  finishedAt?: string | null;
  baselineTokens?: number | null;
  fingerprint?: string | null;
  error?: string | null;
}

interface StageRow {
  runId: string;
  stage: string;
  status: string;
  capturedTokens?: number | null;
  systemChars?: number | null;
  toolCount?: number | null;
  requestBytes?: number | null;
  deltaVsBaseline?: number | null;
  note?: string | null;
  finishedAt?: string | null;
}

interface HistoryModule {
  history: (projectDir: string) => { runs: RunRow[]; stages: StageRow[] };
  recordRun: (projectDir: string, row: Partial<RunRow>) => void;
  appendStage: (projectDir: string, row: Partial<StageRow>) => void;
  environmentFingerprint: (projectDir: string, probe?: () => string | Promise<string>) => Promise<string> | string;
}

const loadAnalysis = async (): Promise<CacheAnalysisModule> => {
  const loaded = (await import("../src/cache-analysis.ts")) as CacheAnalysisModule;
  for (const name of ["startAnalysis", "stopAnalysis", "applyStep", "dockerStageArgs", "recoverAnalysis"] as const) {
    assert.equal(typeof loaded[name], "function", `cache-analysis.ts exports ${name}`);
  }
  return loaded;
};

const loadHistory = async (): Promise<HistoryModule> => {
  const loaded = (await import("../src/analysis-history.ts")) as HistoryModule;
  for (const name of ["history", "recordRun", "appendStage", "environmentFingerprint"] as const) {
    assert.equal(typeof loaded[name], "function", `analysis-history.ts exports ${name}`);
  }
  return loaded;
};

const writeProject = (root: string, { approvals = [] as string[] } = {}): string => {
  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, ".opencode", "agents"), { recursive: true });
  fs.mkdirSync(path.join(project, ".opencode", "memory"), { recursive: true });
  fs.mkdirSync(path.join(project, ".agents", "skills", "olko-lint"), { recursive: true });
  fs.mkdirSync(path.join(project, ".factory"), { recursive: true });
  fs.writeFileSync(path.join(project, "AGENTS.md"), "# Project rules\n\nKeep the prefix small.\n");
  fs.writeFileSync(path.join(project, "opencode.json"), `${JSON.stringify({
    plugins: ["opencode-agent-memory@0.2.0", "other-plugin@1.0.0"],
    mcp: { servers: { factory: { type: "local", command: ["node", path.join(project, "tools", "server.mjs")] } } },
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(project, ".opencode", "agents", `${AGENT}.md`), [
    "---",
    "description: The workflow agent.",
    "permission:",
    "  skill:",
    "    olko-lint: allow",
    "---",
    "",
    `# ${AGENT}`,
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(project, ".opencode", "agents", "olko-army-python-implementer.md"), "---\ndescription: An unreached agent.\n---\n\n# Unreached\n");
  fs.writeFileSync(path.join(project, ".opencode", "memory", `${AGENT}.md`), "---\nlabel: " + AGENT + "\nlimit: 5000\n---\n\nDurable note.\n");
  fs.writeFileSync(path.join(project, ".opencode", "memory", "olko-army-python-implementer.md"), "---\nlabel: olko-army-python-implementer\nlimit: 5000\n---\n\nOutside the workflow.\n");
  fs.writeFileSync(path.join(project, ".agents", "skills", "olko-lint", "SKILL.md"), "---\nname: olko-lint\ndescription: Lints things. Use when linting a project.\n---\n\nLint body.\n");
  fs.mkdirSync(path.join(project, "tools"), { recursive: true });
  fs.writeFileSync(path.join(project, "tools", "package.json"), `${JSON.stringify({ name: "tools", private: true })}\n`);
  fs.writeFileSync(path.join(project, "tools", "server.mjs"), "export {};\n");
  writeApprovals(project, approvals);
  return project;
};

const writeApprovals = (projectDir: string, steps: string[]): void => {
  const entries = steps.map((step) => ({ workflow: WORKFLOW, step, approvedAt: "2026-12-23T00:00:00.000Z" }));
  fs.mkdirSync(path.join(projectDir, ".factory"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, ".factory", "opencode-approvals.json"), `${JSON.stringify(entries, null, 2)}\n`);
};

const runIdOf = (result: unknown): string => {
  const value = typeof result === "string" ? result : (result as { runId?: unknown } | undefined)?.runId;
  assert.equal(typeof value, "string", "startAnalysis returns the run id");
  assert.ok((value as string).length > 0, "the returned run id is not empty");
  return value as string;
};

const waitFor = async <T>(read: () => T, done: (value: T) => boolean, label: string): Promise<T> => {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

interface FakeOptions {
  systemChars?: Record<string, number>;
  failures?: Record<string, string>;
  gate?: (spec: StageSpec) => Promise<void>;
  image?: string;
  resolvedImage?: string;
  recovered?: string[];
}

interface FakeRunner extends AnalysisRunner {
  stages: StageSpec[];
  removed: string[];
  recovered: { projectId: string; liveRunIds: string[] }[];
  readonly pulls: number;
}

const fakeRunner = (options: FakeOptions = {}): FakeRunner => {
  let image = options.image ?? "image: absent";
  let pulls = 0;
  const stages: StageSpec[] = [];
  const removed: string[] = [];
  const recovered: { projectId: string; liveRunIds: string[] }[] = [];
  return {
    stages,
    removed,
    recovered,
    get pulls() {
      return pulls;
    },
    imageComponent: () => image,
    pull: () => {
      pulls += 1;
      image = options.resolvedImage ?? "sha256:resolved-image";
    },
    runStage: async (spec) => {
      stages.push(spec);
      await options.gate?.(spec);
      const failure = options.failures?.[spec.stage];
      if (failure) throw new Error(failure);
      return { systemChars: options.systemChars?.[spec.stage] ?? 4_000, toolCount: 3, requestBytes: 8_000 };
    },
    remove: (name) => {
      removed.push(name);
    },
    recover: (projectId, liveRunIds) => {
      recovered.push({ projectId, liveRunIds });
      return options.recovered ?? [];
    },
  };
};

const stagesOf = (rows: StageRow[], runId: string): StageRow[] => rows.filter((row) => row.runId === runId);

/** Only the captured frontmatter group: the file body after the closing fence is not YAML. */
const frontmatterOf = (text: string): string => text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";

const stageNamed = (rows: StageRow[], runId: string, stage: string): StageRow => {
  const row = stagesOf(rows, runId).find((entry) => entry.stage === stage);
  assert.ok(row, `the run records a stage row for ${stage}`);
  return row;
};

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

test("builds the pinned Docker arguments for one stage without Docker", async () => {
  const analysis = await loadAnalysis();
  const root = tempDir("analysis-docker-args-");
  const runDir = path.join(root, "analysis", "run-1");
  const cacheDir = path.join(root, "cache");
  const opencodeBin = path.join(root, "bin", "opencode");
  fs.mkdirSync(path.join(root, "repo", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, "repo", "factory", "dist"), { recursive: true });
  fs.writeFileSync(path.join(root, "repo", "factory", "package.json"), "{}\n");
  const serverPath = path.join(root, "repo", "factory", "dist", "stdio.mjs");
  fs.writeFileSync(serverPath, "export {};\n");

  const stage = analysis.dockerStageArgs({
    projectId: "marketplace",
    runId: "run-1",
    stage: "baseline",
    runDir,
    cacheDir,
    opencodeBin,
    uid: 1234,
    gid: 5678,
    agent: AGENT,
    model: "stub/probe",
    mcpPaths: [serverPath],
    port: 4567,
    mcpServers: 2,
  });

  assert.equal(stage.name, "factory-analysis-marketplace-run-1-baseline");
  const args = stage.args.join(" ");
  assert.ok(stage.args.includes(PINNED_IMAGE), `the args name the pinned image ${PINNED_IMAGE}: ${args}`);
  assert.ok(args.includes("--user 1234:5678"), `the container runs as the invoking user: ${args}`);
  assert.ok(args.includes("--network host"), `the container shares the host network: ${args}`);
  assert.ok(args.includes(`--name ${stage.name}`), `the container is named ${stage.name}: ${args}`);
  assert.ok(args.includes(`-v ${path.join(runDir, "baseline")}:/work`), `the stage mirror is mounted at /work: ${args}`);
  assert.ok(args.includes(`-v ${path.join(runDir, "baseline", "state")}:/state`), `the stage state dir is mounted at /state: ${args}`);
  assert.ok(args.includes(`-v ${cacheDir}:/cache/opencode`), `the host package cache is mounted: ${args}`);
  assert.ok(args.includes(`-v ${opencodeBin}:/usr/local/bin/opencode:ro`), `the installed binary is mounted read-only: ${args}`);
  assert.ok(args.includes(`-v ${path.join(root, "repo", "factory")}:${path.join(root, "repo", "factory")}:ro`), `the nearest package root of the MCP command is mounted read-only: ${args}`);
  assert.ok(args.includes("-w /work"), `the workdir is /work: ${args}`);

  const envValue = (name: string): string | undefined => {
    const index = stage.args.findIndex((argument) => argument.startsWith(`${name}=`));
    if (index < 1) return undefined;
    const flag = stage.args[index - 1];
    if (flag !== "-e" && flag !== "--env") return undefined;
    return stage.args[index]?.slice(name.length + 1);
  };
  assert.equal(envValue("HOME"), "/state");
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR"]) {
    const value = envValue(name);
    assert.ok(value, `the args carry ${name}`);
    assert.ok(value.startsWith("/state"), `${name} lives in /state, not ${value}`);
  }
  assert.equal(envValue("XDG_CACHE_HOME"), "/cache");
  assert.equal(envValue("OPENCODE_DISABLE_FILEWATCHER"), "true", "the container disables the OpenCode file watcher so no inotify instance is needed");
  assert.equal(envValue("OPENCODE_FILEWATCHER_DISABLE"), "true", "the container also sets the alternate file-watcher disable flag");
  assert.equal(envValue("OPENCODE_STAGE_PORT"), "4567", "the stage server listens on the reserved port");
  assert.equal(envValue("ANALYSIS_MCP_SERVERS"), "2", "the stage waits for both declared MCP servers");
  assert.equal(envValue("ANALYSIS_AGENT"), AGENT);
  assert.equal(envValue("ANALYSIS_MODEL"), "stub/probe");
  assert.deepEqual(stage.args.slice(-3, -1), ["sh", "-c"], "the container runs the stage server script");
  const script = stage.args.at(-1) ?? "";
  assert.match(script, /opencode serve --hostname 127\.0\.0\.1 --port "\$OPENCODE_STAGE_PORT"/);
  assert.match(script, /opencode run --server .* --agent "\$ANALYSIS_AGENT" --model "\$ANALYSIS_MODEL" warmup/);
  assert.match(script, /grep -c "mcp connected" \/state\/server\.log/);
  assert.match(script, /opencode run --server .* --agent "\$ANALYSIS_AGENT" --model "\$ANALYSIS_MODEL" ping/);
  assert.equal(script.includes("--standalone"), false, "the stage warms a persistent server instead of running standalone");
  assert.equal(stage.logFile, path.join(runDir, "baseline", "container.log"));
  assert.equal(stage.mirrorDir, path.join(runDir, "baseline"));
  assert.equal(stage.stateDir, path.join(runDir, "baseline", "state"));
});

test("refuses without consent, a static agent, the OpenCode binary or Docker", async () => {
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const root = tempDir("analysis-refusals-");
  const project = writeProject(root);
  const runner = fakeRunner();
  const consent = await historyModule.environmentFingerprint(project, () => "image: absent");

  await assert.rejects(
    async () => analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent: "stale-fingerprint" }, runner),
    /fingerprint|consent/i,
    "a mismatched consent fingerprint is refused",
  );
  assert.equal(runner.stages.length, 0, "a refused start runs no stage");

  await assert.rejects(
    async () => analysis.startAnalysis({ projectDir: project, workflow: "hello", tool: "opencode", consent }, runner),
    /agent/i,
    "a workflow with no static agent is refused",
  );

  const dockerless = fakeRunner({ image: "docker: absent" });
  const dockerlessConsent = await historyModule.environmentFingerprint(project, () => "docker: absent");
  await assert.rejects(
    async () => analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent: dockerlessConsent }, dockerless),
    /docker/i,
    "an unavailable Docker daemon is refused with a message naming Docker",
  );

  const home = tempDir("analysis-no-opencode-home-");
  const missing = path.join(home, ".opencode", "bin", "opencode");
  await withEnv({ HOME: home, PATH: "", OPENCODE_BIN: undefined }, async () => {
    const fingerprint = await historyModule.environmentFingerprint(project, () => "sha256:resolved-image");
    await assert.rejects(
      async () => analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent: fingerprint }, fakeRunner()),
      (error: unknown) => String((error as Error).message).includes(missing),
      `the refusal names the resolved OpenCode path ${missing}`,
    );
  });
});

test("records a failed stage with its container log path", async () => {
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const root = tempDir("analysis-failure-");
  const project = writeProject(root, { approvals: PREFIX_STEPS });
  const runner = fakeRunner({ failures: { "m3-mcp": "container exited 1" } });
  const consent = await historyModule.environmentFingerprint(project, () => "image: absent");

  const runId = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent }, runner));
  const { runs, stages } = await waitFor(
    () => historyModule.history(project),
    (value) => value.runs.find((row) => row.id === runId)?.status !== "running",
    `run ${runId} to finish`,
  );

  const failed = stageNamed(stages, runId, "m3-mcp");
  assert.equal(failed.status, "failed");
  assert.match(String(failed.note ?? ""), /container\.log/, "the failed stage note carries the container log path");
  assert.equal(stageNamed(stages, runId, "m4-memory").status, "unapproved", "the remaining stages are not run after a failure");
  const run = runs.find((row) => row.id === runId);
  assert.equal(run?.status, "failed");
  assert.ok(run?.finishedAt, "a failed run carries finishedAt");
  assert.match(String(run?.error ?? ""), /exit|failed/i);
});

test("stops a running stage, removes its container and keeps the mirrors only when asked", async () => {
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const root = tempDir("analysis-stop-");
  const project = writeProject(root, { approvals: PREFIX_STEPS });
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = (): void => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const runner = fakeRunner({
    gate: async () => {
      entered();
      await gate;
    },
  });
  const consent = await historyModule.environmentFingerprint(project, () => "image: absent");

  const runId = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent }, runner));
  await started;
  const running = await waitFor(
    () => historyModule.history(project),
    (value) => value.stages.some((row) => row.runId === runId && row.stage === "baseline" && row.status === "running"),
    "the baseline stage to run",
  );
  assert.equal(running.runs.find((row) => row.id === runId)?.status, "running");

  await analysis.stopAnalysis(runId);
  release();

  const stopped = await waitFor(
    () => historyModule.history(project),
    (value) => value.runs.find((row) => row.id === runId)?.status === "stopped",
    "the run to be stopped",
  );
  const run = stopped.runs.find((row) => row.id === runId);
  assert.equal(run?.status, "stopped");
  assert.ok(run?.finishedAt, "a stopped run carries finishedAt");
  const baseline = stageNamed(stopped.stages, runId, "baseline");
  assert.equal(baseline.status, "stopped");
  assert.ok(baseline.finishedAt, "the running stage is marked stopped with finishedAt");
  assert.equal(runner.removed.length, 1, "stopping removes the running stage container");
  assert.match(runner.removed[0]!, /^factory-analysis-.+-baseline$/);
  assert.ok(runner.removed[0]!.includes(runId));
  assert.equal(fs.existsSync(path.join(project, ".factory", "analysis", runId)), false, "stopping removes the run directory");

  const kept = fakeRunner();
  const keptConsent = await historyModule.environmentFingerprint(project, () => "image: absent");
  await withEnv({ FACTORY_ANALYSIS_KEEP: "1" }, async () => {
    const keepRun = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent: keptConsent }, kept));
    await waitFor(
      () => historyModule.history(project),
      (value) => value.runs.find((row) => row.id === keepRun)?.status !== "running",
      `run ${keepRun} to finish`,
    );
    assert.equal(fs.existsSync(path.join(project, ".factory", "analysis", keepRun)), true, "FACTORY_ANALYSIS_KEEP=1 keeps the stage mirrors");
  });
});

test("recovers leftover containers before relabelling rows the previous viewer left running", async () => {
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const root = tempDir("analysis-recovery-");
  const project = writeProject(root, { approvals: ["m2-skills"] });
  const projectId = "marketplace";
  const leftover = "factory-analysis-marketplace-crashed-run-baseline";
  historyModule.recordRun(project, {
    id: "crashed-run",
    projectId,
    workflow: WORKFLOW,
    tool: "opencode",
    agent: AGENT,
    status: "running",
    startedAt: "2026-12-23T10:00:00.000Z",
  });
  historyModule.appendStage(project, {
    runId: "crashed-run",
    stage: "baseline",
    status: "running",
  });

  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runner = fakeRunner({
    gate: async () => {
      await gate;
    },
    recovered: [leftover],
  });
  const consent = await historyModule.environmentFingerprint(project, () => "image: absent");
  const liveRunId = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent }, runner));

  const recovered = await analysis.recoverAnalysis({ projectDir: project, projectId }, runner);
  const recovery = runner.recovered.find((entry) => entry.liveRunIds.includes(liveRunId));
  assert.ok(recovery, "recovery asks the runner to remove leftover containers and skips the live run id");
  assert.equal(recovery.projectId, projectId);
  assert.deepEqual((recovered as { removed?: string[] } | undefined)?.removed, [leftover]);

  const { runs, stages } = historyModule.history(project);
  const crashed = runs.find((row) => row.id === "crashed-run");
  assert.equal(crashed?.status, "stopped");
  assert.ok(crashed?.finishedAt, "the recovered run carries finishedAt");
  const crashedStage = stages.find((row) => row.runId === "crashed-run" && row.stage === "baseline");
  assert.equal(crashedStage?.status, "stopped");
  assert.match(String(crashedStage?.note ?? ""), /viewer restarted/);
  assert.equal(runs.find((row) => row.id === liveRunId)?.status, "running", "the live run is not relabelled");
  release();
  await waitFor(
    () => historyModule.history(project),
    (value) => value.runs.find((row) => row.id === liveRunId)?.status !== "running",
    "the live run to finish",
  );
});
