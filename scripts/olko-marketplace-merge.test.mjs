import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { apply, prepare, summary } from "./olko-marketplace-merge.mjs";
import { status as lockStatus } from "./olko-marketplace-lock.mjs";
import { projectStatus } from "../skills/software-factory/olko-factory-project/scripts/project-scan.mjs";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "olko-marketplace-merge.mjs");
const SKILL_DIR = ".agents/skills/sample-skill";
const AGENT_FILE = ".opencode/agents/sample-agent.md";

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" }).trim();
}

function write(root, relativePath, text) {
  fs.mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
  fs.writeFileSync(path.join(root, relativePath), text);
}

function read(root, relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

const skillFile = (version, step) => `---\nname: sample-skill\nversion: ${version}\ndescription: x\n---\n# Sample\n${step}\n`;
const WORKFLOW_V1 = "flow one\nflow two\nflow three\n";
const agentFile = (model, body) => `---\ndescription: a\nmode: primary\nmodel: ${model}\n---\n${body}\n`;
const AGENT_V1 = agentFile("provider/a", "line one\nline two\nline three");
const AGENT_V2 = agentFile("provider/a", "line one\nline two\nline three\nline four");

/** A marketplace with two commits: v1, then `changeV2`; defaults to a SKILL.md edit and an agent body edit. */
function fixture({ changeV2 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-merge-test-"));
  const market = path.join(root, "market");
  write(market, "skills/demo/sample-skill/SKILL.md", skillFile("1.0.0", "step one"));
  write(market, "skills/demo/sample-skill/workflow.md", WORKFLOW_V1);
  write(market, "skills/demo/sample-other/SKILL.md", "---\nname: sample-other\n---\nother\n");
  write(market, "agents/opencode/sample-agent.md", AGENT_V1);
  git(root, "init", "-q", "-b", "main", market);
  git(market, "add", ".");
  git(market, "commit", "-q", "-m", "v1");
  const v1 = git(market, "rev-parse", "HEAD");
  const edit =
    changeV2 ??
    ((dir) => {
      write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two"));
      write(dir, "agents/opencode/sample-agent.md", AGENT_V2);
    });
  edit(market);
  git(market, "add", "-A");
  git(market, "commit", "-q", "-m", "v2");
  const project = path.join(root, "sample-app");
  fs.mkdirSync(project);
  const out = path.join(root, "out");
  return { root, market, project, v1, v2: git(market, "rev-parse", "HEAD"), out, plan: path.join(root, "out.plan.json") };
}

function installV1Skill(f, dir = SKILL_DIR, { workflow = WORKFLOW_V1, crlf = false } = {}) {
  const lineEndings = (text) => (crlf ? text.replace(/\n/g, "\r\n") : text);
  write(f.project, `${dir}/SKILL.md`, lineEndings(skillFile("1.0.0", "step one")));
  write(f.project, `${dir}/workflow.md`, lineEndings(workflow));
}

function run(f, options = {}) {
  return prepare({ project: f.project, marketplace: f.market, out: f.out, plan: f.plan, fetch: false, ...options });
}

function itemOf(plan, id) {
  return plan.items.find((item) => item.id === id);
}

test("outdated takes the upstream copy and keeps the adapter", () => {
  const f = fixture();
  installV1Skill(f);
  write(f.project, `${SKILL_DIR}/project.md`, "lintCommand: make lint\n");
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.equal(item.state, "outdated");
  assert.equal(item.baseGuessed, false);
  assert.deepEqual(item.locations, [SKILL_DIR]);
  assert.deepEqual(item.versions, { local: "1.0.0", upstream: "1.1.0", localCommit: f.v1, upstreamCommit: f.v2 });
  assert.deepEqual(item.files, [{ path: "SKILL.md", result: "upstream" }]);
  assert.equal(read(item.dir, "SKILL.md"), skillFile("1.1.0", "step one\nstep two"));
  assert.equal(read(item.dir, "workflow.md"), WORKFLOW_V1);
  assert.equal(fs.existsSync(path.join(item.dir, "project.md")), false);
  assert.equal(plan.head, f.v2);
  assert.equal(plan.ref, "HEAD");
  assert.deepEqual(plan.ids, ["skill:sample-skill"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.plan, "utf8")), plan, "the authoritative plan sits outside the work directory");
  assert.deepEqual(JSON.parse(read(f.out, "plan.json")), plan, "the work directory holds a copy for the resolve agent");
  assert.equal(Object.hasOwn(item, "checked"), false, "summary owns the checked state");
  assert.deepEqual(Object.keys(item.proposedHashes).sort(), ["SKILL.md", "workflow.md"]);
  assert.match(item.projectHashes[SKILL_DIR], /^[0-9a-f]{64}$/);
});

test("modified with upstream moved merges both sides cleanly", () => {
  const f = fixture();
  installV1Skill(f, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n" });
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.equal(item.state, "modified");
  assert.equal(plan.conflicts, 0);
  assert.deepEqual(item.files, [
    { path: "SKILL.md", result: "upstream" },
    { path: "workflow.md", result: "local" },
  ]);
  assert.equal(read(item.dir, "SKILL.md"), skillFile("1.1.0", "step one\nstep two"));
  assert.equal(read(item.dir, "workflow.md"), "flow ONE\nflow two\nflow three\n");
});

test("both sides editing different lines of one file merge into a clean file", () => {
  const f = fixture({
    changeV2: (dir) => write(dir, "skills/demo/sample-skill/workflow.md", "flow one\nflow two\nflow THREE\n"),
  });
  installV1Skill(f, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n" });
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.deepEqual(item.files, [{ path: "workflow.md", result: "clean" }]);
  assert.equal(read(item.dir, "workflow.md"), "flow ONE\nflow two\nflow THREE\n");
});

test("overlapping edits are a conflict with markers", () => {
  const f = fixture({
    changeV2: (dir) => {
      write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two"));
      write(dir, "skills/demo/sample-skill/workflow.md", "flow UPSTREAM\nflow two\nflow three\n");
    },
  });
  installV1Skill(f, SKILL_DIR, { workflow: "flow LOCAL\nflow two\nflow three\n" });
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  const conflicted = item.files.find((file) => file.result === "conflict");
  assert.equal(conflicted.path, "workflow.md");
  assert.equal(conflicted.conflictKind, "both-edited");
  assert.match(read(item.dir, "workflow.md"), /<<<<<<< local/);
  assert.match(read(item.dir, "workflow.md"), />>>>>>> upstream/);
  assert.equal(plan.conflicts, 1);
});

test("deleted upstream and edited locally is a conflict", () => {
  const f = fixture({
    changeV2: (dir) => fs.rmSync(path.join(dir, "skills/demo/sample-skill/workflow.md")),
  });
  installV1Skill(f, SKILL_DIR, { workflow: "flow LOCAL\nflow two\nflow three\n" });
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.deepEqual(item.files, [{ path: "workflow.md", result: "conflict", conflictKind: "deleted-upstream" }]);
  assert.equal(plan.conflicts, 1);
});

test("deleted locally and edited upstream is a conflict", () => {
  const f = fixture({
    changeV2: (dir) => {
      write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two"));
      write(dir, "skills/demo/sample-skill/workflow.md", "flow UPSTREAM\nflow two\nflow three\n");
    },
  });
  write(f.project, `${SKILL_DIR}/SKILL.md`, skillFile("1.0.0", "step one"));
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.deepEqual(item.files, [
    { path: "SKILL.md", result: "upstream" },
    { path: "workflow.md", result: "conflict", conflictKind: "deleted-locally" },
  ]);
});

test("a file deleted upstream and untouched locally is removed from the result", () => {
  const f = fixture({
    changeV2: (dir) => fs.rmSync(path.join(dir, "skills/demo/sample-skill/workflow.md")),
  });
  installV1Skill(f);
  const item = itemOf(run(f), "skill:sample-skill");
  assert.deepEqual(item.files, [{ path: "workflow.md", result: "upstream" }]);
  assert.equal(fs.existsSync(path.join(item.dir, "workflow.md")), false);
});

test("CRLF project copy merges like LF", () => {
  const f = fixture();
  installV1Skill(f, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n", crlf: true });
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.equal(plan.conflicts, 0);
  assert.equal(read(item.dir, "workflow.md"), "flow ONE\nflow two\nflow three\n");
  assert.equal(read(item.dir, "SKILL.md"), skillFile("1.1.0", "step one\nstep two"));
});

test("agent keeps the project model line", () => {
  const f = fixture();
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three"));
  const plan = run(f);
  const item = itemOf(plan, "agent:sample-agent");
  assert.equal(item.kind, "agent");
  assert.deepEqual(item.locations, [AGENT_FILE]);
  const merged = read(item.dir, "sample-agent.md");
  assert.match(merged, /^model: provider\/project$/m);
  assert.doesNotMatch(merged, /provider\/a/);
  assert.match(merged, /line four/);
});

test("lock sourceCommit is the base; without a lock the base is guessed", () => {
  const f = fixture();
  installV1Skill(f, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n" });
  const guessed = itemOf(run(f), "skill:sample-skill");
  assert.equal(guessed.baseGuessed, true);
  assert.equal(guessed.base, f.v1);
  write(f.project, ".agents/marketplace.lock.json", JSON.stringify({ schemaVersion: 1, "skill:sample-skill": { kind: "skill", source: "skills/demo/sample-skill", location: SKILL_DIR, sourceCommit: f.v1 } }));
  const locked = itemOf(run(f), "skill:sample-skill");
  assert.equal(locked.baseGuessed, false);
  assert.equal(locked.base, f.v1);
});

test("a lock commit the marketplace does not have falls back to the guessed base", () => {
  const f = fixture();
  installV1Skill(f, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n" });
  write(f.project, ".agents/marketplace.lock.json", JSON.stringify({ schemaVersion: 1, "skill:sample-skill": { kind: "skill", source: "skills/demo/sample-skill", location: SKILL_DIR, sourceCommit: "0".repeat(40) } }));
  const item = itemOf(run(f), "skill:sample-skill");
  assert.equal(item.baseGuessed, true);
  assert.equal(item.base, f.v1);
});

test("identical copies give one item with two locations; different copies give one item each", () => {
  const f = fixture();
  installV1Skill(f);
  installV1Skill(f, ".claude/skills/sample-skill");
  const together = run(f);
  assert.equal(together.items.filter((item) => item.name === "sample-skill").length, 1);
  assert.deepEqual(itemOf(together, "skill:sample-skill").locations, [SKILL_DIR, ".claude/skills/sample-skill"]);
  write(f.project, ".claude/skills/sample-skill/workflow.md", "flow ONE\nflow two\nflow three\n");
  const apart = run(f);
  assert.deepEqual(apart.ids.filter((id) => id.includes("sample-skill")), [`skill:sample-skill@${SKILL_DIR}`, "skill:sample-skill@.claude/skills/sample-skill"]);
  assert.deepEqual(itemOf(apart, `skill:sample-skill@${SKILL_DIR}`).locations, [SKILL_DIR]);
  assert.notEqual(itemOf(apart, `skill:sample-skill@${SKILL_DIR}`).dir, itemOf(apart, "skill:sample-skill@.claude/skills/sample-skill").dir);
});

test("unknown-base and current copies give no rows; a modified copy without a newer version gives an opt-in push row", () => {
  const f = fixture();
  write(f.project, ".agents/skills/sample-other/SKILL.md", "---\nname: sample-other\n---\ntotally different\n");
  write(f.project, AGENT_FILE, AGENT_V2);
  write(f.project, `${SKILL_DIR}/SKILL.md`, skillFile("1.1.0", "step one\nstep two\nlocal edit"));
  write(f.project, `${SKILL_DIR}/workflow.md`, WORKFLOW_V1);
  const plan = run(f);
  assert.deepEqual(plan.ids.filter((id) => id === "agent:sample-agent"), [], "a current copy is not a row");
  assert.deepEqual(plan.ids.filter((id) => id === "skill:sample-skill"), ["skill:sample-skill"]);
  const push = itemOf(plan, "skill:sample-other");
  assert.equal(push.state, "modified");
  assert.equal(push.action, "upstream");
  assert.equal(push.localChange, true);
  assert.equal(itemOf(plan, "skill:sample-skill").action, "upstream");
  assert.equal(plan.localChanges, 0, "an opt-in push row needs no resolve classification");
  assert.equal(plan.upstream, 2, "both local-edit copies are push rows once a close base is known");

  const checkout = path.join(f.root, "checkout");
  git(f.root, "clone", "-q", f.market, checkout);
  git(checkout, "checkout", "-q", f.v1);
  write(checkout, "registry.json", `{"skills":[]}\n`);
  const source = prepare({ project: checkout, marketplace: f.market, out: path.join(f.root, "out-source"), fetch: false });
  assert.deepEqual(source.items, []);
});

test("a close single-file agent keeps its base and starts checked after the resolve classification", () => {
  const f = fixture();
  write(f.project, AGENT_FILE, agentFile("provider/a", "line one\nline TWO\nline three"));
  const item = itemOf(run(f), "agent:sample-agent");
  assert.equal(item.state, "modified");
  assert.equal(item.baseGuessed, false, "a close single file gives a known base");
  assert.equal(item.versionConflict, null);
  assert.match(read(item.dir, "sample-agent.md"), /^line TWO$/m);
  assert.match(read(item.dir, "sample-agent.md"), /^line four$/m);
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [], upstream: { portable: ["line two: project wording"], adapter: [] } }));
  const row = summaryItem(f, "agent:sample-agent");
  assert.equal(row.checked, true);
  assert.equal(row.upload, true, "a modified agent with a local change is pushable");
});

test("a local agent change with no newer marketplace version is an opt-in push row and apply approves it without rewriting the copy", () => {
  const f = fixture({ changeV2: (dir) => write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two")) });
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three\nlocal note"));
  const plan = run(f);
  const item = itemOf(plan, "agent:sample-agent");
  assert.equal(item.state, "modified");
  assert.equal(item.action, "upstream");
  assert.equal(item.localChange, true);
  assert.equal(item.baseGuessed, false);
  assert.equal(plan.upstream, 1);
  assert.equal(plan.localChanges, 0, "a push row does not start the resolve step");
  const row = summaryItem(f, "agent:sample-agent");
  assert.equal(row.checked, false, "pushing is opt-in");
  assert.equal(row.upload, true);
  assert.match(row.detail, /two-PR sync/);
  assert.equal(row.detailEvaluation.ok, true, row.detailEvaluation.errors.join("; "));
  const before = read(f.project, AGENT_FILE);
  const result = applyRun(f, ["agent:sample-agent"]);
  assert.deepEqual(brief(result), { applied: [], skipped: [], upstream: [], push: ["agent:sample-agent"] });
  assert.deepEqual(result.pushArtifacts, ["sample-agent"]);
  assert.deepEqual(result.items, [{ id: "agent:sample-agent", result: "handed off to the two-PR sync", upstream: false, push: true }]);
  assert.equal(read(f.project, AGENT_FILE), before, "the local copy is not rewritten");
  assert.equal(fs.existsSync(path.join(f.project, ".agents/marketplace.lock.json")), false, "the merge writes no approval for a handoff");
});

test("a handoff clears an approval the light upstream watch could still act on", () => {
  const f = fixture({ changeV2: (dir) => write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two")) });
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three\nlocal note"));
  write(f.project, ".agents/marketplace.lock.json", JSON.stringify({
    schemaVersion: 1,
    "agent:sample-agent": { kind: "agent", source: "agents/opencode/sample-agent.md", location: AGENT_FILE, sourceCommit: f.v2, approved: "a".repeat(64) },
  }));
  run(f);
  const result = applyRun(f, ["agent:sample-agent"]);
  assert.deepEqual(result.push, ["agent:sample-agent"]);
  assert.equal(lockEntry(f, "agent:sample-agent").approved, undefined);
});

test("the merge adds the registry version line to the result even when the marketplace file lacks it", () => {
  const f = fixture({
    changeV2: (dir) => {
      write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two").replace("version: 1.1.0\n", ""));
      write(dir, "registry.json", JSON.stringify({ skills: [{ name: "sample-skill", category: "demo", version: "1.1.0" }] }));
    },
  });
  installV1Skill(f);
  const item = itemOf(run(f), "skill:sample-skill");
  assert.equal(item.versionConflict, null);
  assert.match(read(item.dir, "SKILL.md"), /^version: 1\.1\.0$/m, "the registry version line is written although HEAD omits it");
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [], upstream: { portable: [], adapter: [] } }));
  assert.equal(summaryItem(f).checked, true);
});

test("a modified copy that lacks the version line is aligned to the marketplace HEAD and checked", () => {
  const f = fixture({ changeV2: (dir) => write(dir, "agents/opencode/sample-agent.md", AGENT_V2) });
  write(f.project, `${SKILL_DIR}/SKILL.md`, "---\nname: sample-skill\ndescription: x\n---\n# Sample\nstep one\n");
  write(f.project, `${SKILL_DIR}/workflow.md`, WORKFLOW_V1);
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.equal(item.state, "modified");
  assert.equal(item.align, true);
  assert.equal(item.baseGuessed, false);
  assert.equal(item.versionConflict, null);
  assert.deepEqual(item.files, [{ path: "SKILL.md", result: "clean" }]);
  assert.equal(read(item.dir, "SKILL.md"), skillFile("1.0.0", "step one"), "the proposed copy is the marketplace HEAD");
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [], upstream: { portable: [], adapter: ["SKILL.md: version line"] } }));
  const row = summaryItem(f);
  assert.equal(row.checked, true);
  assert.match(row.detail, /Aligns to the current marketplace version/);
});

test("a missing artifact gets an install row and apply installs it", () => {
  const f = fixture();
  write(f.project, `${SKILL_DIR}/SKILL.md`, "---\nname: sample-skill\ndescription: x\nuses:\n  - sample-other\n---\n# Sample\nstep one\n");
  write(f.project, `${SKILL_DIR}/workflow.md`, WORKFLOW_V1);
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-other");
  assert.equal(item.state, "missing");
  assert.equal(item.action, "install");
  assert.deepEqual(item.locations, [".agents/skills/sample-other"]);
  assert.equal(read(item.dir, "SKILL.md"), "---\nname: sample-other\n---\nother\n");
  const row = summaryItem(f, "skill:sample-other");
  assert.equal(row.checked, true);
  assert.equal(row.detailEvaluation.ok, true, row.detailEvaluation.errors.join("; "));
  assert.match(row.detail, /^Local change: /);
  assert.match(row.detail, /\nRecommendation: /);
  assert.match(row.detail, /\nRisk: /);
  const result = applyRun(f, ["skill:sample-other"]);
  assert.deepEqual(result.applied, ["skill:sample-other"]);
  assert.equal(read(f.project, ".agents/skills/sample-other/SKILL.md"), "---\nname: sample-other\n---\nother\n");
  assert.equal(JSON.parse(read(f.project, ".agents/marketplace.lock.json"))["skill:sample-other"].sourceCommit, f.v1);
});

test("prepare writes nothing in the project or the marketplace", () => {
  const f = fixture();
  installV1Skill(f, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n" });
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three"));
  git(f.project, "init", "-q", "-b", "main");
  git(f.project, "add", ".");
  git(f.project, "commit", "-q", "-m", "init");
  const before = [git(f.project, "status", "--porcelain"), git(f.market, "status", "--porcelain"), git(f.project, "rev-parse", "HEAD"), git(f.market, "rev-parse", "HEAD")];
  const filesBefore = fs.readdirSync(f.project, { recursive: true }).sort();
  run(f);
  const after = [git(f.project, "status", "--porcelain"), git(f.market, "status", "--porcelain"), git(f.project, "rev-parse", "HEAD"), git(f.market, "rev-parse", "HEAD")];
  assert.deepEqual(after, before);
  assert.deepEqual(fs.readdirSync(f.project, { recursive: true }).sort(), filesBefore);
  assert.equal(git(f.project, "status", "--porcelain"), "");
  assert.equal(git(f.market, "status", "--porcelain"), "");
});

test("the CLI prints the plan as JSON and writes plan.json", () => {
  const f = fixture();
  installV1Skill(f);
  const result = spawnSync(process.execPath, [scriptPath, "prepare", "--project", f.project, "--marketplace", f.market, "--out", f.out, "--plan", f.plan, "--no-fetch", "--json"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.deepEqual(plan.ids, ["skill:sample-skill"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.plan, "utf8")), plan);
});

test("the CLI refuses a missing flag and an unknown command", () => {
  const missing = spawnSync(process.execPath, [scriptPath, "prepare", "--project", "x"], { encoding: "utf8" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--marketplace/);
  const unknown = spawnSync(process.execPath, [scriptPath, "frobnicate"], { encoding: "utf8" });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown command/);
});

test("agent model line stays at its line position in the front matter", () => {
  const withMiddleModel = (model, body) => `---\ndescription: a\nmodel: ${model}\nmode: primary\n---\n${body}\n`;
  const f = fixture({
    changeV2: (dir) => write(dir, "agents/opencode/sample-agent.md", withMiddleModel("provider/a", "line one\nline two\nline three\nline four")),
  });
  write(f.project, AGENT_FILE, withMiddleModel("provider/project", "line one\nline two\nline three"));
  const item = itemOf(run(f), "agent:sample-agent");
  const lines = read(item.dir, "sample-agent.md").split("\n");
  assert.equal(lines.indexOf("model: provider/project"), 2);
  assert.equal(lines[1], "description: a");
  assert.equal(lines[3], "mode: primary");
  assert.ok(lines.includes("line four"));
});

const CONFLICT_ID = "skill:sample-skill";

function conflictFixture() {
  const f = fixture({
    changeV2: (dir) => {
      write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two"));
      write(dir, "skills/demo/sample-skill/workflow.md", "flow UPSTREAM\nflow two\nflow three\n");
      write(dir, "agents/opencode/sample-agent.md", AGENT_V2);
    },
  });
  installV1Skill(f, SKILL_DIR, { workflow: "flow LOCAL\nflow two\nflow three\n" });
  return f;
}

function applyRun(f, selected) {
  return apply({ plan: f.plan, project: f.project, marketplace: f.market, selected });
}

/** The applied, skipped, upstream and handoff lists of an apply result, without its per-item report. */
function brief(result) {
  return { applied: result.applied, skipped: result.skipped, upstream: result.upstream, push: result.push };
}

function lockEntry(f, id = "skill:sample-skill") {
  return JSON.parse(read(f.project, ".agents/marketplace.lock.json"))[id];
}

function snapshot(root) {
  return fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
    const full = path.join(entry.parentPath, entry.name);
    return `${path.relative(root, full)}\0${fs.readFileSync(full, "utf8")}`;
  }).sort();
}

test("apply writes only selected items, to every location, adapter untouched", () => {
  const f = fixture();
  installV1Skill(f);
  installV1Skill(f, ".claude/skills/sample-skill");
  write(f.project, `${SKILL_DIR}/project.md`, "lintCommand: make lint\n");
  write(f.project, `${SKILL_DIR}/notes.local.md`, "mine\n");
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three"));
  const plan = run(f);
  const agentBefore = read(f.project, AGENT_FILE);
  const result = applyRun(f, ["skill:sample-skill"]);
  assert.deepEqual(brief(result), { applied: ["skill:sample-skill"], skipped: ["agent:sample-agent"], upstream: [], push: [] });
  assert.deepEqual(result.items, [
    { id: "agent:sample-agent", result: "not selected", upstream: false },
    { id: "skill:sample-skill", result: "written", upstream: false },
  ]);
  for (const dir of [SKILL_DIR, ".claude/skills/sample-skill"]) {
    assert.equal(read(f.project, `${dir}/SKILL.md`), skillFile("1.1.0", "step one\nstep two"));
  }
  assert.equal(read(f.project, `${SKILL_DIR}/project.md`), "lintCommand: make lint\n");
  assert.equal(read(f.project, `${SKILL_DIR}/notes.local.md`), "mine\n");
  assert.equal(fs.existsSync(path.join(f.project, ".claude/skills/sample-skill/project.md")), false);
  assert.equal(read(f.project, AGENT_FILE), agentBefore);
  assert.equal(plan.ids.length, 2);
});

test("apply keeps the agent model line and removes files the merge removed", () => {
  const f = fixture({
    changeV2: (dir) => {
      fs.rmSync(path.join(dir, "skills/demo/sample-skill/workflow.md"));
      write(dir, "agents/opencode/sample-agent.md", AGENT_V2);
    },
  });
  installV1Skill(f);
  write(f.project, `${SKILL_DIR}/project.md`, "adapter\n");
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three"));
  run(f);
  const result = applyRun(f, ["agent:sample-agent", "skill:sample-skill"]);
  assert.deepEqual(result.applied, ["agent:sample-agent", "skill:sample-skill"]);
  assert.equal(read(f.project, AGENT_FILE), agentFile("provider/project", "line one\nline two\nline three\nline four"));
  assert.equal(fs.existsSync(path.join(f.project, SKILL_DIR, "workflow.md")), false);
  assert.equal(read(f.project, `${SKILL_DIR}/project.md`), "adapter\n");
});

test("apply refuses an item whose dir still holds conflict markers", () => {
  const f = conflictFixture();
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three"));
  run(f);
  const before = snapshot(f.project);
  assert.throws(() => applyRun(f, ["agent:sample-agent", CONFLICT_ID]), /Conflict markers remain/);
  assert.deepEqual(snapshot(f.project), before);
  assert.equal(fs.existsSync(path.join(f.project, ".agents/marketplace.lock.json")), false);
});

test("apply accepts an item whose conflict was resolved, and ignores resolution.json", () => {
  const f = conflictFixture();
  const plan = run(f);
  const item = itemOf(plan, CONFLICT_ID);
  write(item.dir, "workflow.md", "flow RESOLVED\nflow two\nflow three\n");
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [{ file: "workflow.md", reason: "merged", sure: true }] }));
  const result = applyRun(f, [CONFLICT_ID]);
  assert.deepEqual(result.applied, [CONFLICT_ID]);
  assert.equal(read(f.project, `${SKILL_DIR}/workflow.md`), "flow RESOLVED\nflow two\nflow three\n");
  assert.equal(fs.existsSync(path.join(f.project, SKILL_DIR, "resolution.json")), false);
  assert.deepEqual(result.upstream, []);
  assert.deepEqual(result.push, [CONFLICT_ID]);
  assert.equal(fs.existsSync(path.join(f.project, ".agents/marketplace.lock.json")), false, "a handoff records no approval");
});

