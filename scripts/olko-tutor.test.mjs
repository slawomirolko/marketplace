import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startDashboard } from "../plugins/olko-tutor/skills/olko-tutor-state/scripts/dashboard.ts";
import {
  addGateLesson,
  dueItems,
  gateMemoryPath,
  indexPath,
  initTopic,
  newRepetition,
  planPath,
  progressPath,
  readProgress,
  recordCheck,
  scheduleReview,
  setLevel,
  today,
  writeJson,
} from "../plugins/olko-tutor/skills/olko-tutor-state/scripts/store.ts";

const marketplaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginRoot = path.join(marketplaceRoot, "plugins", "olko-tutor");
const tutorScript = path.join(pluginRoot, "skills", "olko-tutor-state", "scripts", "tutor.ts");
const skills = ["olko-tutor-learn", "olko-tutor-quiz", "olko-tutor-review", "olko-tutor-resources", "olko-tutor-dashboard", "olko-tutor-state"];

function fixtureStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "olko-tutor-"));
  writeJson(indexPath(root), { topics: { wildcard: { title: "Wildcards", created: "2026-01-01" } } });
  writeJson(progressPath(root, "wildcard"), {
    topic: "Wildcards",
    subskills: { meaning: { name: "Meaning", level: 2, checks: [], repetition: newRepetition("2026-01-01") } },
  });
  return root;
}

async function withFixtureStore(body) {
  const root = fixtureStore();
  try {
    await body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function runTutor(root, args, input) {
  return execFileSync(process.execPath, [tutorScript, ...args], { env: { ...process.env, OLKO_TUTOR_DIR: root }, encoding: "utf8", stdio: "pipe", input });
}

function get(port, urlPath, host) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: urlPath, method: "GET", headers: { host } }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode, body }));
    });
    request.on("error", reject);
    request.end();
  });
}

test("scheduleReview follows SM-2 intervals 1, 6, then round(6 * 2.8) = 17 days", () => {
  const first = scheduleReview(newRepetition("2026-01-01"), "ok", "2026-01-01");
  const second = scheduleReview(first, "ok", "2026-01-02");
  const third = scheduleReview(second, "ok", "2026-01-08");
  assert.deepEqual([first.interval, second.interval, third.interval], [1, 6, 17]);
  assert.equal(third.nextReview, "2026-01-25");
});

test("scheduleReview resets on a wrong answer and keeps easiness at or above 1.3", () => {
  const failed = scheduleReview({ easiness: 2.5, interval: 6, repetitions: 2, nextReview: "2026-01-08" }, "wrong", "2026-01-08");
  assert.deepEqual([failed.repetitions, failed.nextReview], [0, "2026-01-09"]);
  let repetition = newRepetition("2026-01-01");
  for (let round = 0; round < 20; round++) repetition = scheduleReview(repetition, "skip", "2026-01-01");
  assert.equal(repetition.easiness, 1.3);
});

test("today uses the local calendar date", () => {
  assert.equal(today(new Date(2026, 0, 2, 0, 30)), "2026-01-02");
});

test("a subskill becomes due only after a check, also after a wrong answer", () => withFixtureStore((root) => {
    assert.deepEqual(dueItems(root, "2026-01-05"), []);
    recordCheck(root, "wildcard", "meaning", { date: "2026-01-01", kind: "why", verdict: "wrong", recall: true });
    assert.equal(dueItems(root, "2026-01-02")[0]?.subskill, "meaning");
  }));

test("init drops subskills removed from the plan and keeps the others", () => withFixtureStore((root) => {
    recordCheck(root, "wildcard", "meaning", { date: "2026-01-01", kind: "why", verdict: "wrong", recall: true });
    writeJson(planPath(root, "wildcard"), { topic: "Wildcards", subskills: [{ id: "prefix", name: "Prefix" }] });
    initTopic(root, "wildcard", "2026-01-03");
    assert.deepEqual(Object.keys(readProgress(root, "wildcard").subskills), ["prefix"]);
    assert.deepEqual(dueItems(root, "2026-01-05"), []);
    writeJson(planPath(root, "wildcard"), { topic: "Wildcards", subskills: [{ id: "prefix", name: "Prefix" }, { id: "meaning", name: "Meaning" }] });
    recordCheck(root, "wildcard", "prefix", { date: "2026-01-03", kind: "why", verdict: "ok", recall: true });
    initTopic(root, "wildcard", "2026-01-04");
    assert.equal(readProgress(root, "wildcard").subskills.prefix.checks.length, 1);
  }));

