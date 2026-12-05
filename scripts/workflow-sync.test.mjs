import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { artifactName, resolveCheckout, workflowFamily, workflowGraph } from "../skills/software-factory/olko-factory-workflow-sync/scripts/workflow-sync.mjs";

const marketplaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(marketplaceRoot, "skills", "software-factory", "olko-factory-workflow-sync", "scripts", "workflow-sync.mjs");
const factory = path.join(marketplaceRoot, "factory");

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
}

const workflowYaml = (name, source) => `name: ${name}
version: 0.1.0
description: "Test workflow ${name}."
source: "${source}"
entry: step
nodes:
  - { id: step, kind: script, op: builtin.pass, description: "Passes." }
edges:
  - { from: step, to: END }
`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-sync-test-"));
  const marketplace = path.join(root, "marketplace");
  fs.mkdirSync(path.join(marketplace, "agents", "opencode"), { recursive: true });
  fs.writeFileSync(path.join(marketplace, "agents", "opencode", "olko-a.md"), "---\ndescription: a\nmode: subagent\n---\nstep one\n");
  git(root, "init", "-q", "-b", "main", marketplace);
  git(marketplace, "remote", "add", "origin", "https://github.com/example/repo.git");
  git(marketplace, "add", ".");
  git(marketplace, "commit", "-q", "-m", "a");
  const workflows = path.join(marketplace, "factory", "workflows");
  fs.mkdirSync(workflows, { recursive: true });
  fs.writeFileSync(path.join(workflows, "wf-a.yaml"), workflowYaml("wf-a", "agents/opencode/olko-a.md (step one)"));
  const env = { ...process.env, FACTORY_MARKETPLACE_DIR: marketplace };
  execFileSync(process.execPath, [path.join(factory, "src", "sources-lock.ts"), "lock", "--workflows", workflows, "--marketplace", marketplace, "--names", "wf-a"], { env });
  fs.writeFileSync(path.join(marketplace, "agents", "opencode", "olko-a.md"), "---\ndescription: a\nmode: subagent\n---\nstep one\nstep two\n");
  fs.writeFileSync(path.join(marketplace, "agents", "opencode", "olko-b.md"), "---\ndescription: b\nmode: primary\n---\nmain agent\n");
  git(marketplace, "add", ".");
  git(marketplace, "commit", "-q", "-m", "b");
  return { root, marketplace, workflows, env, lockFile: path.join(marketplace, "factory", "workflows.lock.json") };
}

function run(env, ...args) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function scan(ctx) {
  return run(ctx.env, "scan", "--marketplace", ctx.marketplace, "--factory", factory, "--workflows", ctx.workflows, "--state-dir", path.join(ctx.root, "state"));
}

test("scan lists the changed source with its diff and the new main agent, and keeps a copy of the YAML", () => {
  const ctx = setup();
  const out = scan(ctx);
  assert.equal(out.pending, 2);
  assert.deepEqual(out.items.map((i) => [i.kind, i.source, i.ask]), [["changed", "agents/opencode/olko-a.md", false], ["new", "agents/opencode/olko-b.md", true]]);
  const item = JSON.parse(fs.readFileSync(out.items[0].itemFile, "utf8"));
  assert.deepEqual(item.yamlFiles, [path.join(ctx.workflows, "wf-a.yaml")]);
  assert.match(fs.readFileSync(item.diffFile, "utf8"), /\+step two/);
  assert.ok(fs.existsSync(path.join(out.stateDir, "snapshot", "wf-a.yaml")));
});

test("scan --only keeps only the items of the named skills and agents", () => {
  const ctx = setup();
  const args = ["scan", "--marketplace", ctx.marketplace, "--factory", factory, "--workflows", ctx.workflows];
  const onlyB = run(ctx.env, ...args, "--state-dir", path.join(ctx.root, "state-b"), "--only", "olko-b");
  assert.deepEqual(onlyB.items.map((i) => [i.n, i.source]), [[1, "agents/opencode/olko-b.md"]]);
  const both = run(ctx.env, ...args, "--state-dir", path.join(ctx.root, "state-ab"), "--only", "olko-a,olko-x", "--only", "olko-b");
  assert.equal(both.items.length, 2);
  const none = run(ctx.env, ...args, "--state-dir", path.join(ctx.root, "state-none"), "--only", "olko-z");
  assert.deepEqual(none.items, []);
});

