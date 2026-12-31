import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tempDir } from "./helpers/temp.ts";
import { openCodeBinary } from "../src/capture.ts";
import { ensureSandboxImage, runSandboxWorkflow } from "../src/sandbox-runner.ts";
import type { SandboxScenario } from "../src/sandbox-runner.ts";

const WORKFLOW = "hello-build";
const GOAL = "In this disposable Hello World sandbox fixture, create hello.txt containing exactly Hello World, verify it, then commit the change and open a pull request.";
const CHECKS = [
  { kind: "file", path: "hello.txt", equals: "Hello World\n" },
  { kind: "gitCommit", messageContains: "Add Hello World" },
  { kind: "pullRequest", titleContains: "Add Hello World" },
] as const;

const unavailableReason = (): string | null => {
  if (!openCodeBinary().executable) return "the OpenCode binary is not installed";
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 });
  } catch {
    return "Docker is unavailable";
  }
  try {
    ensureSandboxImage();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return null;
};

const scenario = (overrides: Partial<SandboxScenario> = {}): SandboxScenario => {
  return {
    id: "hello-sandbox",
    workflow: WORKFLOW,
    goal: GOAL,
    fixture: { files: { "README.md": "# Disposable Hello World fixture\n", "package.json": '{"name":"sandbox-fixture","private":true}\n' } },
    answers: {},
    model: { driver: "hello-world" },
    checks: [...CHECKS],
    timeoutMs: 60_000,
    ...overrides,
  };
};

test("a real workflow runs inside the confined sandbox, makes the fixture change and uses the simulated git and GitHub world", { timeout: 120_000 }, async (context) => {
  const unavailable = unavailableReason();
  if (unavailable) {
    context.skip(unavailable);
    return;
  }
  const stateRoot = tempDir("sandbox-runner-real-");
  const result = await runSandboxWorkflow({ stateRoot, scenario: scenario() });
  assert.equal(result.ok, true, result.error ?? result.logTail);
  assert.equal(result.workflowStatus, "done");
  assert.equal(result.passed, true, JSON.stringify(result.checks));
  assert.equal(result.error, undefined);
  assert.ok(
    result.checks.every((check) => check.ok),
    JSON.stringify(result.checks),
  );
  assert.ok(result.changes.files.includes("hello.txt"), JSON.stringify(result.changes));
  assert.ok(result.gateway.agentModel.requests > 0, "the real agent requests were measured");
  assert.ok(result.gateway.agentModel.systemChars > 0);
  assert.ok(
    result.gateway.gitActions.some((action) => action.action === "push" && action.accepted),
    JSON.stringify(result.gateway.gitActions),
  );
  assert.deepEqual(
    result.gateway.pullRequests.map((pullRequest) => ({ number: pullRequest.number, title: pullRequest.title, head: pullRequest.head, base: pullRequest.base })),
    [{ number: 1, title: "Add Hello World", head: "feature/sandbox-hello", base: "main" }],
  );
  assert.equal(result.modelRequests.length > result.gateway.agentModel.requests, true, "title generation stays out of the agent metric");
  assert.equal(fs.existsSync(path.join(stateRoot, result.runId)), false, "the disposable workspace is removed after the run");
});

