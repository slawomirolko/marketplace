import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const marketplaceRoot = path.resolve(scriptsDir, "..");
const scriptPath = path.join(scriptsDir, "install-opencode-agents.mjs");

const run = (project, ...args) =>
  spawnSync(process.execPath, [scriptPath, "--project", project, ...args], {
    cwd: marketplaceRoot,
    encoding: "utf8",
  });

test("installs the visible marketplace skill sync manager, its comparator and its risk gate", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const managerResult = run(project, "--agent", "olko-marketplace-skill-sync-manager");

  assert.equal(managerResult.status, 0, managerResult.stderr);
  const manager = fs.readFileSync(
    path.join(project, ".opencode", "agents", "olko-marketplace-skill-sync-manager.md"),
    "utf8",
  );
  assert.match(manager, /mode: subagent/);
  assert.doesNotMatch(manager, /hidden: true/);
  assert.match(manager, /task:\s+"\*": deny/);
  assert.match(manager, /external_directory: allow/);
  assert.match(manager, /olko-adapt-to-marketplace: allow/);
  assert.match(manager, /olko-commit: allow/);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(marketplaceRoot, "agents", "opencode", "index.json"), "utf8")).agents.find(
      (agent) => agent.name === "olko-marketplace-skill-sync-manager",
    ).version,
    "2.10.0",
  );
  assert.match(manager, /bash: allow/);
  assert.match(manager, /Never pass `--force` to `olko-commit`/);
  assert.match(manager, /scope-named feature branch and PR flow/);
  assert.match(manager, /Squash merge only after the user/);
  assert.match(manager, /TWO-PULL-REQUEST CONTRACT \(HARD\)/);
  assert.match(manager, /always as two separate pull requests/);
  assert.match(manager, /Phase 6 . local project delivery/);
  assert.match(manager, /`glab mr create`/);
  assert.match(manager, /skills and\s+OpenCode agents/);
  assert.match(manager, /agents\/opencode\/index\.json/);
  assert.match(manager, /including the approved SemVer version/);
  assert.match(manager, /MEMORY LAYER: Load `olko-memory-layer`/);
  assert.match(manager, /olko-memory-layer: allow/);
  assert.doesNotMatch(manager, /Rejected candidate/);
  assert.match(manager, /whether it should be created in the marketplace/);
  assert.match(manager, /At startup, load `olko-memory-layer`/);
  assert.match(manager, /install-opencode-agents\.mjs --project/);
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-adapt-to-marketplace", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-commit", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-marketplace-skill-bootstrapper.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-marketplace-skill-sync-comparator.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-question-reviewer.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-marketplace-sync-risk.md")));
  assert.match(
    fs.readFileSync(path.join(project, ".opencode", "memory", "olko-marketplace-skill-sync-manager.md"), "utf8"),
    /version-keyed rejected new-artifact candidates/,
  );

  const comparatorResult = run(project, "--agent", "olko-marketplace-skill-sync-comparator");

  assert.equal(comparatorResult.status, 0, comparatorResult.stderr);
  const comparator = fs.readFileSync(
    path.join(project, ".opencode", "agents", "olko-marketplace-skill-sync-comparator.md"),
    "utf8",
  );
  assert.match(comparator, /edit: deny/);
  assert.match(comparator, /task: deny/);
  assert.match(comparator, /external_directory: allow/);
  assert.match(comparator, /artifact specified by the calling manager/);
  assert.match(comparator, /marketplace agent\s+manifest entry/);
  assert.match(comparator, /`adapter-candidate`/);
  const syncManager = fs.readFileSync(path.join(project, ".opencode", "agents", "olko-marketplace-skill-sync-manager.md"), "utf8");
  assert.match(syncManager, /recommend\s+`move-to-adapter`/);
  assert.match(syncManager, /only after steps 1 and 2 succeed/);
});