test("publish-plan lists changed, added and deleted YAML, the lock, the sources and the repo", () => {
  const ctx = setup();
  fs.writeFileSync(path.join(ctx.workflows, "wf-c.yaml"), workflowYaml("wf-c", "agents/opencode/olko-a.md (step one)"));
  const { stateDir } = scan(ctx);
  fs.writeFileSync(path.join(ctx.workflows, "wf-a.yaml"), workflowYaml("wf-a", "agents/opencode/olko-a.md (step one and two)"));
  fs.writeFileSync(path.join(ctx.workflows, "wf-b.yaml"), workflowYaml("wf-b", "agents/opencode/olko-a.md (step one)"));
  fs.rmSync(path.join(ctx.workflows, "wf-c.yaml"));
  const lock = JSON.parse(fs.readFileSync(ctx.lockFile, "utf8"));
  lock["wf-a"].commit = "0".repeat(40);
  fs.writeFileSync(ctx.lockFile, `${JSON.stringify(lock, null, 2)}\n`);

  const plan = run(ctx.env, "publish-plan", "--state-dir", stateDir);
  assert.deepEqual(plan.changedFiles, ["factory/workflows/wf-a.yaml"]);
  assert.deepEqual(plan.addedFiles, ["factory/workflows/wf-b.yaml"]);
  assert.deepEqual(plan.deletedFiles, ["factory/workflows/wf-c.yaml"]);
  assert.equal(plan.lockFile, "factory/workflows.lock.json");
  assert.equal(plan.lockChanged, true);
  assert.equal(plan.repo, "example/repo");
  assert.equal(plan.branch, "workflow-sync/state");
  assert.deepEqual(plan.sources.map((source) => source.source), ["agents/opencode/olko-a.md", "agents/opencode/olko-b.md"]);
  assert.deepEqual(plan.sources[0].yamlFiles, ["factory/workflows/wf-a.yaml"]);
  assert.match(plan.report, /agents\/opencode\/olko-a\.md/);
  assert.match(plan.diffStat, /wf-a\.yaml/);
});

test("artifactName reads skill and agent names from source paths", () => {
  assert.equal(artifactName("agents/opencode/olko-a.md"), "olko-a");
  assert.equal(artifactName("skills/software-factory/olko-factory-project/SKILL.md"), "olko-factory-project");
  assert.equal(artifactName("skills/demo/sample-skill/scripts/x.mjs"), "sample-skill");
});

test("an installed copy outside a marketplace checkout needs --marketplace or FACTORY_MARKETPLACE_DIR", () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-sync-installed-"));
  assert.throws(() => resolveCheckout({}, {}, outside), /not inside a marketplace checkout; pass --marketplace/);
  assert.deepEqual(resolveCheckout({}, { FACTORY_MARKETPLACE_DIR: outside }, outside), { marketplace: outside, factory: path.join(outside, "factory") });
  assert.deepEqual(resolveCheckout({}, {}, marketplaceRoot), { marketplace: marketplaceRoot, factory: factory });
  const scripts = path.join(outside, "skills", "olko-factory-workflow-sync", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.copyFileSync(scriptPath, path.join(scripts, "workflow-sync.mjs"));
  const env = { ...process.env };
  delete env.FACTORY_MARKETPLACE_DIR;
  const result = spawnSync(process.execPath, [path.join(scripts, "workflow-sync.mjs"), "scan", "--state-dir", path.join(outside, "state")], { encoding: "utf8", env });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not inside a marketplace checkout/);
});

