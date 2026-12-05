import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { relockWorkflows } from "./relock-workflows.mjs";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "relock-workflows.mjs");
const AGENT_A = "agents/opencode/olko-a.md";
const AGENT_B = "agents/opencode/olko-b.md";
const LOCK = "factory/workflows.lock.json";

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
}

function write(root, relativePath, text) {
  fs.mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
  fs.writeFileSync(path.join(root, relativePath), text);
}

function read(root, relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function hashOf(text) {
  return crypto.createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
}

/** A marketplace on main plus one feature commit that changes one of the two source agents. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relock-workflows-"));
  const market = path.join(root, "market");
  write(market, AGENT_A, "---\nmode: primary\n---\nv1\n");
  write(market, AGENT_B, "---\nmode: primary\n---\nb\n");
  git(root, "init", "-q", "-b", "main", market);
  git(market, "add", ".");
  git(market, "commit", "-q", "-m", "v1");
  const base = git(market, "rev-parse", "HEAD");
  const lock = {
    "wf-a": { commit: base, files: { [AGENT_A]: hashOf(read(market, AGENT_A)) } },
    "wf-b": { commit: base, files: { [AGENT_B]: hashOf(read(market, AGENT_B)) } },
  };
  write(market, LOCK, `${JSON.stringify(lock, null, 2)}\n`);
  git(market, "add", ".");
  git(market, "commit", "-q", "-m", "lock");
  const locked = git(market, "rev-parse", "HEAD");
  git(market, "checkout", "-q", "-b", "feature");
  write(market, AGENT_A, "---\nmode: primary\n---\nv2\n");
  git(market, "commit", "-q", "-am", "change a");
  return { root, market, base, locked, head: git(market, "rev-parse", "HEAD") };
}

test("relocks only the workflows whose source the publish changed", () => {
  const { market, base, head } = fixture();
  const result = relockWorkflows({ marketplace: market, base: "main" });
  assert.deepEqual(result.workflows, ["wf-a"]);
  assert.equal(result.changed, true);

  const lock = JSON.parse(read(market, LOCK));
  assert.deepEqual(lock["wf-a"], { commit: head, files: { [AGENT_A]: hashOf("---\nmode: primary\n---\nv2\n") } });
  assert.deepEqual(lock["wf-b"], { commit: base, files: { [AGENT_B]: hashOf("---\nmode: primary\n---\nb\n") } });
});

test("a second relock changes nothing and adds no commit", () => {
  const { market } = fixture();
  relockWorkflows({ marketplace: market, base: "main" });
  const before = git(market, "rev-parse", "HEAD");
  const result = relockWorkflows({ marketplace: market, base: "main" });
  assert.equal(result.changed, false);
  assert.deepEqual(result.workflows, []);
  assert.equal(git(market, "rev-parse", "HEAD"), before);
});

test("--push commits the lock on the feature branch and pushes it to the opened pull request branch", () => {
  const { root, market } = fixture();
  const origin = path.join(root, "origin.git");
  git(root, "init", "-q", "--bare", origin);
  git(market, "remote", "add", "origin", origin);
  git(market, "push", "-q", "-u", "origin", "main");
  git(market, "push", "-q", "-u", "origin", "feature");

  const run = spawnSync(process.execPath, [scriptPath, "--marketplace", market, "--base", "origin/main", "--push", "--json"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.changed, true);
  assert.equal(result.branch, "feature");

  assert.match(git(root, "--git-dir", origin, "log", "--format=%s", "feature", "-1"), /^chore\(workflows\): lock 1 workflow at [0-9a-f]{7}$/);
  assert.equal(git(market, "status", "--porcelain"), "");
  const pushed = JSON.parse(git(root, "--git-dir", origin, "show", "feature:" + LOCK));
  assert.equal(pushed["wf-a"].files[AGENT_A], hashOf("---\nmode: primary\n---\nv2\n"));
});

test("refuses to push the lock onto the default branch", () => {
  const { market } = fixture();
  git(market, "checkout", "-q", "main");
  write(market, AGENT_A, "---\nmode: primary\n---\nv3\n");
  git(market, "commit", "-q", "-am", "change on main");
  const before = git(market, "rev-parse", "HEAD");
  const run = spawnSync(process.execPath, [scriptPath, "--marketplace", market, "--base", "feature", "--push", "--json"], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /refusing to push the workflow lock onto main/);
  assert.equal(git(market, "rev-parse", "HEAD"), before, "nothing was committed on main");
  assert.equal(git(market, "status", "--porcelain"), "", "nothing was written on main");
});
