import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  addQueuedQuestions,
  indexPath,
  initTopic,
  newRepetition,
  planPath,
  progressPath,
  queuePath,
  readQueue,
  takeNextQuestion,
  writeJson,
} from "../plugins/olko-tutor/skills/olko-tutor-state/scripts/store.ts";

const marketplaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginRoot = path.join(marketplaceRoot, "plugins", "olko-tutor");
const stateRoot = path.join(pluginRoot, "skills", "olko-tutor-state");
const tutorScript = path.join(stateRoot, "scripts", "tutor.ts");
const protocol = fs.readFileSync(path.join(stateRoot, "references", "tutoring-protocol.md"), "utf8");
const queueSection = protocol.slice(protocol.indexOf("## Question queue"));

const fixtureStore = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "olko-tutor-queue-"));
  writeJson(indexPath(root), { topics: { wildcard: { title: "Wildcards", created: "2026-01-01" } } });
  writeJson(progressPath(root, "wildcard"), {
    topic: "Wildcards",
    subskills: {
      meaning: { name: "Meaning", level: 2, checks: [], repetition: newRepetition("2026-01-01") },
      prefix: { name: "Prefix", level: 1, checks: [], repetition: newRepetition("2026-01-01") },
    },
  });
  return root;
};

const withFixtureStore = async (body) => {
  const root = fixtureStore();
  try {
    await body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

const runTutor = (root, args, input) =>
  execFileSync(process.execPath, [tutorScript, ...args], { env: { ...process.env, OLKO_TUTOR_DIR: root }, encoding: "utf8", stdio: "pipe", input });

const question = (subskill, text) => ({
  subskill,
  kind: "why",
  question: `${text}\n\n\`\`\`mermaid\nflowchart LR\n  A --> B\n\`\`\``,
  keyPoints: ["first point", "second point"],
  modelAnswer: `Model answer for ${text}.`,
});

test("protocol keeps 3 questions ahead in the learning dir and refills them in one batch", () => {
  assert.match(queueSection, /^## Question queue$/m);
  assert.match(queueSection, /Keep 3 prepared questions ahead/);
  assert.match(queueSection, /<learningDir>\/queues\/<slug>\.json/);
  assert.match(queueSection, /never in a repository/);
  assert.match(queueSection, /Refill in one batch/);
  assert.match(queueSection, /When the queue holds fewer than 3, write all the\s+missing questions in one call/);
  assert.match(queueSection, /tutor\.ts" queue add <slug> -/);
});

test("protocol reads the next question from the queue, asks it as stored and grades against it", () => {
  assert.match(queueSection, /Read the next question from the queue; do not compose it again/);
  assert.match(queueSection, /tutor\.ts" queue next <slug>/);
  assert.match(queueSection, /Ask its `question` exactly as stored/);
  assert.match(queueSection, /Grade the answer against the stored `keyPoints` and `modelAnswer`/);
});

test("protocol serves the next question from the queue right after grading and never refills before it", () => {
  assert.match(queueSection, /Right after grading, serve the next question from the queue in the same\s+message: run `queue next` and ask it/);
  assert.match(queueSection, /Composing new questions never delays it/);
  assert.match(queueSection, /only after the next question is out/);
  assert.match(queueSection, /Refilling never comes\s+before the next question/);
  const serve = queueSection.indexOf("Right after grading");
  const refill = queueSection.indexOf("Refill in one batch");
  assert.ok(serve > 0 && refill > serve, "the serve step comes before the refill step");
  assert.doesNotMatch(queueSection, /refill first/i);
});

test("protocol keeps the model answer hidden until the learner answers", () => {
  assert.match(queueSection, /The model answer stays hidden until the learner answers/);
  assert.match(queueSection, /never show it, its\s+key points, or any part of them with the question/);
});

test("learn, quiz and review point their question loop to the queue section", () => {
  for (const skill of ["olko-tutor-learn", "olko-tutor-quiz", "olko-tutor-review"]) {
    const text = fs.readFileSync(path.join(pluginRoot, "skills", skill, "SKILL.md"), "utf8");
    assert.match(text, /protocol section "Question queue"/, skill);
    assert.match(text, /`queue next`/, skill);
  }
});

test("queue add, next and list keep first-in first-out order through the CLI", () => withFixtureStore((root) => {
  const batch = [question("meaning", "First"), question("prefix", "Second"), question("meaning", "Third")];
  assert.deepEqual(JSON.parse(runTutor(root, ["queue", "add", "wildcard", "-"], JSON.stringify(batch))), { added: 3, queued: 3 });
  assert.deepEqual(JSON.parse(runTutor(root, ["queue", "add", "wildcard", "-"], JSON.stringify(question("prefix", "Fourth")))), { added: 1, queued: 4 });
  const listed = JSON.parse(runTutor(root, ["queue", "list", "wildcard"]));
  assert.equal(listed.count, 4);
  assert.deepEqual(listed.questions.map((item) => item.modelAnswer), ["First", "Second", "Third", "Fourth"].map((text) => `Model answer for ${text}.`));
  const first = JSON.parse(runTutor(root, ["queue", "next", "wildcard"]));
  assert.deepEqual(first, { question: batch[0], remaining: 3, refill: false });
  const second = JSON.parse(runTutor(root, ["queue", "next", "wildcard"]));
  assert.deepEqual([second.question.question, second.remaining, second.refill], [batch[1].question, 2, true]);
  assert.equal(JSON.parse(runTutor(root, ["queue", "list", "wildcard"])).count, 2);
}));

test("queue next on an empty queue returns no question and asks for a refill", () => withFixtureStore((root) => {
  assert.deepEqual(JSON.parse(runTutor(root, ["queue", "next", "wildcard"])), { question: null, remaining: 0, refill: true });
}));

test("queue rejects invalid ids, unknown subskills and incomplete questions", () => withFixtureStore((root) => {
  const add = (slug, payload) => runTutor(root, ["queue", "add", slug, "-"], JSON.stringify(payload));
  assert.throws(() => add("Wild;card", [question("meaning", "Bad slug")]), /Topic slug must match/);
  assert.throws(() => runTutor(root, ["queue", "next", "../wildcard"]), /Topic slug must match/);
  assert.throws(() => add("wildcard", [question("Meaning", "Bad id")]), /subskill of the topic/);
  assert.throws(() => add("wildcard", [question("missing", "Unknown")]), /subskill of the topic/);
  assert.throws(() => add("wildcard", [{ ...question("meaning", "Bad kind"), kind: "find the flaw" }]), /Kind must match/);
  assert.throws(() => add("wildcard", [{ ...question("meaning", "One point"), keyPoints: ["only"] }]), /2-4 non-empty keyPoints/);
  assert.throws(() => add("wildcard", [{ ...question("meaning", "No answer"), modelAnswer: " " }]), /modelAnswer/);
  assert.throws(() => add("wildcard", [question("meaning", "Valid"), question("nope", "Invalid")]), /subskill of the topic/);
  assert.throws(() => runTutor(root, ["queue", "add", "wildcard", "inline"]), /Usage: queue/);
  assert.deepEqual(readQueue(root, "wildcard"), []);
}));

test("queue lives under the learning dir and skips subskills the plan dropped", () => withFixtureStore((root) => {
  addQueuedQuestions(root, "wildcard", [question("prefix", "Dropped"), question("meaning", "Kept")]);
  assert.equal(queuePath(root, "wildcard"), path.join(root, "queues", "wildcard.json"));
  assert.ok(fs.existsSync(path.join(root, "queues", "wildcard.json")));
  assert.ok(!fs.existsSync(path.join(stateRoot, "queues")));
  writeJson(planPath(root, "wildcard"), { topic: "Wildcards", subskills: [{ id: "meaning", name: "Meaning" }] });
  initTopic(root, "wildcard", "2026-01-03");
  const next = takeNextQuestion(root, "wildcard");
  assert.deepEqual([next.question.modelAnswer, next.remaining], ["Model answer for Kept.", 0]);
}));

test("queue clear empties the topic queue", () => withFixtureStore((root) => {
  addQueuedQuestions(root, "wildcard", [question("meaning", "One"), question("prefix", "Two")]);
  assert.deepEqual(JSON.parse(runTutor(root, ["queue", "clear", "wildcard"])), { cleared: 2 });
  assert.deepEqual(readQueue(root, "wildcard"), []);
}));
