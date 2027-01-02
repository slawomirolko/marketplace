import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillDir = path.join(repoRoot, "skills", "design", "olko-plan-graphs");
const validator = path.join(skillDir, "scripts", "validate-diagrams.mjs");

const runValidator = (args, options = {}) => spawnSync(process.execPath, [validator, ...args], { encoding: "utf8", ...options });

const withTempDir = (callback) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-graphs-test-"));
  try {
    return callback(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test("shipped HTML and Markdown examples pass the bundled validator", () => {
  const html = path.join(skillDir, "examples", "sample-plan.html");
  const markdown = path.join(skillDir, "examples", "sample-plan.md");
  const result = runValidator([html, markdown]);

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /PASS .*sample-plan\.html/);
  assert.match(result.stdout, /PASS .*sample-plan\.md/);
  assert.match(result.stdout, /2 valid, 0 invalid/);
});

test("skill router stays within 50 lines and uses progressive loading files", () => {
  const text = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
  const lineCount = text.split(/\r?\n/).length;

  assert.ok(lineCount <= 50, `SKILL.md has ${lineCount} lines`);
  assert.match(text, /^name: olko-plan-graphs$/m);
  assert.match(text, /^description: /m);
  for (const file of ["overview.md", "workflow.md", "examples.md", "edge-cases.md"]) {
    assert.equal(fs.existsSync(path.join(skillDir, file)), true, `${file} should exist`);
  }
  for (const file of [
    "references/diagram-patterns.md",
    "references/html-contract.md",
    "references/mermaid-contract.md",
    "references/security-and-validation.md",
  ]) {
    assert.equal(fs.existsSync(path.join(skillDir, file)), true, `${file} should exist`);
  }
});

test("HTML validation rejects external assets, missing accessibility and missing print CSS", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "bad.html");
    fs.writeFileSync(
      file,
      [
        "<!doctype html>",
        '<html lang="en"><head>',
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width">',
        "<title>Bad diagram</title>",
        '<link rel="stylesheet" href="https://cdn.example.com/style.css">',
        "<style>.x{}</style>",
        "</head><body>",
        '<svg viewBox="0 0 100 100"><rect width="10" height="10"></rect></svg>',
        "<script>void 0;</script>",
        "</body></html>",
      ].join("\n"),
    );

    const result = runValidator([file]);

    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /external resource found/);
    assert.match(result.stdout, /missing @media print/);
    assert.match(result.stdout, /missing role="img" or accessible name/);
    assert.match(result.stdout, /missing non-empty <title>/);
    assert.match(result.stdout, /missing non-empty <desc> text alternative/);
  });
});

test("Mermaid validation accepts accessible structure and rejects malformed blocks", () => {
  withTempDir((dir) => {
    const good = path.join(dir, "good.md");
    fs.writeFileSync(
      good,
      [
        "# Good",
        "",
        "```mermaid",
        "flowchart LR",
        "  accTitle: Example architecture",
        "  accDescr: Alpha calls Beta inside one group.",
        '  subgraph Group["Group"]',
        '    Alpha["Alpha"] -->|"calls"| Beta["Beta"]',
        "  end",
        "```",
        "",
      ].join("\n"),
    );

    const goodResult = runValidator([good]);
    assert.equal(goodResult.status, 0, `${goodResult.stdout}\n${goodResult.stderr}`);

    const bad = path.join(dir, "bad.md");
    fs.writeFileSync(
      bad,
      [
        "# Bad",
        "",
        "```mermaid",
        "flowchart LR",
        '  subgraph Group["Group"]',
        "    A[Orders (v2)] --> B",
        '  click A "https://example.com"',
        "```",
        "",
        "```mermaid",
        "notADiagram",
        "  A --> B",
        "```",
        "",
      ].join("\n"),
    );

    const badResult = runValidator([bad]);
    assert.notEqual(badResult.status, 0);
    assert.match(badResult.stdout, /unknown Mermaid diagram type/);
    assert.match(badResult.stdout, /missing accTitle/);
    assert.match(badResult.stdout, /missing accDescr/);
    assert.match(badResult.stdout, /click directives are forbidden/);
    assert.match(badResult.stdout, /unbalanced subgraph\/end/);
    assert.match(badResult.stdout, /unquoted node label with parentheses/);
  });
});

test("Markdown validation requires at least one Mermaid block and balanced fences", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "plain.md");
    fs.writeFileSync(file, "# Notes\n\nNo diagrams here.\n");

    const result = runValidator([file]);

    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /no ```mermaid fenced block found/);
  });
});

test("security guards reject unsafe HTML/Mermaid and accept clean fixtures", () => {
  withTempDir((dir) => {
    const html = path.join(dir, "unsafe.html");
    fs.writeFileSync(
      html,
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>T</title><style>@media print{}</style></head><body><svg viewBox="0 0 1 1" onclick="x()" role="img" aria-labelledby="t" aria-describedby="d"><title id="t">T</title><desc id="d">D</desc></svg><a href="javascript:alert(1)">x</a><script>eval("x")</script></body></html>',
    );
    const bad = runValidator([html]);
    assert.match(bad.stdout, /inline event-handler/);
    assert.match(bad.stdout, /dynamic code execution/);
    assert.match(bad.stdout, /javascript: URL/);
    assert.notEqual(bad.status, 0);

    const mermaid = path.join(dir, "unsafe.md");
    fs.writeFileSync(
      mermaid,
      [
        "```mermaid",
        "flowchart LR",
        "  accTitle: T",
        "  accDescr: D",
        '  A["A"] --> B["B"]',
        "  <script>alert(1)</script>",
        "```",
        "",
      ].join("\n"),
    );
    const unsafeMermaid = runValidator([mermaid]);
    assert.match(unsafeMermaid.stdout, /<script> is forbidden in Mermaid/);
    assert.notEqual(unsafeMermaid.status, 0);

    const fence = path.join(dir, "broken.md");
    fs.writeFileSync(fence, "```mermaid\nflowchart LR\n  accTitle: T\n  accDescr: D\n  A --> B\n");
    const broken = runValidator([fence]);
    assert.match(broken.stdout, /unbalanced triple-backtick code fences/);
    assert.notEqual(broken.status, 0);

    const clean = runValidator([path.join(skillDir, "examples", "sample-plan.html")]);
    assert.match(clean.stdout, /PASS .*sample-plan\.html/);
    assert.equal(clean.status, 0);
  });
});