test("apply records the new base and the approved hash for an outdated copy", () => {
  const f = fixture();
  installV1Skill(f);
  write(f.project, `${SKILL_DIR}/project.md`, "adapter\n");
  run(f);
  const result = applyRun(f, [CONFLICT_ID]);
  assert.deepEqual(result.upstream, []);
  const entry = lockEntry(f);
  assert.equal(entry.sourceCommit, f.v2);
  assert.equal(entry.version, "1.1.0");
  assert.equal(entry.location, SKILL_DIR);
  assert.match(entry.approved, /^[0-9a-f]{64}$/);
  const report = lockStatus(f.project, f.market);
  assert.equal(report.changed.length, 0);
});

test("apply of an outdated copy leaves nothing to send upstream", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const result = applyRun(f, [CONFLICT_ID]);
  assert.deepEqual(brief(result), { applied: [CONFLICT_ID], skipped: [], upstream: [], push: [] });
  assert.equal(lockEntry(f).sourceCommit, f.v2);
  assert.deepEqual(lockStatus(f.project, f.market).changed, []);
});

test("apply with none writes nothing", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const before = snapshot(f.project);
  assert.deepEqual(brief(applyRun(f, [])), { applied: [], skipped: [CONFLICT_ID], upstream: [], push: [] });
  assert.deepEqual(snapshot(f.project), before);
});

