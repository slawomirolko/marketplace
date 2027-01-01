import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { tempDir } from "./helpers/temp.ts";
import { checkWorkflow, checkWorkflows } from "../src/validate-workflows.ts";

const FACTORY_ROOT = path.resolve(import.meta.dirname, "..");
const VALIDATOR = path.join(FACTORY_ROOT, "src", "validate-workflows.ts");
const DEFAULT_WORKFLOWS = path.join(FACTORY_ROOT, "workflows");

const runValidator = (...args: string[]) => spawnSync(process.execPath, [VALIDATOR, ...args], { encoding: "utf8" });

const emptyWorkflows = () => {
  const directory = tempDir("factory-validator-count-empty-");
  fs.mkdirSync(directory, { recursive: true });
  return directory;
};

const invalidWorkflows = () => {
  const directory = tempDir("factory-validator-count-invalid-");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "broken.yaml"), "not: [valid\n");
  return directory;
};

test("AC1: --count without a directory counts the default workflow directory only", () => {
  const expected = checkWorkflows(DEFAULT_WORKFLOWS).workflows;
  const run = runValidator("--count");

  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, `${expected}\n`);
  assert.equal(run.stderr, "");
});

test("AC2: --count accepts an explicit directory and the positional directory remains supported", () => {
  const directory = emptyWorkflows();
  const counted = runValidator("--count", directory);
  assert.equal(counted.status, 0, counted.stderr);
  assert.equal(counted.stdout, "0\n");
  assert.equal(counted.stderr, "");

  const positional = runValidator(directory);
  assert.equal(positional.status, 0, positional.stderr);
  assert.equal(positional.stdout, `workflows ok: 0 files in ${path.resolve(directory)}\n`);
  assert.equal(positional.stderr, "");
});

test("AC3: count mode keeps successful and validation-error exit status and diagnostics", () => {
  const successful = runValidator("--count", emptyWorkflows());
  assert.equal(successful.status, 0, successful.stderr);
  assert.equal(successful.stdout, "0\n");
  assert.equal(successful.stderr, "");

  const directory = invalidWorkflows();
  const failed = runValidator("--count", directory);
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "0\n");
  assert.match(failed.stderr, /^broken\.yaml:/);
});

test("AC4: without --count, summary, diagnostics, and failure status stay unchanged", () => {
  const directory = invalidWorkflows();
  const expected = checkWorkflows(directory);
  const run = runValidator(directory);

  assert.equal(run.status, 1);
  assert.equal(run.stdout, `${expected.errors.length} problems in ${path.resolve(directory)}\n`);
  assert.equal(run.stderr, `${expected.errors.join("\n")}\n`);
});

test("AC5: exported workflow checks retain their result contracts", () => {
  const directory = emptyWorkflows();

  assert.deepEqual(checkWorkflows(directory), { ok: true, errors: [], workflows: 0 });
  assert.deepEqual(checkWorkflow(directory, "missing"), {
    ok: false,
    errors: [`no workflow file missing.yaml in ${directory}`],
    workflows: 0,
  });
});