test("round counts rounds per source, validates, and records the last verifier verdict; finish approve locks only verified workflows", () => {
  const ctx = setup();
  const { stateDir } = scan(ctx);
  const source = "agents/opencode/olko-a.md";
  const first = run(ctx.env, "round", "--state-dir", stateDir, "--source", source, "--needs-op", "engine op x: does y");
  assert.deepEqual([first.round, first.valid], [1, true]);
  fs.writeFileSync(path.join(ctx.workflows, "wf-a.yaml"), workflowYaml("wf-a", "agents/opencode/olko-a.md (steps one and two)"));
  const second = run(ctx.env, "round", "--state-dir", stateDir, "--source", source, "--last-verdict", "fail");
  assert.equal(second.round, 2);
  const diff = run(ctx.env, "diff", "--state-dir", stateDir, "--last-verdict", "pass", "--last-engine-gaps", "1");
  assert.equal(diff.changed, 1);
  assert.equal(diff.open, "none");
  assert.match(diff.needsOp, /engine op x: does y/);
  assert.match(fs.readFileSync(diff.diffFile, "utf8"), /steps one and two/);
  const before = JSON.parse(fs.readFileSync(ctx.lockFile, "utf8"))["wf-a"].commit;
  const done = run(ctx.env, "finish", "--state-dir", stateDir, "--decision", "approve");
  assert.deepEqual(done.locked, ["wf-a"]);
  assert.notEqual(JSON.parse(fs.readFileSync(ctx.lockFile, "utf8"))["wf-a"].commit, before);
  assert.match(done.report, /agents\/opencode\/olko-a\.md: pass; needs engine work: engine op x: does y \| 1 engine gaps/);
  assert.match(done.report, /agents\/opencode\/olko-b\.md: skipped/);
});

test("a source still open is not locked, and finish revert restores every YAML file and removes new ones", () => {
  const ctx = setup();
  const { stateDir } = scan(ctx);
  run(ctx.env, "round", "--state-dir", stateDir, "--source", "agents/opencode/olko-a.md");
  fs.writeFileSync(path.join(ctx.workflows, "wf-a.yaml"), "broken: [");
  fs.writeFileSync(path.join(ctx.workflows, "wf-b.yaml"), workflowYaml("wf-b", "agents/opencode/olko-b.md"));
  const diff = run(ctx.env, "diff", "--state-dir", stateDir, "--last-verdict", "fail");
  assert.equal(diff.open, "agents/opencode/olko-a.md");
  const lock = fs.readFileSync(ctx.lockFile, "utf8");
  const done = run(ctx.env, "finish", "--state-dir", stateDir, "--decision", "revert");
  assert.deepEqual(done.locked, []);
  assert.equal(fs.readFileSync(ctx.lockFile, "utf8"), lock);
  assert.equal(fs.readFileSync(path.join(ctx.workflows, "wf-a.yaml"), "utf8"), workflowYaml("wf-a", "agents/opencode/olko-a.md (step one)"));
  assert.ok(!fs.existsSync(path.join(ctx.workflows, "wf-b.yaml")));
  assert.match(done.report, /Reverted/);
});

test("a workflow shared by a passing and an open source is not moved in the lock", () => {
  const ctx = setup();
  fs.writeFileSync(path.join(ctx.workflows, "wf-c.yaml"), workflowYaml("wf-c", "agents/opencode/olko-a.md (step one and two), agents/opencode/olko-b.md"));
  execFileSync(process.execPath, [path.join(factory, "src", "sources-lock.ts"), "lock", "--workflows", ctx.workflows, "--marketplace", ctx.marketplace, "--names", "wf-c"], { env: ctx.env });
  git(ctx.marketplace, "add", ".");
  git(ctx.marketplace, "commit", "-q", "-m", "c");
  fs.appendFileSync(path.join(ctx.marketplace, "agents/opencode/olko-a.md"), "step three\n");
  fs.appendFileSync(path.join(ctx.marketplace, "agents/opencode/olko-b.md"), "more\n");
  git(ctx.marketplace, "add", ".");
  git(ctx.marketplace, "commit", "-q", "-m", "d");
  const { stateDir } = scan(ctx);
  run(ctx.env, "round", "--state-dir", stateDir, "--source", "agents/opencode/olko-a.md");
  run(ctx.env, "diff", "--state-dir", stateDir, "--last-verdict", "pass");
  run(ctx.env, "round", "--state-dir", stateDir, "--source", "agents/opencode/olko-b.md");
  run(ctx.env, "diff", "--state-dir", stateDir, "--last-verdict", "fail");
  const before = JSON.parse(fs.readFileSync(ctx.lockFile, "utf8"));
  const done = run(ctx.env, "finish", "--state-dir", stateDir, "--decision", "approve");
  const after = JSON.parse(fs.readFileSync(ctx.lockFile, "utf8"));
  assert.deepEqual(done.locked, ["wf-a"]);
  assert.deepEqual(after["wf-c"], before["wf-c"]);
  assert.match(done.report, /Not moved: wf-c has a source that did not pass/);
});

