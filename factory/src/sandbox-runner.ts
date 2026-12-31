import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { ANALYSIS_IMAGE } from "./analysis-history.ts";
import { applyStep } from "./cache-analysis.ts";
import { openCodeBinary } from "./capture.ts";
import { auditOpenCode } from "./opencode-audit.ts";
import { FACTORY_DIR } from "./paths.ts";
import type {
  SandboxGatewayRecord,
  SandboxGatewayResult,
  SandboxModelReply,
  SandboxModelReplyFunction,
  SandboxPullRequestPolicy,
  SandboxGitPushPolicy,
  RunningSandboxGateway,
} from "./sandbox-gateway.ts";
import { startSandboxGateway } from "./sandbox-gateway.ts";
import { helloWorldModel } from "./sandbox-model.ts";
import type { Run, RunInput } from "./types.ts";
import { workflowsDir } from "./workflows.ts";

export interface SandboxFixture {
  files?: Record<string, string>;
  assetsFrom?: string;
  branch?: string;
  commitMessage?: string;
}

export type SandboxCheck =
  | { kind: "file"; path: string; exists?: boolean; equals?: string; contains?: string; notContains?: string }
  | { kind: "gitCommit"; messageContains?: string }
  | { kind: "gitBranch"; name: string }
  | { kind: "pullRequest"; titleContains?: string; head?: string; base?: string };

export type SandboxModelSpec =
  | { replies: readonly SandboxModelReply[]; driver?: undefined }
  | { driver: "hello-world"; replies?: undefined; title?: string; branch?: string }
  | { reply: SandboxModelReplyFunction; replies?: undefined; driver?: undefined };

export interface SandboxScenario {
  id?: string;
  workflow: string;
  goal: string;
  input?: RunInput;
  fixture: SandboxFixture;
  answers?: Record<string, string>;
  model: SandboxModelSpec;
  gateway?: { gitPush?: SandboxGitPushPolicy; pullRequest?: SandboxPullRequestPolicy; repository?: string };
  checks?: SandboxCheck[];
  timeoutMs?: number;
}

export interface SandboxRunOptions {
  stateRoot: string;
  scenario: SandboxScenario;
  stepId?: string;
  workflowsDir?: string;
  marketplaceDir?: string;
  configFile?: string;
  timeoutMs?: number;
  keepWorkspace?: boolean;
  containerName?: string;
  logFile?: string;
}

export interface SandboxCheckResult {
  check: SandboxCheck;
  ok: boolean;
  detail: string;
}

export interface SandboxRunResult {
  runId: string;
  scenarioId: string;
  workflow: string;
  stepId: string | null;
  ok: boolean;
  error?: string;
  workflowStatus?: string;
  answersUsed?: Record<string, string>;
  run?: Run;
  gateway: SandboxGatewayResult;
  modelRequests: SandboxGatewayRecord[];
  checks: SandboxCheckResult[];
  passed: boolean;
  changes: { status: string[]; files: string[]; log: string[] };
  containerExitCode: number | null;
  durationMs: number;
  logTail: string;
  workspaceDir: string;
}

const SANDBOX_IMAGE_TAG = "factory-sandbox:node24-git";
const DEFAULT_REPOSITORY = "sandbox/project";
const SANDBOX_GIT_NAME = "Sandbox User";
const SANDBOX_GIT_EMAIL = "sandbox@example.invalid";
const DOCKER_TIMEOUT_MS = 60_000;
const DOCKER_BUILD_TIMEOUT_MS = 600_000;
const SANDBOX_GIT_ENV = {
  GIT_AUTHOR_NAME: SANDBOX_GIT_NAME,
  GIT_AUTHOR_EMAIL: SANDBOX_GIT_EMAIL,
  GIT_COMMITTER_NAME: SANDBOX_GIT_NAME,
  GIT_COMMITTER_EMAIL: SANDBOX_GIT_EMAIL,
  GIT_TERMINAL_PROMPT: "0",
};

const commandOutput = (command: string, args: string[], timeout = DOCKER_BUILD_TIMEOUT_MS): string => {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout }).trim();
};