test("usage errors exit 2, invalid files exit 1, valid files exit 0", () => {
  withTempDir((dir) => {
    const usage = runValidator(["--eval=process.exit(0)", path.join(skillDir, "examples", "sample-plan.html")]);
    assert.match(usage.stderr, /Unknown option: --eval=process\.exit\(0\)/);
    assert.match(usage.stdout, /Usage: node validate-diagrams\.mjs/);
    assert.equal(usage.status, 2);

    const missing = runValidator([path.join(dir, "missing.html")]);
    assert.match(missing.stdout, /file does not exist or is not a regular file/);
    assert.equal(missing.status, 1);

    const valid = runValidator([path.join(skillDir, "examples", "sample-plan.html")]);
    assert.match(valid.stdout, /PASS .*sample-plan\.html/);
    assert.equal(valid.status, 0);
  });
});

test("a second run with the same input gives the same output", () => {
  const file = path.join(skillDir, "examples", "sample-plan.md");
  const first = runValidator([file]);
  const second = runValidator([file]);
  assert.match(first.stdout, /PASS .*sample-plan\.md/);
  assert.equal(second.stdout, first.stdout);
  assert.equal(second.status, first.status);
});

test("validator output has no clock or random values", () => {
  const file = path.join(skillDir, "examples", "sample-plan.md");
  const first = runValidator([file]);
  const second = runValidator([file]);
  assert.match(first.stdout, /PASS .*sample-plan\.md/);
  assert.equal(second.stdout, first.stdout);
  assert.doesNotMatch(first.stdout, /\d{4}-\d{2}-\d{2}T/);
});

test("missing renderer fails with --require-mmdc and warns with --mmdc", () => {
  withTempDir((dir) => {
    const file = path.join(skillDir, "examples", "sample-plan.md");
    const env = { ...process.env, MMDC_PATH: path.join(dir, "missing-mmdc") };
    const required = spawnSync(process.execPath, [validator, "--require-mmdc", file], { encoding: "utf8", env });
    assert.match(required.stderr, /mmdc is required but was not found/);
    assert.equal(required.status, 1);

    const optional = spawnSync(process.execPath, [validator, "--mmdc", file], { encoding: "utf8", env });
    assert.match(optional.stdout, /mmdc unavailable; structural Mermaid validation only/);
    assert.equal(optional.status, 0);
  });
});

test("agent permissions allow only diagram output, validator and plan-graphs skill", () => {
  const text = fs.readFileSync(path.join(repoRoot, "agents", "opencode", "olko-plan-graph.md"), "utf8");
  assert.match(text, /  edit:\n    "\*": deny\n    "docs\/diagrams\/\*\*": allow/);
  assert.match(text, /  write:\n    "\*": deny\n    "docs\/diagrams\/\*\*": allow/);
  assert.match(text, /"node \.agents\/skills\/olko-plan-graphs\/scripts\/validate-diagrams\.mjs \*": allow/);
  assert.match(text, /"git \*": deny/);
  assert.match(text, /"gh \*": deny/);
  assert.match(text, /"curl \*": deny/);
  assert.match(text, /"wget \*": deny/);
  assert.match(text, /^  task: deny$/m);
  assert.match(text, /^  webfetch: deny$/m);
  assert.match(text, /^  websearch: deny$/m);
  assert.match(text, /olko-plan-graphs: allow/);
  assert.doesNotMatch(text, /"skill":\s*\{\s*"\*": allow/s);
});

test("agent manifest declares olko-plan-graph with only olko-plan-graphs", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "agents", "opencode", "index.json"), "utf8"));
  const entry = manifest.agents.find((agent) => agent.name === "olko-plan-graph");
  assert.ok(entry);
  assert.equal(entry.file, "olko-plan-graph.md");
  assert.deepEqual(entry.skills, ["olko-plan-graphs"]);
});

test("configured planGraphsMermaidRenderer is used by --mmdc", { skip: process.platform === "win32" ? "POSIX shell stub" : false }, () => {
  withTempDir((dir) => {
    const binDir = path.join(dir, "bin");
    fs.mkdirSync(binDir);
    const bin = path.join(binDir, "fake-mmdc");
    fs.writeFileSync(
      bin,
      '#!/bin/sh\ncase "$1" in\n  --version) echo "10.0.0"; exit 0 ;;\n  *) echo "render stub failed" >&2; exit 1 ;;\nesac\n',
      { mode: 0o755 },
    );
    fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".agents", "skill-config.md"), "planGraphsMermaidRenderer: bin/fake-mmdc\n");
    const result = runValidator(["--mmdc", path.join(skillDir, "examples", "sample-plan.md")], {
      cwd: dir,
      env: { ...process.env, MMDC_PATH: "" },
    });
    assert.match(result.stdout, /mmdc render failed for block #1: render stub failed/);
    assert.notEqual(result.status, 0);
  });
});