test("declares a valid SemVer version for every OpenCode agent", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(marketplaceRoot, "agents", "opencode", "index.json"), "utf8"),
  );
  const semVer = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

  for (const agent of manifest.agents) {
    assert.match(agent.version, semVer, `${agent.name} must declare a valid SemVer version`);
  }
});

test("installs the enabled subagent rotation watchdog", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-dotnet-implementer");

  assert.equal(result.status, 0, result.stderr);
  const watchdog = path.join(project, ".opencode", "plugins", "olko-subagent-rotation-watchdog.js");
  assert.ok(fs.existsSync(watchdog));
  assert.match(fs.readFileSync(watchdog, "utf8"), /TOKEN_THRESHOLD = 300_000/);
});

test("installs the hidden marketplace skill bootstrapper", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-marketplace-skill-bootstrapper");

  assert.equal(result.status, 0, result.stderr);
  const agent = fs.readFileSync(
    path.join(project, ".opencode", "agents", "olko-marketplace-skill-bootstrapper.md"),
    "utf8",
  );
  assert.match(agent, /hidden: true/);
  assert.match(agent, /edit: deny/);
  assert.match(agent, /task: deny/);
  assert.match(agent, /olko-install-skill: allow/);
  assert.match(agent, /npm's global root/);
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-install-skill", "SKILL.md")));
});

for (const [agentName, skills] of [
  ["olko-mobile-implementer", ["olko-kotlin-architecture", "olko-kotlin-style", "olko-test"]],
  ["olko-react-native-implementer", ["olko-react-native-architecture", "olko-react-native-style", "olko-test"]],
  ["olko-react-native-test-runner", ["olko-react-native-testing", "olko-test"]],
  ["olko-army-python-implementer", ["olko-python-architecture", "olko-python-style", "olko-test"]],
  ["olko-test-first-author", ["olko-dotnet-testing", "olko-react-testing", "olko-react-native-testing", "olko-kotlin-testing", "olko-python-testing", "olko-test"]],
]) {
  test(`installs ${agentName} with its declared skills`, () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
    const result = run(project, "--agent", agentName);

    assert.equal(result.status, 0, result.stderr);
    for (const skill of skills) {
      assert.ok(fs.existsSync(path.join(project, ".agents", "skills", skill, "SKILL.md")));
    }
  });
}

test("installs the review orchestrator with read-only stack lenses", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-review-orchestrator");

  assert.equal(result.status, 0, result.stderr);
  const agent = fs.readFileSync(path.join(project, ".opencode", "agents", "olko-review-orchestrator.md"), "utf8");
  assert.match(agent, /mode: all/);
  assert.match(agent, /edit: deny/);
  assert.match(agent, /"gh pr comment \*": ask/);
  for (const [agentName, skills] of [
    ["olko-review-bugs-lens", ["caveman"]],
    ["olko-review-dotnet-lens", ["olko-dotnet-architecture", "olko-dotnet-style", "olko-dotnet-testing", "olko-dotnet-security", "olko-design-rules"]],
    ["olko-review-react-lens", ["olko-react-architecture", "olko-react-style", "olko-react-testing", "olko-react-security", "web-design-guidelines"]],
    ["olko-review-mobile-lens", ["olko-kotlin-architecture", "olko-kotlin-style", "olko-kotlin-testing", "olko-kotlin-security"]],
    ["olko-review-python-lens", ["olko-python-architecture", "olko-python-style", "olko-python-testing"]],
    ["olko-review-verifier", ["olko-design-rules"]],
    ["olko-review-requirements-lens", ["olko-design-rules"]],
    ["olko-project-rules-check", ["caveman"]],
    ["olko-review-feedback-handler", ["olko-pr-check", "olko-test", "olko-commit"]],
  ]) {
    assert.match(agent, new RegExp(`${agentName}: allow`));
    assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", `${agentName}.md`)));
    for (const skill of skills) {
      assert.ok(fs.existsSync(path.join(project, ".agents", "skills", skill, "SKILL.md")));
    }
  }
});