export const ensureSandboxImage = (): string => {
  const configured = process.env.FACTORY_SANDBOX_IMAGE?.trim();
  if (configured) return configured;
  try {
    commandOutput("docker", ["image", "inspect", "--format", "{{.Id}}", SANDBOX_IMAGE_TAG], 30_000);
    return SANDBOX_IMAGE_TAG;
  } catch {}
  const dockerfile = path.join(FACTORY_DIR, "docker", "sandbox.Dockerfile");
  if (!fs.existsSync(dockerfile)) throw new Error(`the sandbox Dockerfile ${dockerfile} is missing`);
  try {
    execFileSync("docker", ["build", "-t", SANDBOX_IMAGE_TAG, "-f", dockerfile, path.dirname(dockerfile)], { stdio: ["ignore", "pipe", "pipe"], timeout: DOCKER_BUILD_TIMEOUT_MS });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer | string }).stderr;
    const detail = stderr ? String(stderr).slice(-1200) : error instanceof Error ? error.message : String(error);
    throw new Error(`the sandbox image ${SANDBOX_IMAGE_TAG} could not be built: ${detail}`);
  }
  return SANDBOX_IMAGE_TAG;
};

const GH_SHIM = `#!/usr/bin/env node
const base = process.env.SANDBOX_GATEWAY_URL;
const repo = process.env.SANDBOX_REPOSITORY || "${DEFAULT_REPOSITORY}";
if (!base) {
  console.error("gh shim needs SANDBOX_GATEWAY_URL");
  process.exit(2);
}
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const api = async (method, path, body) => {
  const response = await fetch(base + "/github" + path, {
    method,
    headers: { "content-type": "application/json", authorization: "Bearer sandbox-token" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: response.ok, status: response.status, data };
};
const main = async () => {
  if (args[0] === "auth") {
    console.log("github.com: logged in as sandbox-user");
    return 0;
  }
  if (args[0] === "pr" && args[1] === "create") {
    const title = option("--title") || "Sandbox pull request";
    const head = option("--head") || "feature/sandbox-hello";
    const baseBranch = option("--base") || "main";
    const body = option("--body") || "";
    const list = await api("GET", "/repos/" + repo + "/pulls");
    const existing = Array.isArray(list.data) ? list.data.find((pr) => pr.head && pr.head.ref === head) : undefined;
    if (existing) {
      console.log(existing.url);
      return 0;
    }
    const created = await api("POST", "/repos/" + repo + "/pulls", { title, body, head, base: baseBranch });
    if (!created.ok) {
      console.error(created.data && created.data.message ? created.data.message : "pull request failed");
      return 1;
    }
    console.log(created.data.html_url || created.data.url);
    return 0;
  }
  if (args[0] === "pr" && (args[1] === "view" || args[1] === "list")) {
    const number = args[2] && /^[0-9]+$/.test(args[2]) ? "/" + args[2] : "";
    const result = await api("GET", "/repos/" + repo + "/pulls" + number);
    if (!result.ok) {
      console.error(result.data && result.data.message ? result.data.message : "pull request read failed");
      return 1;
    }
    console.log(JSON.stringify(result.data));
    return 0;
  }
  if (args[0] === "api") {
    const endpoint = args.slice(1).find((arg) => !arg.startsWith("-")) || "/repos/" + repo;
    const withoutHost = endpoint.replace("https://", "").replace("http://", "");
    const slash = withoutHost.indexOf("/");
    const rawPath = slash >= 0 ? withoutHost.slice(slash) : "/repos/" + repo;
    const path = rawPath.startsWith("/api/v3") ? rawPath.slice("/api/v3".length) : rawPath;
    const result = await api("GET", path.startsWith("/repos/") ? path : "/repos/" + repo + (path.startsWith("/") ? path : "/" + path));
    if (!result.ok) {
      console.error(result.data && result.data.message ? result.data.message : "GitHub API failed");
      return 1;
    }
    console.log(JSON.stringify(result.data));
    return 0;
  }
  console.error("unsupported gh command: " + args.join(" "));
  return 1;
};
main().then((code) => process.exit(code)).catch((error) => { console.error(error && error.message ? error.message : String(error)); process.exit(1); });
`;

