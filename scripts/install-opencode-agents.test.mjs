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

function run(project, ...args) {
  return spawnSync(process.execPath, [scriptPath, "--project", project, ...args], {
    cwd: marketplaceRoot,
    encoding: "utf8",
  });
}

test("installs the .NET audit agent with all its declared skills", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-dotnet-auditor");

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /agent installed/);
  assert.match(result.stdout, /skill olko-dotnet-architecture installed/);
  assert.match(result.stdout, /skill olko-dotnet-style installed/);
  assert.match(result.stdout, /skill olko-dotnet-testing installed/);
  assert.match(result.stdout, /memory plugin opencode-agent-memory@0\.2\.0 enabled/);
  assert.match(result.stdout, /memory block olko-dotnet-auditor initialized/);
  assert.match(
    fs.readFileSync(path.join(project, ".opencode", "agents", "olko-dotnet-auditor.md"), "utf8"),
    /model: ollama-cloud\/deepseek-v4.1-flash$/m,
  );
  const agent = fs.readFileSync(path.join(project, ".opencode", "agents", "olko-dotnet-auditor.md"), "utf8");
  assert.match(agent, /edit: allow/);
  assert.match(agent, /bash: deny/);
  assert.match(agent, /Do not execute tests, builds, or\s+formatters/);
  assert.match(agent, /MEMORY LAYER: Load `olko-memory-layer`/);
  assert.match(agent, /olko-memory-layer: allow/);
  const config = JSON.parse(fs.readFileSync(path.join(project, "opencode.json"), "utf8"));
  assert.deepEqual(config.plugin, ["opencode-agent-memory@0.2.0"]);
  assert.match(
    fs.readFileSync(path.join(project, ".opencode", "memory", "olko-dotnet-auditor.md"), "utf8"),
    /label: olko-dotnet-auditor/,
  );
  for (const skill of ["olko-dotnet-architecture", "olko-dotnet-style", "olko-dotnet-testing"]) {
    assert.ok(fs.existsSync(path.join(project, ".agents", "skills", skill, "SKILL.md")));
  }
});

test("installs the .NET audit agent by default", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project);

  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-dotnet-auditor.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-dotnet-test-runner.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-implementation-orchestrator.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-marketplace-skill-sync-manager.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-marketplace-skill-sync-comparator.md")));
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-marketplace-skill-bootstrapper.md")));
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-test", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(project, ".agents", "skills", "olko-implement-new", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-adapt-to-marketplace", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-commit", "SKILL.md")));
  for (const name of ["olko-dotnet-auditor", "olko-mobile-auditor", "olko-army-python-auditor"]) {
    assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", `${name}.md`)));
    assert.ok(fs.existsSync(path.join(project, ".opencode", "memory", `${name}.md`)));
  }
  for (const name of ["olko-dotnet-test-runner", "olko-mobile-test-runner", "olko-army-python-test-runner"]) {
    assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", `${name}.md`)));
  }
});

test("installs the .NET test runner with its declared skills", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-dotnet-test-runner");

  assert.equal(result.status, 0, result.stderr);
  const agent = fs.readFileSync(path.join(project, ".opencode", "agents", "olko-dotnet-test-runner.md"), "utf8");
  assert.match(agent, /model: ollama-cloud\/deepseek-v4.1-flash$/m);
  assert.match(agent, /edit: deny/);
  assert.match(agent, /bash:\s+"\*": allow/);
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-test", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-dotnet-architecture", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(project, "opencode.json")));
});

test("installs the .NET implementer with its review and verification skills", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-dotnet-implementer");

  assert.equal(result.status, 0, result.stderr);
  const agent = fs.readFileSync(path.join(project, ".opencode", "agents", "olko-dotnet-implementer.md"), "utf8");
  assert.match(agent, /edit: allow/);
  assert.match(agent, /bash:\s+"\*": allow/);
  assert.match(agent, /"git commit \*": deny/);
  assert.match(agent, /"git push \*": deny/);
  assert.match(agent, /task: deny/);
  assert.match(agent, /Do not commit, push/);
  for (const skill of ["olko-dotnet-architecture", "olko-dotnet-style", "olko-test"]) {
    assert.ok(fs.existsSync(path.join(project, ".agents", "skills", skill, "SKILL.md")));
  }
  assert.doesNotMatch(agent, /olko-dotnet-testing/);
  assert.match(agent, /NEVER write new tests/);
  assert.match(agent, /Blocked:/);
  assert.ok(!fs.existsSync(path.join(project, ".opencode", "memory", "olko-dotnet-implementer.md")));
});