test("the family of a workflow is every workflow of the roots that contain it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-sync-family-"));
  fs.writeFileSync(path.join(dir, "root.yaml"), "name: root\nnodes:\n  - { id: g, kind: group, workflow: part }\n");
  fs.writeFileSync(path.join(dir, "part.yaml"), "name: part\nnodes:\n  - { id: c, kind: call, workflow: shared }\n");
  fs.writeFileSync(path.join(dir, "shared.yaml"), "name: shared\nnodes: []\n");
  fs.writeFileSync(path.join(dir, "other.yaml"), "name: other\nnodes:\n  - { id: c, kind: call, workflow: shared }\n");
  assert.deepEqual(workflowFamily(workflowGraph(dir), ["part"]), ["part", "root", "shared"]);
});

function runStatus(env, ...args) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8", env });
}

test("a scan into an existing state dir drops the items and snapshot of the earlier scan", () => {
  const ctx = setup();
  const { stateDir } = scan(ctx);
  fs.writeFileSync(path.join(stateDir, "items", "99.json"), "{}");
  fs.writeFileSync(path.join(stateDir, "snapshot", "old.yaml"), workflowYaml("old", "agents/opencode/olko-a.md"));
  scan(ctx);
  assert.ok(!fs.existsSync(path.join(stateDir, "items", "99.json")));
  assert.ok(!fs.existsSync(path.join(stateDir, "snapshot", "old.yaml")));
  run(ctx.env, "finish", "--state-dir", stateDir, "--decision", "revert");
  assert.ok(!fs.existsSync(path.join(ctx.workflows, "old.yaml")));
});

test("diff fails when git diff fails instead of reporting no change", () => {
  const ctx = setup();
  const { stateDir } = scan(ctx);
  fs.rmSync(path.join(stateDir, "snapshot"), { recursive: true, force: true });
  const result = runStatus(ctx.env, "diff", "--state-dir", stateDir);
  assert.notEqual(result.status, 0);
});

test("finish approve refuses invalid YAML and keeps the lock", () => {
  const ctx = setup();
  const { stateDir } = scan(ctx);
  run(ctx.env, "round", "--state-dir", stateDir, "--source", "agents/opencode/olko-a.md");
  fs.writeFileSync(path.join(ctx.workflows, "wf-a.yaml"), workflowYaml("wf-a", "agents/opencode/olko-a.md (step one)").replace("to: END", "to: nowhere"));
  run(ctx.env, "diff", "--state-dir", stateDir, "--last-verdict", "pass");
  const lock = fs.readFileSync(ctx.lockFile, "utf8");
  const result = runStatus(ctx.env, "finish", "--state-dir", stateDir, "--decision", "approve");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid/i);
  assert.equal(fs.readFileSync(ctx.lockFile, "utf8"), lock);
});

test("finish approve without a pass verdict does not call the lock and changes nothing", () => {
  const ctx = setup();
  const { stateDir } = scan(ctx);
  run(ctx.env, "round", "--state-dir", stateDir, "--source", "agents/opencode/olko-a.md");
  run(ctx.env, "diff", "--state-dir", stateDir, "--last-verdict", "fail");
  const lock = fs.readFileSync(ctx.lockFile, "utf8");
  const done = run(ctx.env, "finish", "--state-dir", stateDir, "--decision", "approve");
  assert.deepEqual(done.locked, []);
  assert.equal(fs.readFileSync(ctx.lockFile, "utf8"), lock);
  assert.match(done.report, /no source has a pass verdict/);
});
