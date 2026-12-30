import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { ANALYSIS_IMAGE, dockerImageComponent } from "./analysis-history.ts";
import { applyStep, mcpEntries } from "./analysis-mirror.ts";
import { removeLeftoverContainers } from "./analysis-recovery.ts";
import { capturedRequest, mcpStartFailure, mirrorProject, startCaptureStub, writeStubProvider } from "./capture.ts";
import type { CapturedRequest } from "./capture.ts";
import type { DockerStage, DockerStageInput, AnalysisRunner, StageMeasurement, StageSpec, StepAudit } from "./cache-analysis-types.ts";
import { errorMessage } from "./errors.ts";

const STUB_MODEL = "stub/probe";
const STAGE_TIMEOUT_MS = 600_000;

export const containerName = (projectId: string, runId: string, stage: string): string => `factory-analysis-${projectId}-${runId}-${stage}`;

const packageCache = (): string => path.join(os.homedir(), ".cache", "opencode");

const userId = (): number => (typeof process.getuid === "function" ? process.getuid() : 0);

const groupId = (): number => (typeof process.getgid === "function" ? process.getgid() : 0);

const packageRoot = (file: string): string | null => {
  let dir = path.dirname(file);
  for (;;) {
    if (fs.existsSync(path.join(dir, "package.json")) || fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
};

const mountRoots = (files: readonly string[]): string[] => {
  const roots = new Set<string>();
  for (const file of files) {
    if (!path.isAbsolute(file) || !fs.existsSync(file)) continue;
    const root = packageRoot(file);
    if (root) roots.add(root);
  }
  return [...roots].sort((left, right) => left.localeCompare(right));
};

const STAGE_SCRIPT = [
  'opencode serve --hostname 127.0.0.1 --port "$OPENCODE_STAGE_PORT" --print-logs >/state/server.log 2>&1 &',
  "pid=$!",
  "trap 'kill $pid 2>/dev/null || true' EXIT",
  'for i in $(seq 1 300); do grep -q "server listening" /state/server.log && break; sleep 0.1; done',
  'grep -q "server listening" /state/server.log || { cat /state/server.log >&2; exit 1; }',
  'opencode run --server "http://127.0.0.1:$OPENCODE_STAGE_PORT" --agent "$ANALYSIS_AGENT" --model "$ANALYSIS_MODEL" warmup >/state/warmup.log 2>&1 || { cat /state/warmup.log >&2; exit 1; }',
  'if [ "$ANALYSIS_MCP_SERVERS" -gt 0 ]; then',
  '  for i in $(seq 1 300); do',
  '    count=$(grep -c "mcp connected" /state/server.log || true)',
  '    [ "$count" -ge "$ANALYSIS_MCP_SERVERS" ] && break',
  '    sleep 0.1',
  '  done',
  '  count=$(grep -c "mcp connected" /state/server.log || true)',
  '  [ "$count" -ge "$ANALYSIS_MCP_SERVERS" ] || { cat /state/server.log >&2; exit 1; }',
  'fi',
  'opencode run --server "http://127.0.0.1:$OPENCODE_STAGE_PORT" --agent "$ANALYSIS_AGENT" --model "$ANALYSIS_MODEL" ping >/state/ping.log 2>&1 || { cat /state/ping.log >&2; exit 1; }',
].join("\n");

const mcpPaths = (mirrorDir: string): string[] =>
  mcpEntries(mirrorDir)
    .map(([, entry]) => (entry as { command?: unknown } | null)?.command)
    .filter((command): command is string[] => Array.isArray(command) && command.every((part) => typeof part === "string"))
    .flatMap((command) => command.filter((part) => path.isAbsolute(part)));

const mcpServerCount = (mirrorDir: string): number => mcpEntries(mirrorDir).length;

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 4096;
      server.close(() => resolve(port));
    });
  });

