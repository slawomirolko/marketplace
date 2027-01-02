import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillDir = path.join(repoRoot, "skills", "ai", "olko-agents-optimizer");
const readSkill = (file: string): string => fs.readFileSync(path.join(skillDir, file), "utf8").replace(/\r\n/g, "\n");

const approvesBeforeEditing = (workflow: string): boolean => {
  const approval = workflow.indexOf("Use AskUserQuestion to confirm before modifying");
  const edit = workflow.indexOf("Apply the selected changes using Edit");
  return approval >= 0 && edit > approval;
};

const requiresBoundaryRun = (workflow: string): boolean => {
  const line = workflow.split("\n").find((candidate) => candidate.includes("When this session also changes code"));
  return Boolean(
    line &&
      line.includes("run Step 2d on every changed script and hook before Step 3") &&
      line.includes("add a regression test for each defect class found"),
  );
};

const keepsHardRules = (edgeCases: string, workflow: string): boolean =>
  edgeCases.includes(
    "never remove or reword hard rules, permissions, tool lists, thresholds, or invocation contracts to meet a word budget; report the budget gap instead.",
  ) && workflow.includes("never delete a rule to fit");

const outputsSplitPlanOnly = (edgeCases: string, workflow: string): boolean =>
  edgeCases.includes("output the plan only; this skill never creates skills or loads other skills.") &&
  workflow.includes("This skill does not create the new skills or load other skills; the calling agent or the user executes the plan.");

const honorsProjectAdapterFlag = (overview: string, edgeCases: string): boolean =>
  overview.includes("If `projectAdapter` is not `false`, load `.agents/skills/olko-agents-optimizer/project.md` when present.") &&
  edgeCases.includes("**`projectAdapter: false`** - ignore `.agents/skills/olko-agents-optimizer/project.md` even if present.");

test("workflow confirms with AskUserQuestion before editing; Cancel and --dry-run write nothing", () => {
  const workflow = readSkill("workflow.md");
  assert.equal(approvesBeforeEditing(workflow), true);
  assert.ok(workflow.includes("**Cancel** — No changes"));
  assert.ok(workflow.includes("If `--dry-run`, show the diff but do not write."));
  const noApproval = workflow.replace("Use AskUserQuestion to confirm before modifying", "Modify the file directly");
  assert.equal(approvesBeforeEditing(noApproval), false);
});

test("changed scripts force a Step 2d boundary run and Without Bash never marks code verified", () => {
  const workflow = readSkill("workflow.md");
  assert.equal(requiresBoundaryRun(workflow), true);
  assert.match(workflow, /Without Bash[\s\S]*?Never mark the code as verified\./);
  const dropped = workflow.replace(
    "run Step 2d on every changed script and hook before Step 3, and add a regression test for each defect class found",
    "skip the boundary run",
  );
  assert.equal(requiresBoundaryRun(dropped), false);
});

test("hard-rule preservation survives the word budget in edge cases and size caps", () => {
  const edgeCases = readSkill("edge-cases.md");
  const workflow = readSkill("workflow.md");
  assert.equal(keepsHardRules(edgeCases, workflow), true);
  assert.equal(keepsHardRules(edgeCases.replace("never remove or reword", "rewrite and remove"), workflow), false);
});

test("a split plan is output only and never creates skills or loads other skills", () => {
  const edgeCases = readSkill("edge-cases.md");
  const workflow = readSkill("workflow.md");
  assert.equal(outputsSplitPlanOnly(edgeCases, workflow), true);
  assert.equal(
    outputsSplitPlanOnly(edgeCases.replace("never creates skills or loads other skills", "may create the missing skills"), workflow),
    false,
  );
});

test("projectAdapter: false ignores a present project adapter", () => {
  const overview = readSkill("overview.md");
  const edgeCases = readSkill("edge-cases.md");
  assert.equal(honorsProjectAdapterFlag(overview, edgeCases), true);
  assert.equal(
    honorsProjectAdapterFlag(
      overview,
      edgeCases.replace("ignore `.agents/skills/olko-agents-optimizer/project.md` even if present", "still load the project adapter"),
    ),
    false,
  );
});