test("store rejects unknown or inherited subskills and out-of-range levels", () => withFixtureStore((root) => {
    const check = { date: "2026-01-01", kind: "why", verdict: "ok", recall: false };
    assert.throws(() => recordCheck(root, "wildcard", "missing", check));
    assert.throws(() => recordCheck(root, "wildcard", "constructor", check));
    assert.throws(() => setLevel(root, "wildcard", "meaning", 6));
    assert.equal(setLevel(root, "wildcard", "meaning", 3).level, 3);
  }));

test("tutor CLI rejects a record without kind and unsafe ids", () => withFixtureStore((root) => {
    assert.throws(() => runTutor(root, ["record", "wildcard", "meaning", "ok", "--recall"]), /Usage: record/);
    assert.throws(() => runTutor(root, ["record", "wildcard", "meaning;rm", "ok", "why"]), /Subskill id must match/);
    assert.match(runTutor(root, ["record", "wildcard", "meaning", "ok", "find-the-flaw", "--recall"]), /"recall": true/);
    assert.match(runTutor(root, ["gate-memory", "add", "-"], "flag names like `$(whoami)` verbatim\n"), /"added"/);
    assert.match(fs.readFileSync(gateMemoryPath(root), "utf8"), /`\$\(whoami\)`/);
    assert.throws(() => runTutor(root, ["gate-memory", "add", "inline text"]), /Usage: gate-memory/);
  }));

test("gate memory stores one dated line per lesson and skips duplicates and multi-line input", () => withFixtureStore((root) => {
    assert.equal(addGateLesson(root, "flag ticket keys written as letters-dash-digits"), "added");
    assert.equal(addGateLesson(root, "flag ticket keys written as letters-dash-digits"), "duplicate");
    assert.throws(() => addGateLesson(root, "two\nlines"));
    assert.match(fs.readFileSync(gateMemoryPath(root), "utf8"), /^- flag ticket keys .*\(added: \d{4}-\d{2}-\d{2}, verified: \d{4}-\d{2}-\d{2}\)$/m);
  }));

test("dashboard serves state on loopback, blocks foreign hosts, writes and bad data", () => withFixtureStore(async (root) => {
  const server = startDashboard(root, 0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port, address } = server.address();
  const host = `127.0.0.1:${port}`;
  try {
    assert.equal(address, "127.0.0.1");
    const state = JSON.parse((await get(port, "/api/state?x=1", host)).body);
    assert.deepEqual([state.topics[0].subskills[0].level, state.topics[0].subskills[0].percent], [2, 40]);
    assert.match((await get(port, "/", `localhost:${port}`)).body, /Learning progress/);
    assert.equal((await get(port, "/api/state", `attacker.example:${port}`)).status, 403);
    assert.equal((await fetch(`http://${host}/api/state`, { method: "POST" })).status, 405);
    assert.equal((await get(port, "/nope", host)).status, 404);
    fs.writeFileSync(indexPath(root), "{broken");
    assert.equal((await get(port, "/api/state", host)).status, 500);
  } finally {
    server.close();
  }
}));

test("plugin ships every skill, the gate agent and the hook, and is listed in the marketplace", () => {
  for (const skill of skills) {
    const text = fs.readFileSync(path.join(pluginRoot, "skills", skill, "SKILL.md"), "utf8");
    assert.match(text, new RegExp(`^name: ${skill}$`, "m"));
    assert.match(text, /^version: \d+\.\d+\.\d+$/m);
  }
  const gate = fs.readFileSync(path.join(pluginRoot, "agents", "olko-tutor-web-gate.md"), "utf8");
  assert.match(gate, /^tools: Read$/m);
  const hooks = JSON.parse(fs.readFileSync(path.join(pluginRoot, "hooks", "hooks.json"), "utf8"));
  assert.match(hooks.hooks.SessionStart[0].hooks[0].command, /scripts\/session-start\.ts/);
  const marketplace = JSON.parse(fs.readFileSync(path.join(marketplaceRoot, ".claude-plugin", "marketplace.json"), "utf8"));
  assert.ok(marketplace.plugins.some((plugin) => plugin.name === "olko-tutor" && plugin.source === "./plugins/olko-tutor"));
});
