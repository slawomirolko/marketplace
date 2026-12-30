import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { helloWorldModel } from "../src/sandbox-model.ts";
import type { SandboxModelReply, SandboxModelRequest } from "../src/sandbox-gateway.ts";

const MODEL_CHAT_PATH = "/model/v1/chat/completions";
const HELLO_WORLD_CONTENT = "Hello World\n";

function request(overrides: Partial<SandboxModelRequest> = {}): SandboxModelRequest {
  return {
    index: 0,
    path: MODEL_CHAT_PATH,
    model: "stub/probe",
    stream: true,
    requestBytes: 100,
    systemChars: 10,
    toolCount: 1,
    tools: [{ name: "read" }],
    messages: [
      { role: "system", content: "You answer workflow prompts." },
      { role: "user", content: 'End with one ```json block: {"ok": <true|false>, "blocked": <true|false>, "summary": "<summary>", "severity": "<high|medium|low>"}' },
    ],
    body: {},
    ...overrides,
  };
}

const jsonOf = (reply: SandboxModelReply): Record<string, unknown> => {
  const match = /```json\n([\s\S]*?)\n```/.exec(reply.content ?? "");
  assert.ok(match, `the reply carries a JSON block: ${reply.content}`);
  return JSON.parse(match[1] ?? "{}") as Record<string, unknown>;
};

test("the hello-world driver answers JSON placeholders as a successful workflow step", () => {
  const model = helloWorldModel();
  const reply = model(request());
  const data = jsonOf(reply);
  assert.equal(data.ok, true, "true/false placeholders default to the happy-path value");
  assert.equal(data.blocked, false, "blocked placeholders default to false");
  assert.equal(data.severity, "high", "an enum placeholder picks its first value");
  assert.equal(data.summary, "Sandbox fixture step completed.");
});

test("the hello-world driver routes line templates from the prompt", () => {
  const model = helloWorldModel();
  const review = model(
    request({
      messages: [
        { role: "system", content: "Route the review." },
        {
          role: "user",
          content: "Input: the plan file plans/features/hello-world/plan.md. The route is PLAN.\nEnd with one line: `<REVIEW|LOCAL|PLAN|FEEDBACK> | <reason>`",
        },
      ],
    }),
  );
  assert.match(review.content ?? "", /PLAN \| sandbox/);
  const local = model(
    request({
      messages: [
        { role: "system", content: "Route the review." },
        {
          role: "user",
          content: "Input: a caller's local diff against main. The route is LOCAL: nothing is posted.\nEnd with one line: `<REVIEW|LOCAL|PLAN|FEEDBACK> | <reason>`",
        },
      ],
    }),
  );
  assert.match(local.content ?? "", /LOCAL \| sandbox/);
});

test("the hello-world driver performs a real plan write and a delivery commit and pull request", () => {
  const model = helloWorldModel({ file: "hello.txt", content: HELLO_WORLD_CONTENT, branch: "feature/sandbox-hello", planPath: "plans/features/hello-world/plan.md" });
  const plan = model(
    request({
      tools: [{ name: "read" }, { name: "shell" }],
      messages: [
        {
          role: "user",
          content:
            'Step 5, write the plan under plans/features/hello-world/plan.md. End with one ```json block: {"planFile": "<plan path>", "slug": "<slug>", "criteria": "<criteria>", "summary": "<summary>"}',
        },
      ],
    }),
  );
  assert.equal(plan.toolCalls?.[0]?.name, "shell");
  assert.match(JSON.stringify(plan.toolCalls?.[0]?.arguments), /plans\/features\/hello-world\/plan\.md/);

  const commit = model(
    request({
      index: 1,
      tools: [{ name: "read" }, { name: "shell" }],
      messages: [
        {
          role: "user",
          content:
            'Step 9, create exactly one conventional commit and push the feature branch. End with one ```json block: {"commit": "<commit SHA>", "branch": "<branch>", "files": ["<staged path>"], "detail": "<the push result>"}',
        },
      ],
    }),
  );
  assert.equal(commit.toolCalls?.[0]?.name, "shell");
  assert.match(JSON.stringify(commit.toolCalls?.[0]?.arguments), /Add Hello World/);
  assert.match(JSON.stringify(commit.toolCalls?.[0]?.arguments), /git push/);

  const pr = model(
    request({
      index: 2,
      tools: [{ name: "read" }, { name: "shell" }],
      messages: [
        {
          role: "user",
          content:
            'Step 9, create the pull request with `gh pr create`. End with one ```json block: {"verdict": "<ok|unavailable|incomplete>", "prUrl": "<pull request URL, or empty>", "prNumber": <number, or 0>, "detail": "<the gh result>"}',
        },
      ],
    }),
  );
  assert.equal(pr.toolCalls?.[0]?.name, "shell");
  assert.match(JSON.stringify(pr.toolCalls?.[0]?.arguments), /gh pr create/);
});

test("the hello-world driver reports a failed push or pull request in its structured verdict", () => {
  const model = helloWorldModel({ file: "hello.txt", content: HELLO_WORLD_CONTENT });
  const prompt =
    'Create the pull request with `gh pr create`. End with one ```json block: {"verdict": "<ok|unavailable|incomplete>", "prUrl": "<pull request URL, or empty>", "prNumber": <number, or 0>, "detail": "<the gh result>"}';
  const first = model(request({ tools: [{ name: "read" }, { name: "shell" }], messages: [{ role: "user", content: prompt }] }));
  assert.equal(first.toolCalls?.[0]?.name, "shell");
  const prReply = model(
    request({
      index: 1,
      tools: [{ name: "read" }, { name: "shell" }],
      messages: [
        { role: "user", content: prompt },
        { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "shell", arguments: "{}" }] },
        { role: "tool", content: "Error: exit code 1\ngh: pull request rejected by sandbox gateway" },
      ],
    }),
  );
  const data = jsonOf(prReply);
  assert.equal(data.verdict, "incomplete");
  assert.equal(data.prUrl, "");
  assert.equal(data.prNumber, 0);
  assert.match(String(data.detail), /rejected/);
});
