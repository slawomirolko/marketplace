import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import http from "node:http";
import { tempDir } from "./helpers/temp.ts";
import { startSandboxGateway } from "../src/sandbox-gateway.ts";

const TEST_HOST = "127.0.0.1";
const MODEL_CHAT_PATH = "/model/v1/chat/completions";
const HELLO_WORLD_CONTENT = "Hello World\n";
const GIT_USER_NAME = "Test User";
const GIT_USER_EMAIL = "test@example.invalid";

function gitAsync(args: string[], cwd: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", (error) => resolve({ code: -1, stderr: String(error) }));
    child.once("exit", (code) => resolve({ code, stderr }));
  });
}

function httpRequestThroughGateway(port: number, targetUrl: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: TEST_HOST, port, path: targetUrl, method: "GET", headers: { host: "example.com" } }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

function makeBareRepo(reposDir: string): string {
  const source = tempDir("sandbox-git-source-");
  const repo = path.join(reposDir, "project.git");
  fs.mkdirSync(reposDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: source, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", GIT_USER_NAME], { cwd: source, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", GIT_USER_EMAIL], { cwd: source, stdio: "ignore" });
  fs.writeFileSync(path.join(source, "README.md"), "# fixture\n");
  execFileSync("git", ["add", "-A"], { cwd: source, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: source, stdio: "ignore" });
  execFileSync("git", ["clone", "--bare", source, repo], { cwd: reposDir, stdio: "ignore" });
  execFileSync("git", ["config", "http.receivepack", "true"], { cwd: repo, stdio: "ignore" });
  return repo;
}

test("the gateway captures model requests, returns scripted text and tool calls, and records metrics", async () => {
  const root = tempDir("sandbox-gateway-model-");
  const gateway = await startSandboxGateway({
    host: TEST_HOST,
    port: 0,
    stateDir: path.join(root, "gateway"),
    certDir: path.join(root, "certs"),
    reposDir: path.join(root, "repos"),
    modelReplies: [
      { content: "hello from the gateway", usage: { promptTokens: 12, completionTokens: 5, totalTokens: 17 } },
      { toolCalls: [{ name: "write", arguments: { filePath: "hello.txt", content: HELLO_WORLD_CONTENT } }] },
    ],
  });
  try {
    const response = await fetch(`${gateway.url}${MODEL_CHAT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "stub/probe",
        stream: true,
        messages: [
          { role: "system", content: "system prompt" },
          { role: "user", content: "write hello" },
        ],
        tools: [{ type: "function", function: { name: "write" } }],
      }),
    });
    assert.equal(response.status, 200);
    const streamed = await response.text();
    assert.match(streamed, /hello from the gateway/);
    assert.match(streamed, /"prompt_tokens":12/);

    const toolResponse = await fetch(`${gateway.url}${MODEL_CHAT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "stub/probe",
        stream: false,
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "use a tool" },
        ],
      }),
    });
    assert.equal(toolResponse.status, 200);
    const toolBody = (await toolResponse.json()) as { choices: { message: { tool_calls: { function: { name: string; arguments: string } }[] } }[] };
    assert.equal(toolBody.choices[0]?.message.tool_calls[0]?.function.name, "write");
    assert.match(toolBody.choices[0]?.message.tool_calls[0]?.function.arguments ?? "", /Hello World/);

    const result = gateway.result();
    assert.equal(result.model.requests, 2);
    assert.equal(result.model.systemChars, 16);
    assert.equal(result.model.toolCount, 1);
    assert.ok(result.model.requestBytes > 0);
    assert.equal(result.records.filter((record) => record.kind === "model").length, 2);
  } finally {
    await gateway.close();
  }
});

