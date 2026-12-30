import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { tempDir } from "./helpers/temp.ts";

const MARKETPLACE = path.resolve(import.meta.dirname, "../..");
const WORKFLOWS = path.join(import.meta.dirname, "..", "workflows");
const WORKFLOW = "olko-review";
const MEMORY_PLUGIN = "opencode-agent-memory@0.3.1";
const OPENCODE_ARGS = (agent: string): string[] => ["run", "--standalone", "--agent", agent, "--model", "stub/probe", "ping"];

interface CaptureModule {
  mirrorInputs: (projectDir: string) => string[];
}

interface AuditBlock {
  id: string;
  layer: "project-rules" | "skill-catalogue" | "agent-prompt" | "memory";
  agents: string[];
  chars: number;
}

interface Audit {
  blocks: AuditBlock[];
}

interface AuditModule {
  auditOpenCode: (input: { projectDir: string; workflow: string; workflowsDir: string }) => Audit;
}

interface WorkflowSpec {
  nodes: { kind?: string; agent?: string; agents?: { agent?: string }[] }[];
}

interface WorkflowModule {
  expandWorkflowDir: (dir: string) => Map<string, WorkflowSpec>;
}

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  body: string;
}

interface ChatRequest {
  messages?: { role?: string; content?: unknown }[];
  tools?: unknown[];
}

const loadCapture = async (): Promise<CaptureModule> => {
  const loaded = (await import("../src/capture.ts")) as CaptureModule;
  assert.equal(typeof loaded.mirrorInputs, "function", "capture.ts exports mirrorInputs");
  return loaded;
};

const loadAudit = async (): Promise<AuditModule> => {
  const loaded = (await import("../src/opencode-audit.ts")) as unknown as AuditModule;
  assert.equal(typeof loaded.auditOpenCode, "function", "opencode-audit.ts exports auditOpenCode");
  return loaded;
};

/** The first statically configured agent of the workflow, exactly as the audit and the analysis runner resolve it. */
const firstStaticAgent = async (): Promise<string> => {
  const { expandWorkflowDir } = (await import("../src/workflow-yaml.ts")) as WorkflowModule;
  const spec = expandWorkflowDir(WORKFLOWS).get(WORKFLOW);
  assert.ok(spec, `workflow ${WORKFLOW} exists in ${WORKFLOWS}`);
  for (const node of spec.nodes) {
    if (node.kind !== "llm") continue;
    if (typeof node.agent === "string") return node.agent;
    const named = node.agents?.find((entry) => typeof entry.agent === "string")?.agent;
    if (typeof named === "string") return named;
  }
  assert.fail(`workflow ${WORKFLOW} configures no static agent`);
};

const executable = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The installed OpenCode the project runs, resolved from OPENCODE_BIN, PATH and the documented install folder. */
const openCodeBinary = (): string | undefined => {
  const configured = process.env.OPENCODE_BIN;
  if (configured && executable(configured)) return configured;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "opencode");
    if (executable(candidate)) return candidate;
  }
  const installed = path.join(os.homedir(), ".opencode", "bin", "opencode");
  return executable(installed) ? installed : undefined;
};

const memoryPluginCached = (): boolean => fs.existsSync(path.join(os.homedir(), ".cache", "opencode", "npm", MEMORY_PLUGIN));

const frontmatterEnd = (text: string): number => {
  const normalised = text.replace(/\r\n/g, "\n");
  const match = normalised.match(/^---\n[\s\S]*?\n---\n/);
  return match ? match[0].length : 0;
};

const bodyLines = (text: string): string[] => {
  const body = text.replace(/\r\n/g, "\n").slice(frontmatterEnd(text));
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length >= 25);
};

/** Up to `limit` body lines spread over the whole body, so a truncated prompt still fails. */
const sampleLines = (lines: string[], limit: number): string[] => {
  if (lines.length <= limit) return lines;
  const step = Math.ceil(lines.length / limit);
  return lines.filter((_, index) => index % step === 0).slice(0, limit);
};

const relativeInputs = (source: string): string => path.relative(MARKETPLACE, path.resolve(MARKETPLACE, source));