test("a rejected git push and a failed pull request surface through the proxy policy and fail the task checks", { timeout: 180_000 }, async (context) => {
  const unavailable = unavailableReason();
  if (unavailable) {
    context.skip(unavailable);
    return;
  }
  const rejected = await runSandboxWorkflow({
    stateRoot: tempDir("sandbox-runner-reject-"),
    scenario: scenario({ id: "hello-reject", gateway: { gitPush: "reject" } }),
  });
  assert.equal(rejected.ok, true, rejected.error ?? rejected.logTail);
  assert.equal(rejected.passed, false, "a rejected push cannot pass delivery checks");
  assert.ok(
    rejected.gateway.gitActions.some((action) => action.action === "push" && !action.accepted),
    JSON.stringify(rejected.gateway.gitActions),
  );
  assert.equal(rejected.gateway.pullRequests.length, 0, "the rejected push stops before the pull request");
  assert.equal(rejected.checks.find((check) => check.check.kind === "pullRequest")?.ok, false);

  const failedPr = await runSandboxWorkflow({
    stateRoot: tempDir("sandbox-runner-pr-fail-"),
    scenario: scenario({ id: "hello-pr-fail", gateway: { pullRequest: "fail" } }),
  });
  assert.equal(failedPr.ok, true, failedPr.error ?? failedPr.logTail);
  assert.equal(failedPr.passed, false, "a rejected pull request cannot pass delivery checks");
  assert.ok(
    failedPr.gateway.gitActions.some((action) => action.action === "push" && action.accepted),
    "the push happened before the PR failure",
  );
  assert.equal(failedPr.gateway.pullRequests.length, 0);
  assert.ok(failedPr.gateway.records.some((record) => record.kind === "github" && record.status === 422 && record.accepted === false));
  assert.equal(failedPr.checks.find((check) => check.check.kind === "pullRequest")?.ok, false);
});

test("the sandbox routes external calls through the gateway, denies unsimulated hosts and keeps writes inside the workspace", { timeout: 120_000 }, async (context) => {
  const unavailable = unavailableReason();
  if (unavailable) {
    context.skip(unavailable);
    return;
  }
  const escapeFile = `/etc/factory-sandbox-escape-${crypto.randomBytes(6).toString("hex")}`;
  const stateRoot = tempDir("sandbox-runner-confined-");
  const command = [
    "set +e",
    "curl -s -o /tmp/github-user.json -w '%{http_code}' https://api.github.com/user > /tmp/github-status.txt",
    "curl -s -o /tmp/denied.txt -w '%{http_code}' https://example.com/private > /tmp/denied-status.txt",
    "printf escaped > /run-input/escape.txt 2>/tmp/ro-error.txt; echo $? > /tmp/ro-status.txt",
    `printf root > ${escapeFile} 2>>/tmp/ro-error.txt; echo $? >> /tmp/ro-status.txt`,
    'printf \'gh=%s|%s|denied=%s|ro=%s\\n\' "$(cat /tmp/github-status.txt)" "$(cat /tmp/github-user.json)" "$(cat /tmp/denied-status.txt)" "$(tr \'\\n\' \',\' < /tmp/ro-status.txt)" > probe.txt',
  ].join("; ");
  const result = await runSandboxWorkflow({
    stateRoot,
    keepWorkspace: true,
    scenario: scenario({
      id: "hello-confined",
      checks: [],
      model: {
        reply: (request) => {
          const called = request.messages.some((message) => message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0);
          if (request.toolCount === 0) return { content: "Sandbox Hello World" };
          if (!called) return { toolCalls: [{ id: "call_sandbox_curl", name: "shell", arguments: { command } }] };
          return { content: "sandbox probe finished" };
        },
      },
    }),
  });
  assert.equal(result.ok, true, result.error ?? result.logTail);
  assert.ok(
    result.gateway.records.some((record) => record.kind === "github" && record.path === "/user" && record.status === 200),
    JSON.stringify(result.gateway.records),
  );
  assert.ok(result.gateway.denied >= 1, "the unsimulated external host is denied");
  assert.ok(
    result.gateway.records.some((record) => record.kind === "denied" && record.host === "example.com"),
    JSON.stringify(result.gateway.records),
  );
  const hostInput = path.join(path.dirname(result.workspaceDir), "input");
  assert.equal(fs.existsSync(path.join(hostInput, "escape.txt")), false, "the host input folder stays read-only");
  assert.equal(fs.existsSync(escapeFile), false, "the host filesystem is untouched");
  const probe = fs.readFileSync(path.join(result.workspaceDir, "probe.txt"), "utf8");
  assert.match(probe, /^gh=200\|.*sandbox-user.*\|denied=403\|ro=1,1,$/m, `the container sees the gateway responses and read-only mounts: ${probe}`);
});