const MCP_CAPTURE_SCRIPT = `import fs from "node:fs";
import { spawn } from "node:child_process";

const configFile = "/work/project/opencode.json";
const catalogDir = "/state/mcp-catalogs";

const capture = (command) =>
  new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command[0], command.slice(1), {
        cwd: "/work/project",
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      reject(error);
      return;
    }
    let buffer = "";
    let stderr = "";
    let settled = false;
    let nextId = 1;
    const pending = new Map();
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGKILL");
      } catch {}
      if (error) reject(new Error(String(error.message || error) + (stderr ? ": " + stderr.slice(-500) : "")));
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("MCP startup timed out")), 15000);
    const send = (method, params) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }) + "\\n");
      });
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = pending.get(message.id);
        if (!entry) continue;
        pending.delete(message.id);
        if (message.error) entry.rej(new Error(message.error.message || JSON.stringify(message.error)));
        else entry.res(message.result);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish(error));
    child.on("exit", (code) => {
      if (!settled) finish(new Error("MCP server exited with code " + code));
    });
    (async () => {
      const initialize = await send("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "factory-sandbox-mcp-capture", version: "1" },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\\n");
      const tools = [];
      let cursor;
      do {
        const result = await send("tools/list", cursor ? { cursor } : {});
        tools.push(...(Array.isArray(result.tools) ? result.tools : []));
        cursor = result.nextCursor;
      } while (cursor);
      finish(null, { initialize, tools });
    })().catch((error) => finish(error));
  });

const main = async () => {
  if (!fs.existsSync(configFile)) return;
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  const mcp = config.mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return;
  const groups = [];
  if (mcp.servers && typeof mcp.servers === "object" && !Array.isArray(mcp.servers)) groups.push(mcp.servers);
  else groups.push(mcp);
  let changed = false;
  for (const group of groups) {
    for (const [name, entry] of Object.entries(group)) {
      if (!entry || typeof entry !== "object" || entry.type !== "local" || !Array.isArray(entry.command) || entry.command.length === 0) continue;
      try {
        const catalog = await capture(entry.command);
        fs.mkdirSync(catalogDir, { recursive: true });
        const safe = String(name).replace(/[^a-zA-Z0-9._-]/g, "_");
        fs.writeFileSync(catalogDir + "/" + safe + ".json", JSON.stringify(catalog));
        changed = true;
      } catch (error) {
        console.error("MCP capture failed for " + name + ": " + (error && error.message ? error.message : String(error)));
      }
    }
  }
  if (changed) fs.writeFileSync("/state/mcp-catalogs/ready", "1\\n");
};
main().catch((error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exitCode = 1;
});
`;
interface SandboxMcpPrepInput {
  image: string;
  workspace: string;
  stateDir: string;
  inputDir: string;
  caDir: string;
  marketplaceDir: string;
  workflowsDir?: string;
  appDir: string;
  specDir: string;
  openCodeBin: string;
  cacheDir: string;
  gatewayUrl: string;
  uid: number;
  gid: number;
  timeoutMs: number;
}

const mcpShimSource = (catalog: unknown): string => {
  return `const catalog = ${JSON.stringify(catalog)};
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const handle = (message) => {
  if (message.id === undefined) return;
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: catalog.initialize });
    return;
  }
  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: catalog.tools } });
    return;
  }
  if (message.method === "prompts/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { prompts: [] } });
    return;
  }
  if (message.method === "resources/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { resources: [] } });
    return;
  }
  if (message.method === "resources/templates/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { resourceTemplates: [] } });
    return;
  }
  if (message.method === "ping") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "tools/call") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "MCP tools are simulated in the sandbox" }], isError: true } });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const newline = buffer.indexOf("\\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch {}
  }
});
`;
};

const mcpEntryGroups = (config: Record<string, unknown>): Record<string, unknown>[] => {
  const mcp = config.mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return [];
  const record = mcp as Record<string, unknown>;
  if (record.servers && typeof record.servers === "object" && !Array.isArray(record.servers)) return [record.servers as Record<string, unknown>];
  return [record];
};

