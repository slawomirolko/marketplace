import "./isolated-home.ts";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { tempDir } from "./temp.ts";

export const WORKFLOW = "olko-review";
export const AGENT = "olko-review-orchestrator";
export const PREFIX_STEPS = ["m1-scope", "m2-skills", "m3-mcp", "m4-memory", "m5-optimizer"];

const opencodeStub = path.join(tempDir("analysis-opencode-bin-"), "opencode");
fs.writeFileSync(opencodeStub, "#!/bin/sh\necho 'opencode test'\n", { mode: 0o755 });
process.env.OPENCODE_BIN = opencodeStub;

interface StageSpec {
  name: string;
  logFile: string;
  mirrorDir: string;
  stage: string;
  runId: string;
  projectId: string;
  scenario: {
    id?: string;
    workflow: string;
    goal: string;
    fixture: { assetsFrom?: string; files?: Record<string, string> };
    checks?: unknown[];
    model: { driver?: string };
  };
}

interface StageCapture {
  systemChars: number;
  toolCount: number;
  requestBytes: number;
  tokens?: number;
  requests?: number;
  workflowStatus?: string;
  checksPassed?: boolean;
  evidence?: Record<string, unknown>;
}

interface AnalysisRunner {
  imageComponent: () => Promise<string> | string;
  pull: () => Promise<void> | void;
  runStage: (spec: StageSpec) => Promise<StageCapture> | StageCapture;
  parallelStages?: boolean;
  remove: (name: string) => Promise<void> | void;
  recover: (projectId: string, liveRunIds: string[]) => Promise<string[]> | string[];
}

interface StartInput {
  projectDir: string;
  workflow: string;
  tool: "opencode" | "codex";
  consent: string;
}

interface CacheAnalysisModule {
  startAnalysis: (input: StartInput, runner?: AnalysisRunner) => Promise<unknown>;
  stopAnalysis: (runId: string) => Promise<void>;
  applyStep: (stepId: string, mirrorDir: string, audit: unknown) => unknown;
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
  requests?: number | null;
  workflowStatus?: string | null;
  checksPassed?: boolean | null;
  evidence?: Record<string, unknown> | null;
}

interface HistoryModule {
  history: (projectDir: string) => { runs: RunRow[]; stages: StageRow[] };
  recordRun: (projectDir: string, row: Partial<RunRow>) => void;
  appendStage: (projectDir: string, row: Partial<StageRow>) => void;
  environmentFingerprint: (projectDir: string, probe?: () => string | Promise<string>) => Promise<string> | string;
}

export const loadAnalysis = async (): Promise<CacheAnalysisModule> => {
  const loaded = (await import("../../src/cache-analysis.ts")) as CacheAnalysisModule;
  for (const name of ["startAnalysis", "stopAnalysis", "applyStep", "recoverAnalysis"] as const) {
    assert.equal(typeof loaded[name], "function", `cache-analysis.ts exports ${name}`);
  }
  return loaded;
};

export const loadHistory = async (): Promise<HistoryModule> => {
  const loaded = (await import("../../src/analysis-history.ts")) as HistoryModule;
  for (const name of ["history", "recordRun", "appendStage", "environmentFingerprint"] as const) {
    assert.equal(typeof loaded[name], "function", `analysis-history.ts exports ${name}`);
  }
  return loaded;
};

export const writeProject = (root: string, { approvals = [] as string[] } = {}): string => {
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

export const writeApprovals = (projectDir: string, steps: string[]): void => {
  const entries = steps.map((step) => ({ workflow: WORKFLOW, step, approvedAt: "2026-12-23T00:00:00.000Z" }));
  fs.mkdirSync(path.join(projectDir, ".factory"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, ".factory", "opencode-approvals.json"), `${JSON.stringify(entries, null, 2)}\n`);
};

export const runIdOf = (result: unknown): string => {
  const value = typeof result === "string" ? result : (result as { runId?: unknown } | undefined)?.runId;
  assert.equal(typeof value, "string", "startAnalysis returns the run id");
  assert.ok((value as string).length > 0, "the returned run id is not empty");
  return value as string;
};

export const waitFor = async <T>(read: () => T, done: (value: T) => boolean, label: string): Promise<T> => {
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
  parallelStages?: boolean;
}

interface FakeRunner extends AnalysisRunner {
  stages: StageSpec[];
  removed: string[];
  recovered: { projectId: string; liveRunIds: string[] }[];
  readonly pulls: number;
}

export const fakeRunner = (options: FakeOptions = {}): FakeRunner => {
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
    ...(options.parallelStages ? { parallelStages: true } : {}),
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
      return {
        systemChars: options.systemChars?.[spec.stage] ?? 4_000,
        toolCount: 3,
        requestBytes: 8_000,
        requests: 2,
        workflowStatus: "done",
        checksPassed: true,
        evidence: {
          workflowStatus: "done",
          requests: 2,
          checksPassed: true,
          changes: ["hello.txt"],
          gitActions: [{ action: "push", accepted: true, repo: "project.git" }],
        },
      };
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

export const stagesOf = (rows: StageRow[], runId: string): StageRow[] => rows.filter((row) => row.runId === runId);

/** Only the captured frontmatter group: the file body after the closing fence is not YAML. */
export const frontmatterOf = (text: string): string => text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";

export const stageNamed = (rows: StageRow[], runId: string, stage: string): StageRow => {
  const row = stagesOf(rows, runId).find((entry) => entry.stage === stage);
  assert.ok(row, `the run records a stage row for ${stage}`);
  return row;
};