test("installs the implementation orchestrator with delegation-only permissions", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-implementation-orchestrator");

  assert.equal(result.status, 0, result.stderr);
  const agent = fs.readFileSync(
    path.join(project, ".opencode", "agents", "olko-implementation-orchestrator.md"),
    "utf8",
  ).replace(/\r\n/g, "\n");
  assert.match(agent, /edit: allow/);
  assert.match(agent, /bash:\n    "\*": allow\n    gh pr merge\*: deny\n    gh api \*pulls\*merge\*: deny\n    gh api \*merge\*: deny/);
  assert.match(agent, /task:\s+"\*": deny/);
  assert.match(agent, /olko-worktree-lifecycle-manager: allow/);
  assert.match(agent, /olko-git-delivery-manager: allow/);
  assert.match(agent, /olko-e2e-matrix-author: allow/);
  assert.match(agent, /Do not load or follow `olko-implement-new`/);
  for (const skill of ["olko-implementation-closure", "olko-implementation-journal", "olko-worktree-compose-isolation", "olko-implementation-pr-gates", "olko-task-scope-gates"]) {
    assert.match(agent, new RegExp(`${skill}: allow`));
    assert.ok(fs.existsSync(path.join(project, ".agents", "skills", skill, "SKILL.md")));
  }
  assert.match(agent, /olko-task-implementation-workflow: allow/);
  const workflow = fs.readFileSync(
    path.join(project, ".agents", "skills", "olko-task-implementation-workflow", "workflow.md"),
    "utf8",
  );
  assert.match(workflow, /feature-tracker\.md/);
  assert.match(workflow, /## Implementation/);
  assert.match(workflow, /Never assign two editing agents the same file/);
  for (const child of [
    "olko-marketplace-skill-bootstrapper",
    "olko-dotnet-auditor",
    "olko-dotnet-implementer",
    "olko-dotnet-test-runner",
    "olko-mobile-auditor",
    "olko-mobile-implementer",
    "olko-mobile-test-runner",
    "olko-react-native-auditor",
    "olko-react-native-implementer",
    "olko-react-native-test-runner",
    "olko-army-python-auditor",
    "olko-army-python-implementer",
    "olko-army-python-test-runner",
  ]) {
    assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", `${child}.md`)));
  }
  assert.doesNotMatch(agent, /olko-implement-new: allow/);
  assert.ok(!fs.existsSync(path.join(project, ".agents", "skills", "olko-implement-new", "SKILL.md")));
  const config = JSON.parse(fs.readFileSync(path.join(project, "opencode.json"), "utf8"));
  assert.deepEqual(config.plugin, ["opencode-agent-memory@0.2.0"]);
});