const prepareSandboxMcp = (input: SandboxMcpPrepInput): void => {
  const configFile = path.join(input.workspace, "opencode.json");
  if (!fs.existsSync(configFile)) return;
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(fs.readFileSync(configFile, "utf8")) as Record<string, unknown>;
  } catch {
    return;
  }
  const groups = mcpEntryGroups(config);
  const hasLocalMcp = groups.some((group) =>
    Object.values(group).some(
      (entry) =>
        Boolean(entry) &&
        typeof entry === "object" &&
        (entry as { type?: unknown }).type === "local" &&
        Array.isArray((entry as { command?: unknown }).command) &&
        ((entry as { command?: unknown[] }).command?.length ?? 0) > 0,
    ),
  );
  if (!hasLocalMcp) return;
  const scriptFile = path.join(input.inputDir, "capture-mcp.mjs");
  fs.writeFileSync(scriptFile, MCP_CAPTURE_SCRIPT);
  const catalogDir = path.join(input.stateDir, "mcp-catalogs");
  fs.mkdirSync(catalogDir, { recursive: true });
  const customWorkflows = input.workflowsDir !== undefined;
  const mounts = sandboxMounts({
    workspace: input.workspace,
    stateDir: input.stateDir,
    inputDir: input.inputDir,
    caDir: input.caDir,
    marketplaceDir: input.marketplaceDir,
    ...(customWorkflows ? { workflowsDir: input.workflowsDir } : {}),
    appDir: input.appDir,
    specDir: input.specDir,
    openCodeBin: input.openCodeBin,
    cacheDir: input.cacheDir,
  });
  const args = [
    "run",
    "--rm",
    "--name",
    `${path.basename(path.dirname(input.workspace))}-mcp-prep`,
    "--network",
    "none",
    "--user",
    `${input.uid}:${input.gid}`,
    "--workdir",
    "/work/project",
    ...sandboxContainerFlags(),
    ...mounts,
    ...sandboxEnv(input.gatewayUrl, {
      workflowsDir: input.workflowsDir,
      timeoutMs: input.timeoutMs,
    }),
    input.image,
    "node",
    "/run-input/capture-mcp.mjs",
  ];
  try {
    execFileSync("docker", args, { stdio: ["ignore", "ignore", "pipe"], timeout: DOCKER_TIMEOUT_MS });
  } catch {
    return;
  }
  const shimDir = path.join(input.stateDir, "mcp-shims");
  fs.mkdirSync(shimDir, { recursive: true });
  let changed = false;
  for (const group of groups) {
    for (const [name, entry] of Object.entries(group)) {
      if (!entry || typeof entry !== "object" || (entry as { type?: unknown }).type !== "local") continue;
      const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const catalogFile = path.join(catalogDir, `${safe}.json`);
      if (!fs.existsSync(catalogFile)) continue;
      try {
        const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8")) as unknown;
        const shimFile = path.join(shimDir, `${safe}.mjs`);
        fs.writeFileSync(shimFile, mcpShimSource(catalog));
        group[name] = { ...(entry as Record<string, unknown>), command: ["node", `/state/mcp-shims/${safe}.mjs`] };
        changed = true;
      } catch {
        continue;
      }
    }
  }
  if (changed) fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
};

const modelPolicyOf = (scenario: SandboxScenario): SandboxModelReplyFunction => {
  if ("reply" in scenario.model && scenario.model.reply) return scenario.model.reply;
  if ("driver" in scenario.model && scenario.model.driver === "hello-world") {
    return helloWorldModel({
      ...(scenario.model.title ? { title: scenario.model.title } : {}),
      ...(scenario.model.branch ? { branch: scenario.model.branch } : {}),
    });
  }
  const replies = scenario.model.replies ?? [];
  return (request) => replies[request.index] ?? { content: "ok" };
};

const safeRelative = (file: string): string => {
  if (!file || path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) {
    throw new Error(`sandbox fixture path ${JSON.stringify(file)} must stay inside the workspace`);
  }
  return file;
};

const copyIfExists = (from: string, to: string): void => {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
};

const seedWorkspace = (workspace: string, fixture: SandboxFixture): void => {
  if (fixture.assetsFrom) {
    const source = path.resolve(fixture.assetsFrom);
    for (const relative of ["AGENTS.md", "opencode.json", ".opencode/agents", ".opencode/memory", ".agents/skills"]) {
      copyIfExists(path.join(source, relative), path.join(workspace, relative));
    }
  }
  for (const [relative, content] of Object.entries(fixture.files ?? {})) {
    const file = path.join(workspace, safeRelative(relative));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
};

const writeStubProvider = (workspace: string, gatewayUrl: string): void => {
  const file = path.join(workspace, "opencode.json");
  let config: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      config = {};
    }
  }
  const providers = config.provider && typeof config.provider === "object" && !Array.isArray(config.provider) ? (config.provider as Record<string, unknown>) : {};
  config.provider = {
    ...providers,
    stub: {
      npm: "@ai-sdk/openai-compatible",
      name: "Factory sandbox gateway",
      options: { baseURL: `${gatewayUrl}/model/v1`, apiKey: "sandbox-gateway-token" },
      models: { probe: { name: "probe" } },
    },
  };
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
};

const git = (args: string[], cwd: string): string => {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ...SANDBOX_GIT_ENV,
    },
  }).trim();
};

