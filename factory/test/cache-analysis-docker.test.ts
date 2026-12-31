import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { withEnv } from "./helpers/env.ts";
import { tempDir } from "./helpers/temp.ts";

interface SandboxStageSpec {
  name: string;
  logFile: string;
  mirrorDir: string;
  stage: string;
  runId: string;
  projectId: string;
  scenario: {
    workflow: string;
    goal: string;
    fixture: { assetsFrom?: string; files?: Record<string, string> };
    model: { driver?: string };
    timeoutMs?: number;
  };
}

interface AnalysisSandboxModule {
  containerName: (projectId: string, runId: string, stage: string) => string;
  runSandboxStage: (spec: SandboxStageSpec) => Promise<unknown>;
  defaultAnalysisRunner: () => {
    parallelStages?: boolean;
    runStage: (spec: SandboxStageSpec) => Promise<unknown> | unknown;
    imageComponent: () => Promise<string> | string;
    pull: () => Promise<void> | void;
    remove: (name: string) => Promise<void> | void;
    recover: (projectId: string, liveRunIds: string[]) => Promise<string[]> | string[];
  };
}

const loadSandbox = async (): Promise<AnalysisSandboxModule> => {
  const loaded = (await import("../src/analysis-sandbox.ts")) as AnalysisSandboxModule;
  for (const name of ["containerName", "runSandboxStage", "defaultAnalysisRunner"] as const) {
    assert.equal(typeof loaded[name], "function", `analysis-sandbox.ts exports ${name}`);
  }
  return loaded;
};

test("exposes one parallel sandbox runner for every analysis stage", async () => {
  const sandbox = await loadSandbox();
  const runner = sandbox.defaultAnalysisRunner();
  assert.equal(runner.parallelStages, true, "the default runner runs one disposable sandbox per stage in parallel");
  assert.equal(runner.runStage, sandbox.runSandboxStage, "the runner executes each stage through the sandbox workflow");
  assert.equal(typeof runner.imageComponent, "function");
  assert.equal(typeof runner.pull, "function");
  assert.equal(typeof runner.remove, "function");
  assert.equal(typeof runner.recover, "function");
  assert.equal(sandbox.containerName("marketplace", "analysis-1234", "baseline"), "factory-analysis-marketplace-analysis-1234-baseline");
  assert.equal(sandbox.containerName("marketplace", "analysis-1234", "m2-skills"), "factory-analysis-marketplace-analysis-1234-m2-skills");
});

test("a sandbox stage refuses to start when the OpenCode binary is missing", async () => {
  const sandbox = await loadSandbox();
  const home = tempDir("analysis-sandbox-no-opencode-");
  const missing = path.join(home, ".opencode", "bin", "opencode");
  const runDir = tempDir("analysis-sandbox-stage-");
  const mirrorDir = path.join(runDir, "baseline");
  const spec: SandboxStageSpec = {
    name: sandbox.containerName("marketplace", "analysis-1234", "baseline"),
    logFile: path.join(mirrorDir, "container.log"),
    mirrorDir,
    stage: "baseline",
    runId: "analysis-1234",
    projectId: "marketplace",
    scenario: {
      workflow: "olko-review",
      goal: "Create hello.txt.",
      fixture: { assetsFrom: mirrorDir, files: { "README.md": "# fixture\n" } },
      model: { driver: "hello-world" },
      timeoutMs: 60_000,
    },
  };
  await withEnv({ HOME: home, PATH: "", OPENCODE_BIN: undefined }, async () => {
    await assert.rejects(
      async () => sandbox.runSandboxStage(spec),
      (error: unknown) => String((error as Error).message).includes(missing),
      `the sandbox refusal names the resolved OpenCode path ${missing}`,
    );
  });
});