test("installs the plan documentation orchestrator with review-only stack delegates", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-opencode-agent-"));
  const result = run(project, "--agent", "olko-plan-documentation-orchestrator");

  assert.equal(result.status, 0, result.stderr);
  const agent = fs.readFileSync(
    path.join(project, ".opencode", "agents", "olko-plan-documentation-orchestrator.md"),
    "utf8",
  );
  assert.match(agent, /mode: primary/);
  assert.doesNotMatch(agent, /hidden: true/);
  assert.match(agent, /edit:\r?\n\s+"\*": deny\r?\n\s+"plans\/\*\*": allow/);
  assert.match(agent, /write:\r?\n\s+"\*": deny\r?\n\s+"plans\/\*\*": allow/);
  assert.match(agent, /bash:\s+"\*": deny/);
  assert.match(agent, /"code \*": allow/);
  for (const skill of ["olko-plan-backlog-discovery", "olko-plan-change-triage", "olko-plan-finalization"]) {
    assert.match(agent, new RegExp(`${skill}: allow`));
    assert.ok(fs.existsSync(path.join(project, ".agents", "skills", skill, "SKILL.md")));
  }
  assert.match(agent, /olko-dotnet-auditor: allow/);
  assert.match(agent, /olko-mobile-auditor: allow/);
  assert.match(agent, /olko-react-native-auditor: allow/);
  assert.match(agent, /olko-army-python-auditor: allow/);
  assert.match(agent, /olko-investigation-readiness-worker: allow/);
  assert.match(agent, /question: deny/);
  assert.match(agent, /USER QUESTION GATE/);
  assert.match(agent, /Load `olko-feature-plan-workflow`/);
  assert.match(agent, /olko-feature-plan-workflow: allow/);
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-feature-plan-workflow", "SKILL.md")));
  assert.match(agent, /olko-e2e-matrix-author: allow/);
  assert.match(agent, /olko-e2e-acceptance-runner: allow/);
  assert.match(agent, /olko-question-reviewer: allow/);
  assert.match(agent, /"python3 scripts\/plan\/question_gate\.py \*": allow/);
  assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", "olko-question-reviewer.md")));
  assert.match(agent, /olko-plan-editor: allow/);
  assert.match(agent, /olko-investigate-existing: allow/);
  assert.match(agent, /grill-with-docs: allow/);
  assert.match(agent, /FULL FEATURE\/Epic PLAN PROCEDURE/);
  assert.match(agent, /FEEDBACK CLOSURE GATE \(HARD\)/);
  const gateStart = agent.indexOf("SELF-CONTINUATION GATE (HARD):");
  const gateEnd = agent.indexOf("DOCUMENT WORDING GATE:");
  assert.ok(gateStart >= 0 && gateEnd > gateStart, "SELF-CONTINUATION GATE section bounds");
  const selfContinuation = agent.slice(gateStart, gateEnd);
  assert.match(selfContinuation, /must not end; it repeats the pass/);
  assert.match(selfContinuation, /owner approval[^\n]*`ask-owner` `grill-with-docs` turn, never a report/);
  assert.match(selfContinuation, /`turnEndErrors` turns an idle end into a hard error/);
  assert.match(selfContinuation, /exits non-zero on a `continue-loop` message/);
  assert.match(selfContinuation, /`MAX_STABILIZATION_PASSES` bounds it/);
  assert.doesNotMatch(agent, /\/home\//);
  assert.doesNotMatch(agent, /[A-Za-z]:\\Users\\/);
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-plan-editor", "SKILL.md")));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(marketplaceRoot, "agents", "opencode", "index.json"), "utf8")).agents.find(
      (entry) => entry.name === "olko-plan-documentation-orchestrator",
    ).version,
    "3.8.0",
  );
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "olko-investigate-existing", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(project, ".agents", "skills", "grill-with-docs", "SKILL.md")));
  for (const [agentName, skills] of [
    ["olko-dotnet-auditor", ["olko-dotnet-architecture", "olko-dotnet-style"]],
    ["olko-mobile-auditor", ["olko-kotlin-architecture", "olko-kotlin-style"]],
    ["olko-react-native-auditor", ["olko-react-native-architecture", "olko-react-native-style", "olko-react-native-security", "olko-react-native-testing"]],
    ["olko-army-python-auditor", ["olko-python-architecture", "olko-python-style"]],
    ["olko-investigation-readiness-worker", ["olko-investigate-existing"]],
  ]) {
    assert.ok(fs.existsSync(path.join(project, ".opencode", "agents", `${agentName}.md`)));
    for (const skill of skills) {
      assert.ok(fs.existsSync(path.join(project, ".agents", "skills", skill, "SKILL.md")));
    }
  }
  const config = JSON.parse(fs.readFileSync(path.join(project, "opencode.json"), "utf8"));
  assert.deepEqual(config.plugin, ["opencode-agent-memory@0.2.0"]);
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
