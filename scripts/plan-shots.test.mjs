import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "plan-shots.mjs");

async function loadPlanShots() {
  const loaded = await import("./plan-shots.mjs");
  assert.equal(typeof loaded.stepsOf, "function", "plan-shots.mjs exports stepsOf");
  assert.equal(typeof loaded.commandFor, "function", "plan-shots.mjs exports commandFor");
  return loaded;
}

function commandText(command) {
  return Array.isArray(command) ? command.join(" ") : String(command);
}

test("the renderer lists every step in order through stepsOf", async () => {
  const { stepsOf } = await loadPlanShots();
  const html = [
    '<section class="step" data-step="3" data-zoom="last"></section>',
    '<div class="arrow" data-arrow="next"></div>',
    '<section class="step" data-step="1"></section>',
    '<section class="step" data-step="2"></section>',
  ].join("\n");

  assert.deepEqual(stepsOf(html), [1, 2, 3]);
  assert.deepEqual(stepsOf('<section data-step="1"></section>'), [1]);
  assert.deepEqual(stepsOf("<section></section>"), []);
});

test("commandFor names the preview, the step filter and the output file", async () => {
  const { commandFor } = await loadPlanShots();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan-shots-command-"));
  const preview = path.join(root, "plan", "ui", "preview.html");
  const out = path.join(root, "shots");
  const step = { step: 2, n: 2, number: 2, preview, out, outDir: out, browser: "chromium" };

  const command = commandText(commandFor(step));

  assert.match(command, /preview\.html\?step=2/);
  assert.match(command, /step-2\.png/);
  assert.match(command, /chromium/);
});

test("a missing browser is the exact error, not a skip", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan-shots-missing-browser-"));
  const preview = path.join(root, "preview.html");
  const out = path.join(root, "shots");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(
    preview,
    '<!doctype html><html><body><section class="step" data-step="1"></section><section class="step" data-step="2"></section><section class="step" data-step="3" data-zoom="last"></section><script data-filter="step"></script></body></html>',
  );
  const env = { ...process.env };
  delete env.CHROME_PATH;
  delete env.PATH;
  delete env.Path;

  const result = spawnSync(process.execPath, [scriptPath, "--preview", preview, "--out", out], { encoding: "utf8", env });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;

  assert.notEqual(result.status, 0, "a missing browser fails the run");
  assert.match(output, /no .*browser|missing .*browser/i);
  for (const name of ["CHROME_PATH", "chromium", "chromium-browser", "google-chrome"]) {
    assert.ok(output.includes(name), `the error names ${name}: ${output}`);
  }
  assert.deepEqual(fs.readdirSync(out), [], "no PNG is written without a browser");
});
