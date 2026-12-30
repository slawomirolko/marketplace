import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { withEnv } from "./helpers/env.ts";
import { tempDir } from "./helpers/temp.ts";
import {
  AGENT,
  PINNED_IMAGE,
  PREFIX_STEPS,
  WORKFLOW,
  fakeRunner,
  loadAnalysis,
  loadHistory,
  runIdOf,
  stageNamed,
  waitFor,
  writeProject,
} from "./helpers/cache-analysis.ts";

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