export const dockerStageArgs = (input: DockerStageInput): DockerStage => {
  const mirrorDir = path.join(input.runDir, input.stage);
  const stateDir = path.join(mirrorDir, "state");
  const name = containerName(input.projectId, input.runId, input.stage);
  const args = [
    "run",
    "--rm",
    "--name",
    name,
    "--network",
    "host",
    "--user",
    `${input.uid}:${input.gid}`,
    "-w",
    "/work",
    "-v",
    `${mirrorDir}:/work`,
    "-v",
    `${stateDir}:/state`,
    "-v",
    `${input.cacheDir}:/cache/opencode`,
    "-v",
    `${input.opencodeBin}:/usr/local/bin/opencode:ro`,
    ...mountRoots(input.mcpPaths).flatMap((root) => ["-v", `${root}:${root}:ro`]),
    "-e",
    "HOME=/state",
    "-e",
    "PWD=/work",
    "-e",
    "XDG_CONFIG_HOME=/state/config",
    "-e",
    "XDG_DATA_HOME=/state/data",
    "-e",
    "XDG_STATE_HOME=/state/state",
    "-e",
    "XDG_RUNTIME_DIR=/state/runtime",
    "-e",
    "XDG_CACHE_HOME=/cache",
    "-e",
    "OPENCODE_DISABLE_FILEWATCHER=true",
    "-e",
    "OPENCODE_FILEWATCHER_DISABLE=true",
    "-e",
    "OPENCODE_PASSWORD=analysis-stage",
    "-e",
    `OPENCODE_STAGE_PORT=${input.port ?? 4096}`,
    "-e",
    `ANALYSIS_MCP_SERVERS=${input.mcpServers ?? 0}`,
    "-e",
    `ANALYSIS_AGENT=${input.agent}`,
    "-e",
    `ANALYSIS_MODEL=${input.model}`,
    ANALYSIS_IMAGE,
    "sh",
    "-c",
    STAGE_SCRIPT,
  ];
  return { name, args, logFile: path.join(mirrorDir, "container.log"), mirrorDir, stateDir };
};

export const stageSpecFor = async (input: {
  projectDir: string;
  projectId: string;
  runId: string;
  stage: string;
  runDir: string;
  opencodeBin: string;
  agent: string;
  audit: StepAudit;
}): Promise<{ spec: StageSpec; note: string | null }> => {
  const mirrorDir = path.join(input.runDir, input.stage);
  fs.rmSync(mirrorDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(mirrorDir, "state"), { recursive: true });
  mirrorProject(input.projectDir, mirrorDir);
  const applied = input.stage === "baseline" ? null : applyStep(input.stage, mirrorDir, input.audit);
  const docker = dockerStageArgs({
    projectId: input.projectId,
    runId: input.runId,
    stage: input.stage,
    runDir: input.runDir,
    cacheDir: packageCache(),
    opencodeBin: input.opencodeBin,
    uid: userId(),
    gid: groupId(),
    agent: input.agent,
    model: STUB_MODEL,
    mcpPaths: mcpPaths(mirrorDir),
    mcpServers: mcpServerCount(mirrorDir),
    port: await freePort(),
  });
  return { spec: { ...docker, stage: input.stage, runId: input.runId, projectId: input.projectId }, note: applied?.note ?? null };
};

const removeContainer = (name: string): void => {
  try {
    execFileSync("docker", ["rm", "-f", name], { stdio: "ignore", timeout: 30_000 });
  } catch {
    return;
  }
};

const runContainer = (name: string, args: string[], logFile: string, timeoutMs: number): Promise<number | null> =>
  new Promise((resolve, reject) => {
    const log = fs.openSync(logFile, "w");
    const child = spawn("docker", args, { stdio: ["ignore", "ignore", log] });
    let done = false;
    const finish = (value: number | null, error?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fs.closeSync(log);
      if (error) reject(error instanceof Error ? error : new Error(String(error)));
      else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      removeContainer(name);
      finish(null);
    }, timeoutMs);
    child.once("error", (error) => finish(null, error));
    child.once("exit", (code) => finish(code));
  });

const runDockerStage = async (spec: StageSpec): Promise<StageMeasurement> => {
  const stub = await startCaptureStub();
  try {
    writeStubProvider(spec.mirrorDir, stub.port);
    fs.mkdirSync(spec.stateDir, { recursive: true });
    const code = await runContainer(spec.name, spec.args, spec.logFile, STAGE_TIMEOUT_MS).catch((error: unknown) => {
      throw new Error(`the ${spec.stage} container could not start: ${errorMessage(error)} (log ${spec.logFile})`);
    });
    if (code !== 0) throw new Error(`the ${spec.stage} container did not finish cleanly (exit ${code ?? "killed"}) (log ${spec.logFile})`);
    const failure = mcpStartFailure(fs.readFileSync(spec.logFile, "utf8"));
    if (failure) throw new Error(`a configured MCP server failed to start: ${failure} (log ${spec.logFile})`);
    const capture: CapturedRequest | null = capturedRequest(stub.requests);
    if (!capture) throw new Error(`the ${spec.stage} stage captured no completion request (log ${spec.logFile})`);
    return capture;
  } finally {
    await stub.close();
  }
};

export const defaultAnalysisRunner = (): AnalysisRunner => ({
  imageComponent: () => dockerImageComponent(),
  pull: () => {
    execFileSync("docker", ["pull", ANALYSIS_IMAGE], { stdio: "ignore", timeout: 600_000 });
  },
  runStage: runDockerStage,
  remove: (name) => removeContainer(name),
  recover: (projectId: string, liveRunIds: string[]) => removeLeftoverContainers(projectId, liveRunIds),
});
