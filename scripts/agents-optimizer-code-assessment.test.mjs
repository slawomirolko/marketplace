// Eval cases for olko-agents-optimizer Step 2b (code assessment) and Step 2d (boundary run).
// Each case is a minimal, invented copy of a real defect class that the optimizer once missed
// while it also changed the code: a command allowlist that runs any JavaScript, a state write
// before the approval gate, a block filter that drops the trailing sections, removed items that
// leave references, and an agent rerun that keeps stale output. A case passes when a Grep pattern
// of the named category in references/code-assessment.md hits the defect line, so the checklist
// would send the optimizer to that line.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillDir = path.join(repoRoot, "skills", "ai", "olko-agents-optimizer");
const read = (...parts) => fs.readFileSync(path.join(skillDir, ...parts), "utf8").replace(/\r\n/g, "\n");
const assessment = read("references", "code-assessment.md");
const workflow = read("workflow.md");

// Category heading → Grep patterns from the fenced blocks under it (`<regex>   → <label>`).
function patternsByCategory(markdown) {
  const categories = new Map();
  let current = null;
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^## Category \d+: (.+)$/);
    if (heading) {
      current = heading[1].trim();
      categories.set(current, []);
      continue;
    }
    if (line.startsWith("## ")) current = null;
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (!inFence || !current || !line.includes("→")) continue;
    const [regex, label] = line.split("→").map((part) => part.trim());
    categories.get(current).push({ regex: new RegExp(regex), label });
  }
  return categories;
}

const categories = patternsByCategory(assessment);

const CASES = [
  {
    name: "command allowlist accepts node options and lookalike script paths",
    category: "Security",
    source: [
      "const command = payload.tool_input.command;",
      'const allowed = /^node +"[^"]*my-plugin[^"]*\\/scripts\\/tool\\.js" +list$/;',
      "if (allowed.test(command)) process.exit(0);",
    ],
    defectLine: 2,
  },
  {
    name: "state file written before the approval and cancel gate",
    category: "Side Effects and Ordering",
    source: [
      "1. Continue the last run: `node \"<tool>\" carry \"<old.md>\" \"<new.md>\" <nowUtc>` writes the new window end.",
      "2. List the new items.",
      "3. Ask once with `AskUserQuestion`: process all, only the newest N, or cancel.",
    ],
    defectLine: 3,
  },
  {
    name: "block filter drops the trailing sections with the last block",
    category: "Text Transformation Boundaries",
    source: [
      "text = splitAt(text, /^<a id=\"I-\\d+\"><\\/a>$/)",
      "  .filter((block, i) => i === 0 || !dropped.includes(code(block)))",
      "  .join(\"\\n\");",
    ],
    defectLine: 1,
  },
  {
    name: "removed sub-items leave links in the kept parent",
    category: "Text Transformation Boundaries",
    source: [
      "const parts = splitAt(body, subStart).filter((part, j) => {",
      "  return j === 0 || kept.has(part.match(/id=\"([^\"]+)\"/)[1]);",
      "});",
    ],
    defectLine: 2,
  },
  {
    name: "rerun writes nothing and keeps the stale line of an earlier run",
    category: "Reruns and Idempotency",
    source: [
      "- If a line that starts with `- KEY-1 ⚠` is already in that place (an earlier run), replace it.",
      "For a pair with no difference, write **nothing**.",
    ],
    defectLine: 2,
  },
];

for (const evalCase of CASES) {
  test(`eval: ${evalCase.name}`, () => {
    const patterns = categories.get(evalCase.category);
    assert.ok(patterns?.length, `code-assessment.md needs '## Category N: ${evalCase.category}' with Grep patterns`);
    const line = evalCase.source[evalCase.defectLine - 1];
    const hits = patterns.filter((pattern) => pattern.regex.test(line));
    assert.ok(hits.length > 0, `no ${evalCase.category} pattern hits the defect line: ${line}`);
  });
}

test("every code-assessment Grep pattern compiles and has a label", () => {
  for (const [category, patterns] of categories) {
    for (const pattern of patterns) {
      assert.ok(pattern.label, `${category}: pattern ${pattern.regex} has no label`);
      assert.ok(!pattern.regex.test("plain prose line"), `${category}: pattern ${pattern.regex} matches any line`);
    }
  }
  assert.ok(categories.size >= 6, `expected at least 6 categories, found ${[...categories.keys()].join(", ")}`);
});

test("code assessment covers JavaScript and shell sources, not only .NET", () => {
  const all = [...categories.values()].flat();
  const nodeSamples = ["spawnSync(process.execPath, [script])", "fs.writeFileSync(newPath, text);", "child_process.exec(cmd)"];
  for (const sample of nodeSamples) {
    assert.ok(all.some((pattern) => pattern.regex.test(sample)), `no pattern hits Node source: ${sample}`);
  }
});

test("workflow has a boundary run step that executes changed scripts", () => {
  const step = workflow.match(/### Step 2d: Boundary Run\n([\s\S]*?)\n### /);
  assert.ok(step, "workflow.md needs '### Step 2d: Boundary Run' before the next step");
  const body = step[1];
  for (const phrase of ["first, last and partial", "cancel", "earlier run", "option injection", "lookalike path", "Without Bash"]) {
    assert.ok(body.includes(phrase), `Step 2d must name: ${phrase}`);
  }
});

test("code fixes made in the same session are verified, not only reported", () => {
  const step = workflow.match(/### Step 2b: Code Assessment\n([\s\S]*?)\n### /)[1];
  assert.match(step, /When this session also changes code/);
  assert.match(step, /Step 2d/);
});