test("apply twice with the same answer writes and records nothing new", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  assert.deepEqual(applyRun(f, [CONFLICT_ID]).applied, [CONFLICT_ID]);
  const before = snapshot(f.project);
  const again = applyRun(f, [CONFLICT_ID]);
  assert.deepEqual(brief(again), { applied: [], skipped: [CONFLICT_ID], upstream: [], push: [] });
  assert.deepEqual(again.items, [{ id: CONFLICT_ID, result: "already applied", upstream: false }]);
  assert.deepEqual(snapshot(f.project), before);
});

test("apply refuses an unknown id and writes nothing", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const before = snapshot(f.project);
  assert.throws(() => applyRun(f, [CONFLICT_ID, "skill:other"]), /Not in the plan/);
  assert.deepEqual(snapshot(f.project), before);
});

test("apply refuses a plan whose item leaves the project or the work directory", () => {
  const f = fixture();
  installV1Skill(f);
  const plan = run(f);
  const planPath = f.plan;
  const tampered = structuredClone(plan);
  tampered.items[0].locations = ["../outside/sample-skill"];
  fs.writeFileSync(planPath, JSON.stringify(tampered));
  assert.throws(() => applyRun(f, [CONFLICT_ID]), /location/);
  const moved = structuredClone(plan);
  moved.items[0].dir = path.join(f.root, "elsewhere");
  fs.writeFileSync(planPath, JSON.stringify(moved));
  assert.throws(() => applyRun(f, [CONFLICT_ID]), /work directory/);
  const renamed = structuredClone(plan);
  renamed.items[0].id = `${CONFLICT_ID}-other`;
  renamed.ids = [renamed.items[0].id];
  fs.writeFileSync(planPath, JSON.stringify(renamed));
  assert.throws(() => applyRun(f, [renamed.items[0].id]), /invalid item/, "the id must be exactly kind:name, or kind:name@location");
});