const systemText = (request: ChatRequest): string => {
  const system = request.messages?.find((message) => message.role === "system")?.content;
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system.map((part) => (typeof part === "string" ? part : String((part as { text?: unknown }).text ?? ""))).join("\n");
  }
  return "";
};

const startStub = async (): Promise<{ port: number; requests: RecordedRequest[]; close: () => Promise<void> }> => {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ method: request.method, url: request.url, body: Buffer.concat(chunks).toString("utf8") });
      if (request.method === "GET" && request.url?.includes("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: "probe", object: "model", created: 0, owned_by: "stub" }] }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      const chunk = (delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): string =>
        `data: ${JSON.stringify({
          id: "chatcmpl-capture-stub",
          object: "chat.completion.chunk",
          created: 1,
          model: "probe",
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(usage ? { usage } : {}),
        })}\n\n`;
      response.write(chunk({ role: "assistant", content: "" }, null));
      response.write(chunk({ content: "pong" }, null));
      response.write(chunk({}, "stop", { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }));
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const runOpenCode = async (binary: string, projectDir: string, stateDir: string, agent: string): Promise<{ code: number | null; stderr: string }> => {
  const cache = path.join(stateDir, "cache");
  fs.mkdirSync(cache, { recursive: true });
  fs.symlinkSync(path.join(os.homedir(), ".cache", "opencode"), path.join(cache, "opencode"), "dir");
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || name.startsWith("OPENCODE")) continue;
    env[name] = value;
  }
  Object.assign(env, {
    PWD: projectDir,
    HOME: stateDir,
    XDG_CONFIG_HOME: path.join(stateDir, "config"),
    XDG_DATA_HOME: path.join(stateDir, "data"),
    XDG_STATE_HOME: path.join(stateDir, "state"),
    XDG_RUNTIME_DIR: path.join(stateDir, "runtime"),
    XDG_CACHE_HOME: cache,
    OPENCODE_DISABLE_FILEWATCHER: "true",
    OPENCODE_FILEWATCHER_DISABLE: "true",
  });
  const child = spawn(binary, OPENCODE_ARGS(agent), { cwd: projectDir, env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stdout?.resume();
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  const timer = setTimeout(() => child.kill("SIGKILL"), 240_000);
  const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
  clearTimeout(timer);
  return { code, stderr };
};

test("captures the request OpenCode really sends and finds every measured block in it", { timeout: 300_000 }, async (t) => {
  const binary = openCodeBinary();
  if (!binary) {
    t.skip("the installed opencode CLI is absent: set OPENCODE_BIN or install ~/.opencode/bin/opencode");
    return;
  }
  for (const required of [".opencode/agents", ".agents/skills", "AGENTS.md", "opencode.json"]) {
    if (!fs.existsSync(path.join(MARKETPLACE, required))) {
      t.skip(`the gitignored mirror source ${required} is not installed in ${MARKETPLACE}`);
      return;
    }
  }
  if (!memoryPluginCached()) {
    t.skip(`the opencode package cache has no ${MEMORY_PLUGIN}, so the mirrored memory plugin cannot load offline`);
    return;
  }

  const capture = await loadCapture();
  const { auditOpenCode } = await loadAudit();
  const agent = await firstStaticAgent();

  const projectDir = tempDir("opencode-capture-project-");
  for (const source of capture.mirrorInputs(MARKETPLACE)) {
    const target = path.join(projectDir, relativeInputs(source));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.resolve(MARKETPLACE, source), target, { recursive: true });
  }
  fs.mkdirSync(path.join(projectDir, ".git"), { recursive: true });
  assert.ok(fs.existsSync(path.join(projectDir, ".opencode", "agents", `${agent}.md`)), `the mirror holds the workflow agent ${agent}`);

  const stub = await startStub();
  const stateDir = tempDir("opencode-capture-state-");
  try {
    const configFile = path.join(projectDir, "opencode.json");
    const config = JSON.parse(fs.readFileSync(configFile, "utf8")) as Record<string, unknown>;
    config.provider = {
      stub: {
        npm: "@ai-sdk/openai-compatible",
        name: "Capture stub",
        options: { baseURL: `http://127.0.0.1:${stub.port}/v1`, apiKey: "capture-stub" },
        models: { probe: { name: "probe" } },
      },
    };
    config.plugins = [MEMORY_PLUGIN];
    delete config.plugin;
    fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);

    const run = await runOpenCode(binary, projectDir, stateDir, agent);
    assert.equal(run.code, 0, `opencode run exited ${run.code}: ${run.stderr.slice(-1500)}`);

    const measured = stub.requests
      .map((record) => {
        try {
          return { record, parsed: JSON.parse(record.body) as ChatRequest };
        } catch {
          return { record, parsed: {} as ChatRequest };
        }
      })
      .filter(({ parsed }) => Array.isArray(parsed.tools) && parsed.tools.length > 0);
    assert.equal(measured.length, 1, `the stub captured one tool-using completion request, not ${measured.length}`);
    const system = systemText(measured[0]!.parsed);
    const systemChars = system.length;
    assert.ok(systemChars > 0, "the captured system message is not empty");

    const audit = auditOpenCode({ projectDir, workflow: WORKFLOW, workflowsDir: WORKFLOWS });
    const agentFile = path.join(projectDir, ".opencode", "agents", `${agent}.md`);
    const agentSample = sampleLines(bodyLines(fs.readFileSync(agentFile, "utf8")), 20);
    assert.ok(agentSample.length > 0, `the installed agent ${agent} has a measurable body`);
    for (const line of agentSample) {
      assert.ok(system.includes(line), `the system message carries the body line of ${agent}: ${line}`);
    }

    const rulesSample = sampleLines(bodyLines(fs.readFileSync(path.join(projectDir, "AGENTS.md"), "utf8")), 10);
    for (const line of rulesSample) {
      assert.ok(system.includes(line), `the system message carries the project rule: ${line}`);
    }

    const catalogue = audit.blocks.filter((block) => block.layer === "skill-catalogue" && block.agents.includes(agent));
    assert.ok(catalogue.length > 0, `the audit attributes at least one catalogued skill to ${agent}`);
    for (const block of catalogue) {
      const name = block.id.replace(/^skill:/, "");
      assert.ok(system.includes(name), `the system message names the catalogued skill ${name} the audit counted`);
    }

    const memoryFiles = fs
      .readdirSync(path.join(projectDir, ".opencode", "memory"))
      .filter((name) => name.endsWith(".md"))
      .sort();
    assert.ok(memoryFiles.length > 0, "the mirror holds at least one memory block");
    let prefixed = 0;
    for (const name of memoryFiles) {
      const lines = bodyLines(fs.readFileSync(path.join(projectDir, ".opencode", "memory", name), "utf8"));
      for (const line of lines) {
        assert.ok(system.includes(line), `the system message carries the body line of memory block ${name}: ${line}`);
        if (system.includes(`→ ${line}`)) prefixed += 1;
      }
    }
    assert.ok(prefixed > 0, "the memory plugin rendered the block bodies with its line-number prefixes");

    const unreached = fs
      .readdirSync(path.join(projectDir, ".opencode", "agents"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => path.basename(name, ".md"))
      .filter((name) => name !== agent && !memoryFiles.includes(`${name}.md`))
      .sort()[0];
    assert.ok(unreached, "the mirror holds an agent no workflow step reaches");
    assert.equal(system.includes(unreached), false, `the system message does not name the unreached agent ${unreached}`);
    const unreachedMatches = sampleLines(bodyLines(fs.readFileSync(path.join(projectDir, ".opencode", "agents", `${unreached}.md`), "utf8")), 20).filter((line) =>
      system.includes(line),
    );
    assert.ok(unreachedMatches.length <= 1, `at most one sampled body line of ${unreached} matches by coincidence, not ${unreachedMatches.length}`);

    const measuredChars = audit.blocks
      .filter((block) => block.layer !== "memory")
      .filter((block) => block.agents.length === 0 || block.agents.includes(agent))
      .reduce((sum, block) => sum + block.chars, 0);
    assert.ok(measuredChars > 0, `the audit attributes blocks to ${agent}`);
    assert.ok(systemChars >= measuredChars, `the captured system message holds at least the ${measuredChars} chars the audit attributes`);
    assert.ok(systemChars <= measuredChars * 5, `the captured system message stays within five times the ${measuredChars} audited chars, not ${systemChars}`);
  } finally {
    await stub.close();
  }
});
