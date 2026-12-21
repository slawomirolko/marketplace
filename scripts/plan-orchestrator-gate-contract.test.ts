import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const agentFile = path.join(root, "agents", "opencode", "olko-plan-documentation-orchestrator.md");

// A gate that cites a checker must quote the PASS line that checker prints, so a
// reader knows what green looks like without running it. The checkers themselves
// ship with the consuming project, not here, so this contract pins the agent side.
const CHECKER = /\bscripts\/evals\/[a-z0-9-]+\/check\.ts\b/;

// Two paragraphs cite a checker without quoting its PASS line. Both are owner-locked
// in the 3.8.0 body, so each gap is named and asserted here instead of being ignored:
// the paragraph must still exist and must still lack the literal, so a fix flips this
// test red and forces the entry out. Quoting the literal is a follow-up `minor` bump.
const EXCEPTIONS = [
  { heading: "SELF-CONTINUATION GATE (HARD)", required: "`PASS turn advances or asks`" },
  { heading: "TASK ID REFERENCE RULE (HARD", required: "`PASS task references name YouTrack ids`" },
];

// The PASS literal each closed guard quotes today.
const EXPECTED = [
  ["FEEDBACK CLOSURE GATE (HARD)", "`PASS no disguised question`"],
  ["CAPABILITY EVIDENCE GATE (HARD", "`PASS no false capability claim`"],
] as const;

function body(): string {
  const text = fs.readFileSync(agentFile, "utf8").replace(/\r\n/g, "\n");
  const front = /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(text);
  assert.ok(front, "agent frontmatter block");
  return front[1];
}

function paragraphs(text: string): string[] {
  return text
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

const passLiteral = /`PASS [^`]+`/;

test("every gate paragraph that cites a checker pins a PASS literal", () => {
  const claimants = paragraphs(body()).filter((paragraph) => CHECKER.test(paragraph));
  // A selection that finds nothing would pass without proving anything.
  assert.ok(claimants.length >= 4, `claimants citing a checker: ${claimants.length}`);

  const exempt = claimants.filter((paragraph) => EXCEPTIONS.some((entry) => paragraph.includes(entry.heading)));
  assert.equal(exempt.length, EXCEPTIONS.length, "every documented exception still cites a checker");
  for (const paragraph of exempt) {
    const entry = EXCEPTIONS.find((candidate) => paragraph.includes(candidate.heading));
    assert.ok(entry, "the exempt paragraph carries its heading");
    assert.doesNotMatch(paragraph, passLiteral, `${entry.heading} gained its literal: ${entry.required} is due`);
  }

  const checked = claimants.filter((paragraph) => !exempt.includes(paragraph));
  assert.ok(checked.length >= 2, `checked claimants: ${checked.length}`);
  for (const paragraph of checked) {
    assert.match(paragraph, passLiteral, `no PASS literal in: ${paragraph.slice(0, 48)}...`);
  }
});

test("each closed guard quotes the PASS literal its gate names", () => {
  const text = body();
  for (const [heading, literal] of EXPECTED) {
    const paragraph = paragraphs(text).find((candidate) => candidate.includes(heading));
    assert.ok(paragraph, `${heading} paragraph`);
    assert.ok(paragraph.includes(literal), `${heading} quotes ${literal}`);
  }
});