test("the CLI applies the selected ids and none", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const cli = (selected) => spawnSync(process.execPath, [scriptPath, "apply", "--plan", f.plan, "--project", f.project, "--marketplace", f.market, "--selected", selected, "--json"], { encoding: "utf8" });
  const none = cli("none");
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(brief(JSON.parse(none.stdout)), { applied: [], skipped: [CONFLICT_ID], upstream: [], push: [] });
  const some = cli(CONFLICT_ID);
  assert.equal(some.status, 0, some.stderr);
  assert.deepEqual(JSON.parse(some.stdout).applied, [CONFLICT_ID]);
  assert.equal(cli("").status, 1);
});

function deletedUpstreamFixture() {
  const f = fixture({ changeV2: (dir) => fs.rmSync(path.join(dir, "skills/demo/sample-skill/workflow.md")) });
  installV1Skill(f, SKILL_DIR, { workflow: "flow LOCAL\nflow two\nflow three\n" });
  return f;
}

test("apply refuses a deleted-upstream conflict without resolution.json", () => {
  const f = deletedUpstreamFixture();
  run(f);
  const before = snapshot(f.project);
  assert.throws(() => applyRun(f, [CONFLICT_ID]), /resolution/);
  assert.deepEqual(snapshot(f.project), before);
});

test("apply takes a deleted-upstream conflict that resolution.json covers", () => {
  const f = deletedUpstreamFixture();
  const item = itemOf(run(f), CONFLICT_ID);
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [{ file: "workflow.md", reason: "keep the local flow", sure: true }] }));
  assert.deepEqual(applyRun(f, [CONFLICT_ID]).applied, [CONFLICT_ID]);
  assert.equal(read(f.project, `${SKILL_DIR}/workflow.md`), "flow LOCAL\nflow two\nflow three\n");
});

test("apply refuses when resolution.json misses a conflicted file", () => {
  const f = deletedUpstreamFixture();
  const item = itemOf(run(f), CONFLICT_ID);
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [{ file: "other.md", reason: "x", sure: true }] }));
  const before = snapshot(f.project);
  assert.throws(() => applyRun(f, [CONFLICT_ID]), /resolution/);
  assert.deepEqual(snapshot(f.project), before);
});

function lockAtV1(f) {
  write(f.project, ".agents/marketplace.lock.json", JSON.stringify({ schemaVersion: 1, "skill:sample-skill": { kind: "skill", source: "skills/demo/sample-skill", location: SKILL_DIR, sourceCommit: f.v1 } }));
}

function summaryItem(f, id = CONFLICT_ID) {
  return summary({ plan: f.plan }).items.find((item) => item.id === id);
}

test("prepare records the work directory and the count of modified items", () => {
  const f = conflictFixture();
  write(f.project, AGENT_FILE, AGENT_V1);
  const plan = run(f);
  assert.equal(plan.out, path.resolve(f.out));
  assert.equal(plan.modified, 1);
});

test("summary of an outdated item: versions, clean files, nothing upstream, checked", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const result = summary({ plan: f.plan });
  assert.deepEqual(result.ids, [CONFLICT_ID]);
  const [item] = result.items;
  assert.deepEqual(Object.keys(item).sort(), ["checked", "detail", "detailEvaluation", "id", "label"]);
  assert.equal(item.id, CONFLICT_ID);
  assert.equal(item.label, "skill sample-skill (outdated) 1.0.0 -> 1.1.0");
  assert.match(item.detail, /Merged cleanly: SKILL\.md \(upstream\)/);
  assert.match(item.detail, /Upstream: nothing to send/);
  assert.match(item.detail, /^Local change: /);
  assert.match(item.detail, /\nRemote change: /);
  assert.match(item.detail, /\nDifferences: /);
  assert.match(item.detail, /\nRecommendation: /);
  assert.match(item.detail, /\nRisk: /);
  assert.equal(item.detailEvaluation.ok, true, item.detailEvaluation.errors.join("; "));
  assert.equal(item.checked, true);
});

