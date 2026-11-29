import assert from "node:assert/strict";
import test from "node:test";
import { evaluateDetail, parseDetail, proseOf, sentenceCount, SECTIONS } from "./merge-detail-evaluator.mjs";

const VALID = [
  "Local change: The project copy of skill sample changes SKILL.md from base version 1.0.0. The change is portable. The adapter stays out of the comparison.",
  "Remote change: The marketplace remote changes SKILL.md from 1.0.0 to 1.1.0. The newest commit is abc1234.",
  "Differences: The comparison covers 1 file: SKILL.md. Local changes touch SKILL.md; remote changes touch SKILL.md. The merge is clean for SKILL.md. No conflict remains. The proposed copy holds 1 file and leaves out the adapter files. The front matter version is 1.1.0; the registry version line is written.",
  "Recommendation: Apply it to take the newer marketplace version.",
  "Risk: The update loses any local text that is not in the adapter. The gain is the marketplace fix and the new version.",
].join("\n");

function detail(overrides = {}) {
  const lines = VALID.split("\n");
  return lines.map((line) => (overrides[line.split(":")[0]] ? `${line.split(":")[0]}: ${overrides[line.split(":")[0]]}` : line)).join("\n");
}

test("a well-formed five-section detail passes and names the artifact and its file", () => {
  const result = evaluateDetail(VALID, { name: "sample", files: ["SKILL.md"] });
  assert.deepEqual(result, { ok: true, errors: [] });
  assert.deepEqual(SECTIONS, ["Local change", "Remote change", "Differences", "Recommendation", "Risk"]);
  assert.equal(sentenceCount(proseOf("Local change: One. Two.")), 2);
});

test("a missing Recommendation or Risk, and a wrong order, are named", () => {
  const withoutRecommendation = VALID.split("\n").filter((line) => !line.startsWith("Recommendation:")).join("\n");
  assert.match(evaluateDetail(withoutRecommendation).errors.join(" "), /missing section: Recommendation/);
  const withoutRisk = VALID.split("\n").filter((line) => !line.startsWith("Risk:")).join("\n");
  assert.match(evaluateDetail(withoutRisk).errors.join(" "), /missing section: Risk/);
  const swapped = VALID.split("\n");
  [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
  assert.match(evaluateDetail(swapped.join("\n")).errors.join(" "), /wrong section order/);
});

test("the sentence limits are enforced for every section", () => {
  assert.match(evaluateDetail(detail({ "Local change": "Only one sentence." })).errors.join(" "), /Local change: expected 2-3 sentences, found 1/);
  assert.match(evaluateDetail(detail({ "Remote change": "One. Two. Three. Four." })).errors.join(" "), /Remote change: expected 2-3 sentences, found 4/);
  assert.match(evaluateDetail(detail({ Differences: "One. Two. Three." })).errors.join(" "), /Differences: expected 5-6 sentences, found 3/);
  assert.match(evaluateDetail(detail({ Recommendation: "Apply it. Then check it." })).errors.join(" "), /Recommendation: expected 1-1 sentences, found 2/);
  assert.match(evaluateDetail(detail({ Risk: "One sentence only." })).errors.join(" "), /Risk: expected 2-2 sentences, found 1/);
});

test("content checks name the artifact, the remote, a file, an action and a loss or a gain", () => {
  assert.match(evaluateDetail(VALID, { name: "other", files: [] }).errors.join(" "), /Local change: does not name other/);
  assert.match(evaluateDetail(detail({ "Remote change": "Something changed somewhere. It is newer." }), { files: ["SKILL.md"] }).errors.join(" "), /Remote change: does not mention the marketplace or the remote/);
  assert.match(evaluateDetail(detail({ Differences: "The comparison covers 1 file. Local changes touch it; remote changes touch it. The merge is clean. No conflict remains. The proposed copy holds 1 file and leaves out the adapter files. The version is written." }), { files: ["SKILL.md"] }).errors.join(" "), /Differences: does not name a changed file/);
  assert.match(evaluateDetail(detail({ Recommendation: "This row is ready." })).errors.join(" "), /Recommendation: does not name an action/);
  assert.match(evaluateDetail(detail({ Risk: "Something may happen. Something else may happen." })).errors.join(" "), /Risk: does not name a loss or a gain/);
});

test("indented evidence is ignored by the sentence count and content before the first label is refused", () => {
  const withEvidence = VALID.replace("The front matter version is 1.1.0; the registry version line is written.", "The front matter version is 1.1.0; the registry version line is written.\n  Merged cleanly: SKILL.md (upstream)\n    @@ -1 +1 @@\n    -old. line\n    +new. line");
  assert.equal(evaluateDetail(withEvidence, { name: "sample", files: ["SKILL.md"] }).ok, true);
  const parsed = parseDetail(`stray text\n${VALID}`);
  assert.match(parsed.errors.join(" "), /content before Local change/);
});

test("a repeated section label is refused", () => {
  const repeated = `${VALID}\nLocal change: A second local section. It is wrong.`;
  assert.match(evaluateDetail(repeated).errors.join(" "), /repeated section: Local change/);
});