const initializeFixture = (workspace: string, fixture: SandboxFixture, gatewayUrl: string, reposDir: string): string => {
  const branch = fixture.branch ?? "main";
  git(["init", "-b", branch], workspace);
  git(["config", "user.name", SANDBOX_GIT_NAME], workspace);
  git(["config", "user.email", SANDBOX_GIT_EMAIL], workspace);
  git(["add", "-A"], workspace);
  git(["commit", "--allow-empty", "-m", fixture.commitMessage ?? "sandbox fixture"], workspace);
  const baseline = git(["rev-parse", "HEAD"], workspace);
  const bare = path.join(reposDir, "project.git");
  fs.mkdirSync(reposDir, { recursive: true });
  git(["clone", "--bare", workspace, bare], reposDir);
  git(["config", "http.receivepack", "true"], bare);
  git(["remote", "add", "origin", `${gatewayUrl}/git/project.git`], workspace);
  return baseline;
};

const writeFactoryConfig = (file: string, source: string): void => {
  const raw = parseYaml(fs.readFileSync(source, "utf8")) as Record<string, unknown>;
  delete raw.supervisor;
  fs.writeFileSync(file, stringifyYaml(raw));
};

const readSandboxResult = (resultFile: string): { ok?: boolean; error?: string; run?: Run; answersUsed?: Record<string, string> } => {
  if (!fs.existsSync(resultFile)) return {};
  try {
    return JSON.parse(fs.readFileSync(resultFile, "utf8")) as { ok?: boolean; error?: string; run?: Run; answersUsed?: Record<string, string> };
  } catch (error) {
    return { ok: false, error: `sandbox result is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
};

const evaluateFileCheck = (check: Extract<SandboxCheck, { kind: "file" }>, workspace: string): { ok: boolean; detail: string } => {
  const file = path.join(workspace, safeRelative(check.path));
  const exists = fs.existsSync(file) && fs.statSync(file).isFile();
  const wantExists = check.exists ?? (check.equals !== undefined || check.contains !== undefined || check.notContains !== undefined);
  if (exists !== wantExists) return { ok: false, detail: exists ? `file exists (${fs.statSync(file).size} bytes)` : "file is missing" };
  if (!exists) return { ok: true, detail: "file is missing" };
  const text = fs.readFileSync(file, "utf8");
  let ok = true;
  const detail = [`file exists (${fs.statSync(file).size} bytes)`];
  if (check.equals !== undefined) {
    const matches = text === check.equals;
    ok &&= matches;
    detail.push(matches ? ", exact content matches" : ", content differs");
  }
  if (check.contains !== undefined) {
    const matches = text.includes(check.contains);
    ok &&= matches;
    detail.push(matches ? `, contains ${JSON.stringify(check.contains)}` : `, missing ${JSON.stringify(check.contains)}`);
  }
  if (check.notContains !== undefined) {
    const matches = !text.includes(check.notContains);
    ok &&= matches;
    detail.push(matches ? ", forbidden text absent" : `, contains forbidden text ${JSON.stringify(check.notContains)}`);
  }
  return { ok, detail: detail.join("") };
};

const evaluateCheck = (check: SandboxCheck, workspace: string, gateway: SandboxGatewayResult): { ok: boolean; detail: string } => {
  if (check.kind === "file") return evaluateFileCheck(check, workspace);
  if (check.kind === "gitBranch") {
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], workspace);
    return { ok: branch === check.name, detail: `branch ${branch}` };
  }
  if (check.kind === "gitCommit") {
    const log = git(["log", "--format=%s"], workspace);
    const contains = check.messageContains;
    const ok = contains ? log.split(/\r?\n/).some((line) => line.includes(contains)) : log.length > 0;
    return { ok, detail: log.split(/\r?\n/)[0] ?? "" };
  }
  const found = gateway.pullRequests.find(
    (pullRequest) =>
      (check.titleContains === undefined || pullRequest.title.includes(check.titleContains)) &&
      (check.head === undefined || pullRequest.head === check.head) &&
      (check.base === undefined || pullRequest.base === check.base),
  );
  return { ok: found !== undefined, detail: found ? `PR #${found.number} ${found.title}` : `no matching PR among ${gateway.pullRequests.length}` };
};

const evaluateChecks = (scenario: SandboxScenario, workspace: string, gateway: SandboxGatewayResult): SandboxCheckResult[] => {
  const results: SandboxCheckResult[] = [];
  for (const check of scenario.checks ?? []) {
    try {
      results.push({ check, ...evaluateCheck(check, workspace, gateway) });
    } catch (error) {
      results.push({ check, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
};

const collectChanges = (workspace: string, baseline: string): { status: string[]; files: string[]; log: string[] } => {
  const status = git(["status", "--porcelain=v1"], workspace).split(/\r?\n/).filter(Boolean);
  const committed = git(["diff", "--name-only", baseline, "HEAD"], workspace).split(/\r?\n/).filter(Boolean);
  const untracked = status.map((line) => line.slice(3).trim()).filter(Boolean);
  const files = [...new Set([...committed, ...untracked])].sort();
  const log = git(["log", "--format=%h %s", "-5"], workspace).split(/\r?\n/).filter(Boolean);
  return { status, files, log };
};

const docker = (args: string[], logFile: string, timeoutMs: number): Promise<{ code: number | null; timedOut: boolean }> => {
  return new Promise((resolve, reject) => {
    const log = fs.openSync(logFile, "w");
    const child = spawn("docker", args, { stdio: ["ignore", "ignore", log] });
    let done = false;
    let timedOut = false;
    const finish = (code: number | null, error?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fs.closeSync(log);
      if (error) reject(error);
      else resolve({ code, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.once("error", (error) => finish(null, error));
    child.once("exit", (code) => finish(code));
  });
};

const createNetwork = (name: string): string => {
  execFileSync("docker", ["network", "create", "--internal", "--label", "factory.sandbox=true", name], { stdio: "ignore", timeout: DOCKER_TIMEOUT_MS });
  const ip = execFileSync("docker", ["network", "inspect", "--format", "{{(index .IPAM.Config 0).Gateway}}", name], { encoding: "utf8", timeout: DOCKER_TIMEOUT_MS }).trim();
  if (!ip) throw new Error(`docker network ${name} has no gateway address`);
  return ip;
};

const ignoreDockerFailure = (args: string[]): void => {
  try {
    execFileSync("docker", args, { stdio: "ignore", timeout: DOCKER_TIMEOUT_MS });
  } catch {
    return;
  }
};

const sandboxContainerFlags = (): string[] => [
  "--read-only",
  "--tmpfs",
  "/tmp:rw,nosuid,nodev,size=256m",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--pids-limit",
  "256",
  "--memory",
  "1g",
  "--cpus",
  "1",
];

const sandboxEnv = (gatewayUrl: string, options: { workflowsDir?: string; timeoutMs: number; repository?: string }): string[] => {
  const env: Record<string, string> = {
    PATH: "/run-input/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    SANDBOX_GATEWAY_URL: gatewayUrl,
    SANDBOX_REPOSITORY: options.repository ?? DEFAULT_REPOSITORY,
    GH_REPO: options.repository ?? DEFAULT_REPOSITORY,
    HOME: "/state/home",
    XDG_CONFIG_HOME: "/state/config",
    XDG_DATA_HOME: "/state/data",
    XDG_STATE_HOME: "/state/state",
    XDG_RUNTIME_DIR: "/state/runtime",
    XDG_CACHE_HOME: "/cache",
    TMPDIR: "/state/tmp",
    FACTORY_HOME_DIR: "/state/home",
    FACTORY_DATA_DIR: "/state/factory",
    FACTORY_MARKETPLACE_DIR: "/marketplace",
    FACTORY_WORKFLOWS_DIR: options.workflowsDir ? "/workflows" : "/marketplace/factory/workflows",
    FACTORY_CONFIG: "/run-input/factory.yaml",
    SANDBOX_SCENARIO_FILE: "/run-input/scenario.json",
    SANDBOX_RESULT_FILE: "/state/result.json",
    SANDBOX_FACTORY_DATA: "/state/factory",
    SANDBOX_WORKSPACE: "/work/project",
    SANDBOX_TIMEOUT_MS: String(options.timeoutMs),
    HTTP_PROXY: gatewayUrl,
    HTTPS_PROXY: gatewayUrl,
    ALL_PROXY: gatewayUrl,
    http_proxy: gatewayUrl,
    https_proxy: gatewayUrl,
    all_proxy: gatewayUrl,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    SSL_CERT_FILE: "/certs/ca.crt",
    CURL_CA_BUNDLE: "/certs/ca.crt",
    GIT_SSL_CAINFO: "/certs/ca.crt",
    NODE_EXTRA_CA_CERTS: "/certs/ca.crt",
    REQUESTS_CA_BUNDLE: "/certs/ca.crt",
    ...SANDBOX_GIT_ENV,
    GH_TOKEN: "sandbox-token",
    GH_HOST: "github.com",
    GH_CONFIG_DIR: "/state/home/gh",
    OPENCODE_DISABLE_FILEWATCHER: "true",
    OPENCODE_FILEWATCHER_DISABLE: "true",
  };
  return Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
};

interface SandboxMountInput {
  workspace: string;
  stateDir: string;
  inputDir: string;
  caDir: string;
  marketplaceDir: string;
  workflowsDir?: string;
  appDir: string;
  specDir: string;
  openCodeBin: string;
  cacheDir: string;
}

const sandboxMounts = (input: SandboxMountInput): string[] => {
  return [
    ["-v", `${input.workspace}:/work/project`],
    ["-v", `${input.stateDir}:/state`],
    ["-v", `${input.inputDir}:/run-input:ro`],
    ["-v", `${input.caDir}:/certs:ro`],
    ["-v", `${input.marketplaceDir}:/marketplace:ro`],
    ...(input.workflowsDir ? [["-v", `${input.workflowsDir}:/workflows:ro`]] : []),
    ...(path.resolve(input.marketplaceDir) !== "/marketplace" ? [["-v", `${input.marketplaceDir}:${path.resolve(input.marketplaceDir)}:ro`]] : []),
    ["-v", `${input.inputDir}/bin/gh:/usr/local/bin/gh:ro`],
    ["-v", `${input.appDir}:/factory/dist:ro`],
    ["-v", `${input.specDir}:/factory/spec:ro`],
    ["-v", `${input.openCodeBin}:/usr/local/bin/opencode:ro`],
    ["-v", `${input.cacheDir}:/cache/opencode:ro`],
  ].flat();
};

const sandboxDockerArgs = (input: {
  name: string;
  network: string;
  workspace: string;
  stateDir: string;
  inputDir: string;
  caDir: string;
  marketplaceDir: string;
  workflowsDir?: string;
  appDir: string;
  specDir: string;
  image: string;
  openCodeBin: string;
  cacheDir: string;
  gatewayUrl: string;
  repository?: string;
  uid: number;
  gid: number;
  timeoutMs: number;
}): string[] => {
  const mounts = sandboxMounts(input);
  return [
    "run",
    "--rm",
    "--name",
    input.name,
    "--network",
    input.network,
    "--user",
    `${input.uid}:${input.gid}`,
    "--workdir",
    "/work/project",
    ...sandboxContainerFlags(),
    ...mounts,
    ...sandboxEnv(input.gatewayUrl, { workflowsDir: input.workflowsDir, timeoutMs: input.timeoutMs, repository: input.repository }),
    input.image,
    "node",
    "/factory/dist/sandbox-entry.mjs",
  ];
};

export const runSandboxWorkflow = async (options: SandboxRunOptions): Promise<SandboxRunResult> => {
  const scenario = options.scenario;
  const runId = `sandbox-${crypto.randomBytes(4).toString("hex")}`;
  const startedAt = Date.now();
  const runDir = path.join(options.stateRoot, runId);
  const workspace = path.join(runDir, "workspace");
  const stateDir = path.join(runDir, "state");
  const inputDir = path.join(runDir, "input");
  const caDir = path.join(runDir, "ca");
  const gatewayState = path.join(runDir, "gateway");
  const gatewayCerts = path.join(runDir, "gateway-certs");
  const reposDir = path.join(gatewayState, "repos");
  const logFile = options.logFile ? path.resolve(options.logFile) : path.join(runDir, "container.log");
  const networkName = `factory-sandbox-${runId}`;
  const containerName = options.containerName ?? `factory-sandbox-${runId}`;
  const timeoutMs = options.timeoutMs ?? scenario.timeoutMs ?? 300_000;
  const workflows = path.resolve(options.workflowsDir ?? workflowsDir());
  const marketplace = path.resolve(options.marketplaceDir ?? path.join(FACTORY_DIR, ".."));
  const configSource = path.resolve(options.configFile ?? process.env.FACTORY_CONFIG ?? path.join(FACTORY_DIR, "config", "factory.yaml"));
  const binary = openCodeBinary();
  if (!binary.executable) throw new Error(`the OpenCode binary ${binary.path} is missing or not executable: set OPENCODE_BIN or install OpenCode.`);
  for (const dir of [
    workspace,
    stateDir,
    inputDir,
    caDir,
    gatewayState,
    reposDir,
    gatewayCerts,
    path.join(stateDir, "home"),
    path.join(stateDir, "tmp"),
    path.join(stateDir, "config"),
    path.join(stateDir, "data"),
    path.join(stateDir, "state"),
    path.join(stateDir, "runtime"),
    path.join(stateDir, "factory"),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  let gateway: RunningSandboxGateway | undefined;
  let networkCreated = false;
  let containerStarted = false;
  try {
    const image = ensureSandboxImage();
    const repository = scenario.gateway?.repository ?? DEFAULT_REPOSITORY;
    const gatewayIp = createNetwork(networkName);
    networkCreated = true;
    gateway = await startSandboxGateway({
      host: gatewayIp,
      port: 0,
      stateDir: gatewayState,
      certDir: gatewayCerts,
      reposDir,
      modelReply: modelPolicyOf(scenario),
      gitPush: scenario.gateway?.gitPush ?? "accept",
      pullRequest: scenario.gateway?.pullRequest ?? "accept",
    });
    fs.copyFileSync(gateway.certificateAuthority, path.join(caDir, "ca.crt"));

    seedWorkspace(workspace, scenario.fixture);
    if (options.stepId) {
      const audit = auditOpenCode({ projectDir: workspace, workflow: scenario.workflow, workflowsDir: workflows });
      applyStep(options.stepId, workspace, audit);
    }
    writeStubProvider(workspace, gateway.url);
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const gid = typeof process.getgid === "function" ? process.getgid() : 0;
    fs.mkdirSync(path.join(inputDir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(inputDir, "bin", "gh"), GH_SHIM, { mode: 0o755 });
    const customWorkflows = workflows !== path.resolve(marketplace, "factory", "workflows");
    prepareSandboxMcp({
      image,
      workspace,
      stateDir,
      inputDir,
      caDir,
      marketplaceDir: marketplace,
      ...(customWorkflows ? { workflowsDir: workflows } : {}),
      appDir: path.join(FACTORY_DIR, "dist"),
      specDir: path.join(FACTORY_DIR, "spec"),
      openCodeBin: binary.path,
      cacheDir: path.join(os.homedir(), ".cache", "opencode"),
      gatewayUrl: gateway.url,
      uid,
      gid,
      timeoutMs,
    });
    const baseline = initializeFixture(workspace, scenario.fixture, gateway.url, reposDir);
    writeFactoryConfig(path.join(inputDir, "factory.yaml"), configSource);
    fs.writeFileSync(
      path.join(inputDir, "scenario.json"),
      `${JSON.stringify({ workflow: scenario.workflow, goal: scenario.goal, input: scenario.input, answers: scenario.answers, timeoutMs }, null, 2)}\n`,
    );
    const args = sandboxDockerArgs({
      name: containerName,
      network: networkName,
      workspace,
      stateDir,
      inputDir,
      caDir,
      marketplaceDir: marketplace,
      ...(customWorkflows ? { workflowsDir: workflows } : {}),
      appDir: path.join(FACTORY_DIR, "dist"),
      specDir: path.join(FACTORY_DIR, "spec"),
      image,
      openCodeBin: binary.path,
      cacheDir: path.join(os.homedir(), ".cache", "opencode"),
      gatewayUrl: gateway.url,
      repository,
      uid,
      gid,
      timeoutMs,
    });
    containerStarted = true;
    const runResult = await docker(args, logFile, timeoutMs + 30_000);
    if (runResult.timedOut) {
      ignoreDockerFailure(["rm", "-f", containerName]);
    }
    await gateway.close();
    const gatewayResult = gateway.result();
    const entry = readSandboxResult(path.join(stateDir, "result.json"));
    const checks = evaluateChecks(scenario, workspace, gatewayResult);
    const changes = collectChanges(workspace, baseline);
    const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
    const error = runResult.timedOut
      ? `sandbox workflow timed out after ${timeoutMs} ms`
      : (entry.error ?? (runResult.code === 0 ? undefined : `sandbox container exited ${runResult.code ?? "killed"}`));
    const ok = !error && entry.ok === true;
    const passed = ok && checks.every((check) => check.ok);
    const output: SandboxRunResult = {
      runId,
      scenarioId: scenario.id ?? scenario.workflow,
      workflow: scenario.workflow,
      stepId: options.stepId ?? null,
      ok,
      ...(error ? { error } : {}),
      ...(entry.run?.status ? { workflowStatus: entry.run.status } : {}),
      ...(entry.answersUsed ? { answersUsed: entry.answersUsed } : {}),
      ...(entry.run ? { run: entry.run } : {}),
      gateway: gatewayResult,
      modelRequests: gatewayResult.records.filter((record) => record.kind === "model"),
      checks,
      passed,
      changes,
      containerExitCode: runResult.code,
      durationMs: Date.now() - startedAt,
      logTail: logText.slice(-4000),
      workspaceDir: workspace,
    };
    return output;
  } finally {
    if (gateway) {
      await gateway.close().catch(() => undefined);
    }
    if (containerStarted) ignoreDockerFailure(["rm", "-f", containerName]);
    if (networkCreated) ignoreDockerFailure(["network", "rm", networkName]);
    if (!options.keepWorkspace) {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }
};