test("summary of a resolved conflict shows the reason, the resolution diff and the upstream part", () => {
  const f = conflictFixture();
  lockAtV1(f);
  const item = itemOf(run(f), CONFLICT_ID);
  write(item.dir, "workflow.md", "flow RESOLVED\nflow two\nflow three\n");
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [{ file: "workflow.md", reason: "keeps the local wording on the upstream line", sure: true }], upstream: { portable: ["workflow.md: clearer first step"], adapter: [] } }));
  const row = summaryItem(f);
  assert.equal(row.label, "skill sample-skill (modified) 1.0.0 -> 1.1.0");
  assert.match(row.detail, /Merged cleanly: SKILL\.md \(upstream\)/);
  assert.match(row.detail, /Conflict in workflow\.md \(both-edited\)/);
  assert.match(row.detail, /keeps the local wording on the upstream line/);
  assert.match(row.detail, /^\s*-flow LOCAL$/m);
  assert.match(row.detail, /^\s*\+flow RESOLVED$/m);
  assert.match(row.detail, /Upstream part: workflow\.md: clearer first step/);
  assert.equal(row.detailEvaluation.ok, true, row.detailEvaluation.errors.join("; "));
  assert.equal(row.checked, false, "the copy kept the version of its base while its content changed");
  assert.deepEqual(row.detail.split("\n").filter((line) => /apply refuses|unsure|not classified|Base guessed/.test(line)), [], "the version conflict is the only reason left");
  assert.match(row.detail, /^\s*Version conflict: same version 1\.0\.0, different content$/m);
});

test("summary unchecks an unsure hunk, a missing resolution and a guessed base", () => {
  const f = conflictFixture();
  lockAtV1(f);
  const item = itemOf(run(f), CONFLICT_ID);
  const missing = summaryItem(f);
  assert.equal(missing.checked, false);
  assert.match(missing.detail, /conflict markers remain/);
  write(item.dir, "workflow.md", "flow RESOLVED\nflow two\nflow three\n");
  assert.match(summaryItem(f).detail, /no resolution yet/);
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [{ file: "workflow.md", reason: "picked upstream, local intent unclear", sure: false }], upstream: { portable: [], adapter: ["workflow.md: project wording"] } }));
  const unsure = summaryItem(f);
  assert.equal(unsure.checked, false);
  assert.match(unsure.detail, /picked upstream, local intent unclear \(unsure\)/);
  assert.match(unsure.detail, /Stays in the project: workflow\.md: project wording/);
  assert.match(unsure.detail, /Upstream: nothing portable/);

  const guessed = fixture();
  installV1Skill(guessed, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n" });
  run(guessed);
  const row = summaryItem(guessed);
  assert.equal(row.checked, false);
  assert.match(row.detail, /Base guessed/);
  assert.match(row.detail, /Upstream: not classified yet/);
});

test("the CLI prints the summary", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const result = spawnSync(process.execPath, [scriptPath, "summary", "--plan", f.plan, "--json"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), summary({ plan: f.plan }));
});

test("the summary reports detailOk and the evaluate command checks every detail", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const result = summary({ plan: f.plan });
  assert.equal(result.detailOk, true);
  assert.equal(Object.hasOwn(result, "detailErrors"), false);
  const cli = spawnSync(process.execPath, [scriptPath, "evaluate", "--plan", f.plan, "--json"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  const report = JSON.parse(cli.stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.items.map((item) => item.id), [CONFLICT_ID]);
});

test("summary unchecks a modified item whose local change is not classified for upstream", () => {
  const f = fixture();
  installV1Skill(f, SKILL_DIR, { workflow: "flow ONE\nflow two\nflow three\n" });
  lockAtV1(f);
  const item = itemOf(run(f), CONFLICT_ID);
  assert.equal(item.baseGuessed, false);
  const unclassified = summaryItem(f);
  assert.equal(unclassified.checked, false);
  assert.match(unclassified.detail, /Upstream: not classified yet/);
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [], upstream: { portable: ["workflow.md: clearer first step"], adapter: [] } }));
  const classified = summaryItem(f);
  assert.doesNotMatch(classified.detail, /not classified/);
  assert.match(classified.detail, /^\s*Version conflict: same version 1\.0\.0/m, "what keeps it unchecked now is only the version kept from its base");
});

test("prepare writes the base, local and upstream side of each item into the work directory", () => {
  const f = conflictFixture();
  const item = itemOf(run(f), CONFLICT_ID);
  assert.equal(item.sides, path.join(path.resolve(f.out), "sides", path.basename(item.dir)));
  assert.equal(read(item.sides, "base/workflow.md"), WORKFLOW_V1);
  assert.equal(read(item.sides, "local/workflow.md"), "flow LOCAL\nflow two\nflow three\n");
  assert.equal(read(item.sides, "upstream/workflow.md"), "flow UPSTREAM\nflow two\nflow three\n");
  assert.equal(fs.existsSync(path.join(item.dir, "base")), false, "the sides stay out of the proposed copy");
  assert.deepEqual(applyRun(f, []).applied, []);
});

test("apply refuses, writing nothing, when a selected copy changed in the project after prepare", () => {
  const f = fixture();
  installV1Skill(f);
  write(f.project, AGENT_FILE, agentFile("provider/project", "line one\nline two\nline three"));
  run(f);
  write(f.project, `${SKILL_DIR}/workflow.md`, "flow one\nflow two\nflow three\nan edit after prepare\n");
  const before = snapshot(f.project);
  assert.throws(() => applyRun(f, ["agent:sample-agent", CONFLICT_ID]), (error) => /changed in the project after prepare/.test(error.message) && error.message.includes(CONFLICT_ID) && !error.message.includes("agent:sample-agent"));
  assert.deepEqual(snapshot(f.project), before, "nothing is written, not even the unchanged agent");
  assert.equal(fs.existsSync(path.join(f.project, ".agents/marketplace.lock.json")), false);
});

test("an adapter edit after prepare does not stop apply", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  write(f.project, `${SKILL_DIR}/project.md`, "lintCommand: make lint\n");
  assert.deepEqual(applyRun(f, [CONFLICT_ID]).applied, [CONFLICT_ID]);
});

test("apply and summary read the plan outside the work directory; the copy in the work directory changes nothing", () => {
  const f = fixture();
  installV1Skill(f);
  const plan = run(f);
  const copy = structuredClone(plan);
  copy.project = path.join(f.root, "elsewhere");
  copy.items[0].locations = ["../outside/sample-skill"];
  fs.writeFileSync(path.join(f.out, "plan.json"), JSON.stringify(copy));
  assert.equal(summaryItem(f).checked, true);
  assert.deepEqual(applyRun(f, [CONFLICT_ID]).applied, [CONFLICT_ID]);
  assert.equal(read(f.project, `${SKILL_DIR}/SKILL.md`), skillFile("1.1.0", "step one\nstep two"));
});

test("prepare refuses a plan file inside the work directory", () => {
  const f = fixture();
  installV1Skill(f);
  assert.throws(() => run(f, { plan: path.join(f.out, "plan.json") }), /outside the work directory/);
});

test("apply takes the project from its own input and refuses a plan prepared for another project", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const other = path.join(f.root, "other-app");
  fs.mkdirSync(other);
  assert.throws(() => apply({ plan: f.plan, project: other, marketplace: f.market, selected: [CONFLICT_ID] }), /another project/);
  assert.throws(() => apply({ plan: f.plan, project: f.project, marketplace: other, selected: [CONFLICT_ID] }), /another marketplace/);
});

test("a changed non-conflicted proposed file is refused by apply and shown unchecked by summary", () => {
  const f = conflictFixture();
  lockAtV1(f);
  const item = itemOf(run(f), CONFLICT_ID);
  write(item.dir, "workflow.md", "flow RESOLVED\nflow two\nflow three\n");
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [{ file: "workflow.md", reason: "merged", sure: true }], upstream: { portable: [], adapter: [] } }));
  assert.doesNotMatch(summaryItem(f).detail, /Changed outside the conflicts/, "the conflicted file may change: that is the agent's job");
  write(item.dir, "SKILL.md", skillFile("1.1.0", "step one\nstep two\nslipped in"));
  const row = summaryItem(f);
  assert.equal(row.checked, false);
  assert.match(row.detail, /Changed outside the conflicts: SKILL\.md/);
  const before = snapshot(f.project);
  assert.throws(() => applyRun(f, [CONFLICT_ID]), /changed outside the conflicts: SKILL\.md/);
  assert.deepEqual(snapshot(f.project), before);
});