test("review lenses and verifier deny edit and bash", () => {
  for (const agentName of [
    "olko-review-bugs-lens",
    "olko-review-requirements-lens",
    "olko-project-rules-check",
    "olko-review-dotnet-lens",
    "olko-review-react-lens",
    "olko-review-mobile-lens",
    "olko-review-python-lens",
    "olko-review-verifier",
  ]) {
    const agent = fs.readFileSync(path.join(marketplaceRoot, "agents", "opencode", `${agentName}.md`), "utf8");
    assert.match(agent, /hidden: true/, agentName);
    assert.match(agent, /edit: deny/, agentName);
    assert.match(agent, /bash: deny/, agentName);
    assert.match(agent, /task: deny/, agentName);
  }
});

test("review orchestrator routes own PRs to the feedback handler and applies memory thresholds", () => {
  const agent = fs.readFileSync(path.join(marketplaceRoot, "agents", "opencode", "olko-review-orchestrator.md"), "utf8");
  assert.match(agent, /Author is the user → FEEDBACK ROUTE: delegate the whole run to `olko-review-feedback-handler`/);
  assert.match(agent, /Suppress: `rejected` >= 2/);
  assert.match(agent, /Prioritize: `confirmed` >= 1/);
});

test("review feedback handler never resolves threads and gates commit and push", () => {
  const agent = fs.readFileSync(path.join(marketplaceRoot, "agents", "opencode", "olko-review-feedback-handler.md"), "utf8");
  assert.match(agent, /"git commit \*": ask/);
  assert.match(agent, /"git push \*": ask/);
  assert.match(agent, /"git reset \*": deny/);
  assert.match(agent, /NEVER resolve review threads/);
  assert.match(agent, /NEVER change code before every selected comment has an agreed plan/);
});

test("installs the mobile auditor with only Kotlin skills", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-mobile-auditor");

  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-kotlin-architecture", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(project, ".agents", "skills", "olko-python-architecture", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "memory", "olko-mobile-auditor.md")));
});

test("installs the Python Army test runner with its declared skills", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-army-python-test-runner");

  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-test", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-python-testing", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(project, "opencode.json")));
});

test("rejects an unknown OpenCode agent", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "unknown-agent");

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown OpenCode agent: unknown-agent/);
});

test("an aborted install leaves no orphan memory stub", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));

  // Pre-seed a conflicting agent file so the very first copy refuses.
  fs.mkdirSync(path.join(project, ".opencode", "agents"), { recursive: true });
  fs.writeFileSync(
    path.join(project, ".opencode", "agents", "olko-marketplace-skill-bootstrapper.md"),
    "conflicting local content\n",
  );

  const result = run(project, "--agent", "olko-implementation-orchestrator");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to overwrite/);

  // The refused run installed no agent, so it must not have created a single
  // memory stub for any agent in the delegation closure.
  const memoryDir = path.join(project, ".opencode", "memory");
  const stubs = fs.existsSync(memoryDir) ? fs.readdirSync(memoryDir) : [];
  assert.deepEqual(stubs, [], `orphan memory stubs created: ${stubs.join(", ")}`);
});

test("sets experimental.subagent_depth for agents whose delegates delegate again", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-implementation-orchestrator");

  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(project, "opencode.json"), "utf8"));
  assert.ok(config.experimental.subagent_depth >= 2);
});

test("keeps a higher existing experimental.subagent_depth", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  fs.writeFileSync(path.join(project, "opencode.json"), JSON.stringify({ experimental: { subagent_depth: 5 } }));
  const result = run(project, "--agent", "olko-implementation-orchestrator");

  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(project, "opencode.json"), "utf8"));
  assert.equal(config.experimental.subagent_depth, 5);
});

test("does not set experimental.subagent_depth for a single-level agent", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-dotnet-implementer");

  assert.equal(result.status, 0, result.stderr);
  const configPath = path.join(project, "opencode.json");
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : {};
  assert.equal(config.experimental?.subagent_depth, undefined);
});