test("the gateway rejects invalid JSON model requests", async () => {
  const root = tempDir("sandbox-gateway-invalid-json-");
  const gateway = await startSandboxGateway({
    host: TEST_HOST,
    port: 0,
    stateDir: path.join(root, "gateway"),
    certDir: path.join(root, "certs"),
    reposDir: path.join(root, "repos"),
    modelReplies: [],
  });
  try {
    const response = await fetch(`${gateway.url}${MODEL_CHAT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /invalid JSON/);
  } finally {
    await gateway.close();
  }
});

test("the gateway serves git smart HTTP, records pushes and can reject them", async () => {
  const root = tempDir("sandbox-gateway-git-");
  const reposDir = path.join(root, "repos");
  makeBareRepo(reposDir);
  const gateway = await startSandboxGateway({
    host: TEST_HOST,
    port: 0,
    stateDir: path.join(root, "gateway"),
    certDir: path.join(root, "certs"),
    reposDir,
    modelReplies: [],
  });
  try {
    const work = tempDir("sandbox-gateway-git-work-");
    assert.equal((await gitAsync(["clone", `${gateway.url}/git/project.git`, work], path.dirname(work))).code, 0);
    const checkout = work;
    fs.writeFileSync(path.join(checkout, "hello.txt"), HELLO_WORLD_CONTENT);
    assert.equal((await gitAsync(["config", "user.name", GIT_USER_NAME], checkout)).code, 0);
    assert.equal((await gitAsync(["config", "user.email", GIT_USER_EMAIL], checkout)).code, 0);
    assert.equal((await gitAsync(["add", "-A"], checkout)).code, 0);
    assert.equal((await gitAsync(["commit", "-m", "add hello"], checkout)).code, 0);
    assert.equal((await gitAsync(["push", "origin", "main"], checkout)).code, 0);
    const result = gateway.result();
    assert.ok(result.gitActions.some((action) => action.action === "fetch"));
    assert.ok(result.gitActions.some((action) => action.action === "push" && action.accepted));
  } finally {
    await gateway.close();
  }
  const rejectRoot = tempDir("sandbox-gateway-reject-");
  const rejectRepos = path.join(rejectRoot, "repos");
  makeBareRepo(rejectRepos);
  const rejecting = await startSandboxGateway({
    host: TEST_HOST,
    port: 0,
    stateDir: path.join(rejectRoot, "gateway"),
    certDir: path.join(rejectRoot, "certs"),
    reposDir: rejectRepos,
    modelReplies: [],
    gitPush: "reject",
  });
  try {
    const work = tempDir("sandbox-gateway-reject-work-");
    assert.equal((await gitAsync(["clone", `${rejecting.url}/git/project.git`, work], path.dirname(work))).code, 0);
    const checkout = work;
    fs.writeFileSync(path.join(checkout, "hello.txt"), HELLO_WORLD_CONTENT);
    assert.equal((await gitAsync(["config", "user.name", GIT_USER_NAME], checkout)).code, 0);
    assert.equal((await gitAsync(["config", "user.email", GIT_USER_EMAIL], checkout)).code, 0);
    assert.equal((await gitAsync(["add", "-A"], checkout)).code, 0);
    assert.equal((await gitAsync(["commit", "-m", "add hello"], checkout)).code, 0);
    assert.notEqual((await gitAsync(["push", "origin", "main"], checkout)).code, 0);
    const result = rejecting.result();
    assert.ok(result.gitActions.some((action) => action.action === "push" && !action.accepted));
  } finally {
    await rejecting.close();
  }
});

test("the gateway simulates GitHub pull requests, accepts or rejects them", async () => {
  for (const policy of ["accept", "fail"] as const) {
    const root = tempDir(`sandbox-gateway-github-${policy}-`);
    const gateway = await startSandboxGateway({
      host: TEST_HOST,
      port: 0,
      stateDir: path.join(root, "gateway"),
      certDir: path.join(root, "certs"),
      reposDir: path.join(root, "repos"),
      modelReplies: [],
      pullRequest: policy,
    });
    try {
      const response = await fetch(`${gateway.url}/github/repos/sandbox/project/pulls`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Add hello", head: "feature/hello", base: "main" }),
      });
      assert.equal(response.status, policy === "accept" ? 201 : 422);
      const body = (await response.json()) as { number?: number; message?: string };
      if (policy === "accept") {
        assert.equal(body.number, 1);
        assert.equal(gateway.result().pullRequests[0]?.title, "Add hello");
      } else {
        assert.match(body.message ?? "", /rejected/);
        assert.equal(gateway.result().pullRequests.length, 0);
      }
    } finally {
      await gateway.close();
    }
  }
});

test("the gateway denies unsimulated external hosts and records the attempt", async () => {
  const root = tempDir("sandbox-gateway-denied-");
  const gateway = await startSandboxGateway({
    host: TEST_HOST,
    port: 0,
    stateDir: path.join(root, "gateway"),
    certDir: path.join(root, "certs"),
    reposDir: path.join(root, "repos"),
    modelReplies: [],
  });
  try {
    const response = await httpRequestThroughGateway(gateway.port, "http://example.com/private");
    assert.equal(response.status, 403);
    assert.equal(gateway.result().denied, 1);
    assert.match(gateway.result().records[0]?.detail ?? "", /not simulated|does not allow/);
  } finally {
    await gateway.close();
  }
});