test("a file not in the plan is refused by apply and shown unchecked by summary", () => {
  const f = fixture();
  installV1Skill(f);
  const item = itemOf(run(f), CONFLICT_ID);
  write(item.dir, "extra.md", "added by someone\n");
  const row = summaryItem(f);
  assert.equal(row.checked, false);
  assert.match(row.detail, /Not in the plan: extra\.md/);
  assert.throws(() => applyRun(f, [CONFLICT_ID]), /not in the plan: extra\.md/);
  fs.rmSync(path.join(item.dir, "extra.md"));
  fs.rmSync(path.join(item.dir, "workflow.md"));
  assert.match(summaryItem(f).detail, /Changed outside the conflicts: workflow\.md/, "a removed proposed file counts as changed");
});

test("the conflict markers of a diff3 merge are found too", () => {
  const f = conflictFixture();
  const item = itemOf(run(f), CONFLICT_ID);
  write(item.dir, "resolution.json", JSON.stringify({ hunks: [{ file: "workflow.md", reason: "x", sure: true }] }));
  for (const marker of ["||||||| base", "=======", "<<<<<<< local", ">>>>>>> upstream"]) {
    write(item.dir, "workflow.md", `flow RESOLVED\n${marker}\nflow three\n`);
    assert.throws(() => applyRun(f, [CONFLICT_ID]), /Conflict markers remain/, marker);
  }
});

test("apply writes only changed files, keeps CRLF line endings and the executable bit; new files get LF", () => {
  const f = fixture({
    changeV2: (dir) => {
      write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.1.0", "step one\nstep two"));
      write(dir, "skills/demo/sample-skill/new.md", "new file\n");
    },
  });
  installV1Skill(f, SKILL_DIR, { crlf: true });
  const workflowFile = path.join(f.project, SKILL_DIR, "workflow.md");
  const skillPath = path.join(f.project, SKILL_DIR, "SKILL.md");
  fs.chmodSync(skillPath, 0o755);
  const old = new Date(2020, 0, 1);
  fs.utimesSync(workflowFile, old, old);
  run(f);
  assert.deepEqual(applyRun(f, [CONFLICT_ID]).applied, [CONFLICT_ID]);
  assert.equal(read(f.project, `${SKILL_DIR}/SKILL.md`), skillFile("1.1.0", "step one\nstep two").replace(/\n/g, "\r\n"));
  assert.equal(read(f.project, `${SKILL_DIR}/new.md`), "new file\n");
  assert.equal(fs.statSync(workflowFile).mtime.getTime(), old.getTime(), "an unchanged file is not written");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(skillPath).mode & 0o777, 0o755);
  }
});

const SOURCE_SKILL = "skills/demo/sample-skill";
const LEAK_TERM = "zebrafinch";
const SOURCE_WORKFLOW = "factory/workflows/sample-flow.yaml";
const WORKFLOWS_LOCK = "factory/workflows.lock.json";
const sampleFlow = (version, note) => `name: sample-flow\nversion: ${version}\ndescription: "${note}"\n`;

/**
 * A marketplace source checkout: a bare `remote`, a `checkout` clone of it on main, and an `other` clone that pushes new
 * remote commits. The sanitize gate reads `terms` (one made-up leak term) and nothing from the real home.
 */
function sourceFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-source-test-"));
  const seed = path.join(root, "seed");
  write(seed, "registry.json", `{"skills":[]}\n`);
  write(seed, "README.md", "readme\n");
  write(seed, `${SOURCE_SKILL}/SKILL.md`, skillFile("1.0.0", "step one"));
  write(seed, `${SOURCE_SKILL}/workflow.md`, WORKFLOW_V1);
  write(seed, "skills/demo/sample-other/SKILL.md", "---\nname: sample-other\n---\nother\n");
  write(seed, "agents/opencode/sample-agent.md", AGENT_V1);
  write(seed, SOURCE_WORKFLOW, sampleFlow("0.1.0", "first"));
  write(seed, WORKFLOWS_LOCK, `{"sample-flow":{"commit":"x","files":{}}}\n`);
  git(root, "init", "-q", "-b", "main", seed);
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "v1");
  const remote = path.join(root, "remote.git");
  git(root, "clone", "-q", "--bare", seed, remote);
  const clone = (name) => {
    const dir = path.join(root, name);
    git(root, "clone", "-q", remote, dir);
    for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]]) {
      git(dir, "config", key, value);
    }
    return dir;
  };
  const terms = path.join(root, "terms.json");
  fs.writeFileSync(terms, JSON.stringify({ leakTerms: [LEAK_TERM] }));
  return { root, remote, checkout: clone("checkout"), other: clone("other"), out: path.join(root, "out"), plan: path.join(root, "out.plan.json"), terms };
}

/** Pushes one commit that writes `files` from the other clone; returns its commit. */
function pushRemote(s, files, message = "remote change") {
  for (const [file, text] of Object.entries(files)) {
    write(s.other, file, text);
  }
  git(s.other, "add", "-A");
  git(s.other, "commit", "-q", "-m", message);
  git(s.other, "push", "-q", "origin", "main");
  return git(s.other, "rev-parse", "HEAD");
}

function sourcePrepare(s) {
  return prepare({ project: s.checkout, marketplace: s.checkout, out: s.out, plan: s.plan });
}

/** A gh that records its calls and prints a PR URL. */
function fakeGh() {
  const calls = [];
  const gh = (args, options) => {
    calls.push({ args, cwd: options.cwd });
    return { status: 0, stdout: "https://example.invalid/pull/1\n", stderr: "" };
  };
  return { calls, gh };
}

function sourceApply(s, selected, gh = fakeGh().gh) {
  return apply({ plan: s.plan, project: s.checkout, marketplace: s.checkout, selected, gh, termsFile: s.terms });
}

function sourceRow(s, id) {
  return summary({ plan: s.plan }).items.find((item) => item.id === id);
}

function checkoutState(s) {
  return { branch: git(s.checkout, "symbolic-ref", "--short", "HEAD"), head: git(s.checkout, "rev-parse", "HEAD"), status: git(s.checkout, "status", "--porcelain"), files: snapshot(path.join(s.checkout, "skills")) };
}

function remoteBranches(s) {
  return git(s.remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean).sort();
}

function worktreeCount(s) {
  return git(s.checkout, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length;
}

test("source checkout behind its remote and clean: the pull row is checked and apply fast-forwards", () => {
  const s = sourceFixture();
  const remoteHead = pushRemote(s, { [`${SOURCE_SKILL}/SKILL.md`]: skillFile("1.1.0", "step one\nstep two") });
  const before = git(s.checkout, "rev-parse", "HEAD");
  const plan = sourcePrepare(s);
  assert.deepEqual(plan.ids, ["pull"]);
  assert.equal(plan.modified, 0, "a source row needs no resolve step");
  assert.equal(plan.conflicts, 0);
  assert.equal(git(s.checkout, "rev-parse", "HEAD"), before, "prepare does not pull");
  const row = sourceRow(s, "pull");
  assert.equal(row.label, "Pull 1 commit from origin/main (fast-forward)");
  assert.match(row.detail, /remote change/);
  assert.equal(row.checked, true);
  const result = sourceApply(s, ["pull"]);
  assert.equal(git(s.checkout, "rev-parse", "HEAD"), remoteHead);
  assert.equal(git(s.checkout, "status", "--porcelain"), "");
  assert.equal(git(s.checkout, "symbolic-ref", "--short", "HEAD"), "main");
  assert.deepEqual(result.items, [{ id: "pull", result: "pulled 1 commit", upstream: false }]);
});

test("source checkout behind with an uncommitted change: the pull row is unchecked and apply refuses", () => {
  const s = sourceFixture();
  pushRemote(s, { [`${SOURCE_SKILL}/SKILL.md`]: skillFile("1.1.0", "step one\nstep two") });
  write(s.checkout, "README.md", "readme edited here\n");
  sourcePrepare(s);
  const row = sourceRow(s, "pull");
  assert.equal(row.checked, false);
  assert.match(row.detail, /uncommitted changes: README\.md/);
  const before = checkoutState(s);
  assert.throws(() => sourceApply(s, ["pull"]), /Nothing was written\. pull: .*uncommitted changes/);
  assert.deepEqual(checkoutState(s), before);
  assert.equal(read(s.checkout, "README.md"), "readme edited here\n");
});

test("source checkout with a commit not on the remote: the pull row is unchecked and apply refuses", () => {
  const s = sourceFixture();
  pushRemote(s, { [`${SOURCE_SKILL}/SKILL.md`]: skillFile("1.1.0", "step one\nstep two") });
  write(s.checkout, "README.md", "a local commit\n");
  git(s.checkout, "commit", "-q", "-am", "local");
  sourcePrepare(s);
  const row = sourceRow(s, "pull");
  assert.equal(row.checked, false);
  assert.match(row.detail, /1 commit that is not on origin\/main/);
  const before = checkoutState(s);
  assert.throws(() => sourceApply(s, ["pull"]), /not on origin\/main/);
  assert.deepEqual(checkoutState(s), before);
});

test("a modified source skill becomes a draft PR branch with only its files; the checkout stays as it was", () => {
  const s = sourceFixture();
  const remoteMain = git(s.remote, "rev-parse", "main");
  write(s.checkout, `${SOURCE_SKILL}/SKILL.md`, skillFile("1.0.1", "step one\nstep local"));
  write(s.checkout, "README.md", "an unrelated edit\n");
  const plan = sourcePrepare(s);
  const id = "publish:skill:sample-skill";
  assert.deepEqual(plan.ids, [id]);
  const item = itemOf(plan, id);
  assert.match(item.branch, /^feature\/upstream-skill-sample-skill-[0-9a-f]{8}$/);
  const row = sourceRow(s, id);
  assert.equal(row.checked, true);
  assert.match(row.label, /skill sample-skill \(modified\): draft PR/);
  assert.match(row.detail, /skills\/demo\/sample-skill\/SKILL\.md \(modified\)/);
  assert.match(row.detail, /\+step local/);
  const before = checkoutState(s);
  const { calls, gh } = fakeGh();
  const result = sourceApply(s, [id], gh);
  assert.deepEqual(result.items, [{ id, result: "draft PR opened", upstream: false, branch: item.branch, url: "https://example.invalid/pull/1" }]);
  assert.deepEqual(remoteBranches(s), [item.branch, "main"].sort());
  assert.equal(git(s.remote, "diff", "--name-only", "main", item.branch), `${SOURCE_SKILL}/SKILL.md`);
  assert.equal(git(s.remote, "show", `${item.branch}:${SOURCE_SKILL}/SKILL.md`), skillFile("1.0.1", "step one\nstep local").trim());
  assert.deepEqual(checkoutState(s), before, "the person's branch and working tree are left as they were");
  assert.equal(worktreeCount(s), 1, "the temporary worktree is gone");
  assert.equal(calls.length, 1);
  const args = calls[0].args;
  assert.deepEqual(args.slice(0, 3), ["pr", "create", "--draft"]);
  assert.equal(args[args.indexOf("--head") + 1], item.branch);
  assert.equal(args[args.indexOf("--base") + 1], "main");
  for (const forbidden of ["merge", "ready", "--reviewer"]) {
    assert.equal(args.includes(forbidden), false, forbidden);
  }
});

test("a local-only source agent becomes a draft PR too", () => {
  const s = sourceFixture();
  write(s.checkout, "agents/opencode/sample-new.md", agentFile("provider/a", "new agent"));
  const plan = sourcePrepare(s);
  assert.deepEqual(plan.ids, ["publish:agent:sample-new"]);
  const result = sourceApply(s, ["publish:agent:sample-new"]);
  assert.equal(result.items[0].result, "draft PR opened");
  assert.equal(git(s.remote, "diff", "--name-only", "main", itemOf(plan, "publish:agent:sample-new").branch), "agents/opencode/sample-new.md");
});

test("the sanitize gate blocks a source change holding a leak term: nothing is pushed and no PR is opened", () => {
  const s = sourceFixture();
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, `flow one\nflow two\ncopied from ${LEAK_TERM}\n`);
  sourcePrepare(s);
  const id = "publish:skill:sample-skill";
  const before = checkoutState(s);
  const { calls, gh } = fakeGh();
  const result = sourceApply(s, [id], gh);
  assert.equal(result.items[0].result, "blocked");
  assert.match(result.items[0].reason, /sanitize gate: staged:skills\/demo\/sample-skill\/workflow\.md:3 #1/);
  assert.equal(JSON.stringify(result).includes(LEAK_TERM), false, "the report names the hit by label, never by value");
  assert.deepEqual(remoteBranches(s), ["main"]);
  assert.deepEqual(calls, []);
  assert.deepEqual(checkoutState(s), before);
  assert.equal(worktreeCount(s), 1);
});

test("the sanitize gate fails closed without configured terms", () => {
  const s = sourceFixture();
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "flow ONE\nflow two\nflow three\n");
  sourcePrepare(s);
  fs.writeFileSync(s.terms, JSON.stringify({ leakTerms: [] }));
  const previous = process.env.FACTORY_LEAK_TERMS;
  delete process.env.FACTORY_LEAK_TERMS;
  try {
    const result = sourceApply(s, ["publish:skill:sample-skill"]);
    assert.equal(result.items[0].result, "blocked");
    assert.match(result.items[0].reason, /E_NO_TERMS/);
  } finally {
    if (previous !== undefined) {
      process.env.FACTORY_LEAK_TERMS = previous;
    }
  }
  assert.deepEqual(remoteBranches(s), ["main"]);
});

test("a source change of a skill the remote also changed is unchecked and refused: newer remote text is never replaced", () => {
  const s = sourceFixture();
  pushRemote(s, { [`${SOURCE_SKILL}/SKILL.md`]: skillFile("1.1.0", "step one\nstep two") });
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "flow ONE\nflow two\nflow three\n");
  sourcePrepare(s);
  const id = "publish:skill:sample-skill";
  const row = sourceRow(s, id);
  assert.equal(row.checked, false);
  assert.match(row.detail, /origin\/main changed this skill after the checkout's commit/);
  assert.throws(() => sourceApply(s, [id]), /Nothing was written\. publish:skill:sample-skill: origin\/main changed/);
  assert.deepEqual(remoteBranches(s), ["main"]);
});

test("apply refuses source rows whose checkout changed after prepare, before any action", () => {
  const s = sourceFixture();
  pushRemote(s, { "README.md": "remote readme\n" });
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "flow ONE\nflow two\nflow three\n");
  git(s.checkout, "commit", "-q", "-am", "local skill change");
  sourcePrepare(s);
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "flow ONE\nflow two\nflow three\nedited after prepare\n");
  const row = sourceRow(s, "publish:skill:sample-skill");
  assert.equal(row.checked, false);
  assert.match(row.detail, /changed after prepare/);
  const { calls, gh } = fakeGh();
  assert.throws(() => sourceApply(s, ["publish:skill:sample-skill"], gh), /publish:skill:sample-skill: The checkout copy changed after prepare/);
  assert.deepEqual(calls, []);
  assert.deepEqual(remoteBranches(s), ["main"]);

  const t = sourceFixture();
  pushRemote(t, { "README.md": "remote readme\n" });
  sourcePrepare(t);
  write(t.checkout, "notes.md", "new\n");
  git(t.checkout, "add", "notes.md");
  git(t.checkout, "commit", "-q", "-m", "after prepare");
  const head = git(t.checkout, "rev-parse", "HEAD");
  assert.throws(() => sourceApply(t, ["pull"]), /pull: The checkout moved after prepare/);
  assert.equal(git(t.checkout, "rev-parse", "HEAD"), head);
});

test("a source checkout in sync with its remote gives no rows", () => {
  const s = sourceFixture();
  const plan = sourcePrepare(s);
  assert.deepEqual(plan.ids, []);
  assert.deepEqual(summary({ plan: s.plan }).items, []);
});

test("an untracked file the pull would overwrite unchecks the pull row and apply refuses it, naming the file", () => {
  const s = sourceFixture();
  pushRemote(s, { "notes.md": "from the remote\n" });
  write(s.checkout, "notes.md", "untracked here\n");
  sourcePrepare(s);
  const row = sourceRow(s, "pull");
  assert.equal(row.checked, false);
  assert.match(row.detail, /untracked files the pull would overwrite: notes\.md/);
  const head = git(s.checkout, "rev-parse", "HEAD");
  assert.throws(() => sourceApply(s, ["pull"]), /Nothing was written\. pull: .*untracked files the pull would overwrite: notes\.md/);
  assert.equal(git(s.checkout, "rev-parse", "HEAD"), head);
  assert.equal(read(s.checkout, "notes.md"), "untracked here\n");
});

test("a publish leaves the other worktrees of the repository alone, even a prunable one", () => {
  const s = sourceFixture();
  const parked = path.join(s.root, "parked");
  git(s.checkout, "worktree", "add", "-q", "--detach", parked);
  fs.rmSync(parked, { recursive: true, force: true });
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "flow ONE\nflow two\nflow three\n");
  sourcePrepare(s);
  assert.equal(sourceApply(s, ["publish:skill:sample-skill"]).items[0].result, "draft PR opened");
  assert.equal(worktreeCount(s), 2, "the prunable worktree is still registered: apply never prunes the person's worktrees");
});

test("apply refuses a plan whose source item holds an unsafe ref or a location of another artifact", () => {
  const s = sourceFixture();
  pushRemote(s, { "README.md": "remote readme\n" });
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "flow ONE\nflow two\nflow three\n");
  git(s.checkout, "commit", "-q", "-am", "local skill change");
  const plan = sourcePrepare(s);
  const tampered = [
    (copy) => (itemOf(copy, "publish:skill:sample-skill").baseBranch = "--upload-pack=x"),
    (copy) => (itemOf(copy, "publish:skill:sample-skill").remoteRef = "origin/main..x"),
    (copy) => (itemOf(copy, "publish:skill:sample-skill").location = "skills/demo/sample-other"),
    (copy) => (itemOf(copy, "pull").remoteRef = "-x"),
    (copy) => (itemOf(copy, "pull").branch = "main lock"),
  ];
  for (const change of tampered) {
    const copy = structuredClone(plan);
    change(copy);
    fs.writeFileSync(s.plan, JSON.stringify(copy));
    assert.throws(() => sourceApply(s, copy.ids), /invalid item/, String(change));
  }
  assert.deepEqual(remoteBranches(s), ["main"]);
});

test("an outdated copy whose marketplace changed content under the same version is a version conflict", () => {
  const f = fixture({ changeV2: (dir) => write(dir, "skills/demo/sample-skill/SKILL.md", skillFile("1.0.0", "step one\nstep changed")) });
  installV1Skill(f);
  run(f);
  const row = summaryItem(f);
  assert.equal(row.checked, false);
  assert.match(row.detail, /^\s*Version conflict: same version 1\.0\.0, different content$/m);
});

test("a modified copy that kept the version of its base is a version conflict", () => {
  const f = conflictFixture();
  lockAtV1(f);
  run(f);
  const row = summaryItem(f);
  assert.equal(row.checked, false);
  assert.match(row.detail, /^\s*Version conflict: same version 1\.0\.0, different content$/m);
});

test("a copy that changed content and bumped the version differently is a version conflict", () => {
  const f = fixture();
  write(f.project, `${SKILL_DIR}/SKILL.md`, skillFile("1.0.5", "step one\nstep local"));
  write(f.project, `${SKILL_DIR}/workflow.md`, WORKFLOW_V1);
  lockAtV1(f);
  run(f);
  const row = summaryItem(f);
  assert.equal(row.checked, false);
  assert.match(row.detail, /^\s*Version conflict: local 1\.0\.5, marketplace 1\.1\.0$/m);
  assert.match(row.label, /1\.0\.0 -> 1\.1\.0/, "the label keeps the versions");
});

test("a local version bump without a content change is bookkeeping: no version conflict and checked", () => {
  const f = fixture();
  write(f.project, `${SKILL_DIR}/SKILL.md`, skillFile("1.0.5", "step one"));
  write(f.project, `${SKILL_DIR}/workflow.md`, WORKFLOW_V1);
  lockAtV1(f);
  const plan = run(f);
  const item = itemOf(plan, "skill:sample-skill");
  assert.equal(item.versionConflict, null);
  assert.equal(read(item.dir, "SKILL.md"), skillFile("1.1.0", "step one\nstep two"), "the marketplace version line wins");
  const row = summaryItem(f);
  assert.equal(row.checked, true);
  assert.doesNotMatch(row.detail, /Version conflict/);
});

test("an outdated copy with a bumped marketplace version has no version conflict", () => {
  const f = fixture();
  installV1Skill(f);
  run(f);
  const row = summaryItem(f);
  assert.equal(row.checked, true);
  assert.doesNotMatch(row.detail, /Version conflict/);
});

test("a source change without a version bump is a version conflict and starts unchecked", () => {
  const s = sourceFixture();
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "flow ONE\nflow two\nflow three\n");
  sourcePrepare(s);
  const row = sourceRow(s, "publish:skill:sample-skill");
  assert.equal(row.checked, false);
  assert.match(row.detail, /^\s*Version conflict: same version 1\.0\.0, different content$/m);
});

test("a local change of a factory workflow in the source checkout becomes a draft PR with the workflow lock", () => {
  const s = sourceFixture();
  write(s.checkout, SOURCE_WORKFLOW, sampleFlow("0.1.1", "edited here"));
  write(s.checkout, WORKFLOWS_LOCK, `{"sample-flow":{"commit":"y","files":{}}}\n`);
  const plan = sourcePrepare(s);
  const id = "publish:workflow:sample-flow";
  assert.deepEqual(plan.ids, [id]);
  const item = itemOf(plan, id);
  assert.match(item.branch, /^feature\/upstream-workflow-sample-flow-[0-9a-f]{8}$/);
  const row = sourceRow(s, id);
  assert.equal(row.checked, true, row.detail);
  assert.match(row.detail, /factory\/workflows\/sample-flow\.yaml \(modified\)/);
  const before = checkoutState(s);
  const result = sourceApply(s, [id]);
  assert.equal(result.items[0].result, "draft PR opened");
  assert.deepEqual(git(s.remote, "diff", "--name-only", "main", item.branch).split("\n").sort(), [WORKFLOWS_LOCK, SOURCE_WORKFLOW].sort());
  assert.deepEqual(checkoutState(s), before);
});

test("a workflow change the remote also changed is refused, and a workflow kept at its version is a version conflict", () => {
  const s = sourceFixture();
  pushRemote(s, { [SOURCE_WORKFLOW]: sampleFlow("0.2.0", "remote edit") });
  write(s.checkout, SOURCE_WORKFLOW, sampleFlow("0.1.0", "local edit"));
  sourcePrepare(s);
  const row = sourceRow(s, "publish:workflow:sample-flow");
  assert.equal(row.checked, false);
  assert.match(row.detail, /origin\/main changed this workflow after the checkout's commit/);
  assert.match(row.detail, /^\s*Version conflict: same version 0\.1\.0, different content$/m);
  assert.throws(() => sourceApply(s, ["publish:workflow:sample-flow"]), /origin\/main changed this workflow/);
});

test("the status of a source checkout reports its commits behind and ahead and its changed workflows", () => {
  const s = sourceFixture();
  pushRemote(s, { "README.md": "remote readme\n" });
  write(s.checkout, "notes.md", "local\n");
  git(s.checkout, "add", "notes.md");
  git(s.checkout, "commit", "-q", "-m", "local");
  write(s.checkout, SOURCE_WORKFLOW, sampleFlow("0.1.1", "edited here"));
  const status = projectStatus({ project: s.checkout, marketplace: s.checkout, factory: path.join(s.checkout, "factory") });
  assert.equal(status.behind, 1);
  assert.equal(status.ahead, 1);
  assert.equal(status.upstreamRef, "origin/main");
  assert.deepEqual(status.localWorkflows, ["sample-flow"]);
  const plain = projectStatus({ project: path.join(s.root, "seed"), marketplace: s.checkout, factory: path.join(s.checkout, "factory"), fetch: false });
  assert.equal(plain.behind, undefined, "only a source checkout with a remote reports counts");
});

test("a source checkout behind only on files outside skills, agents and workflows still gets the pull row", () => {
  const s = sourceFixture();
  pushRemote(s, { "scripts/tool.mjs": "export {};\n" });
  const plan = sourcePrepare(s);
  assert.deepEqual(plan.ids, ["pull"]);
});

test("a source skill that shares no file with any marketplace version gets an unchecked publish row", () => {
  const s = sourceFixture();
  write(s.checkout, `${SOURCE_SKILL}/SKILL.md`, skillFile("1.0.1", "step one rewritten"));
  write(s.checkout, `${SOURCE_SKILL}/workflow.md`, "all new flow\n");
  sourcePrepare(s);
  const row = sourceRow(s, "publish:skill:sample-skill");
  assert.equal(row.checked, false);
  assert.match(row.detail, /shares no file with any marketplace version/);
});
