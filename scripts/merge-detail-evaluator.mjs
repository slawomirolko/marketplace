/**
 * Evaluator for the five-section detail of one merge row.
 *
 * The detail must always start with `Local change:`, then `Remote change:`, then `Differences:`, then
 * `Recommendation:`, and end with `Risk:`. The prose of each section must hold the agreed number of sentences:
 * 2-3 for the first two, 5-6 for the differences, exactly 1 for the recommendation and exactly 2 for the risk.
 * A section may carry indented evidence after its prose (conflict reasons, diff lines, drift warnings); the
 * evaluator ignores every line that starts with two spaces or is a diff marker, so the sentence count covers the
 * prose only.
 *
 * Content checks are deliberately cheap and deterministic: the local section must name the artifact or say it is
 * not installed, the remote section must mention the marketplace or the remote, the differences must name a file
 * of the item, the recommendation must name an action, and the risk must name a loss or a gain. The merge summary
 * writes the prose; this evaluator proves the shape and the required facts are there before the row can be
 * checked.
 *
 * Usage:
 *   node scripts/merge-detail-evaluator.mjs --detail <file|-> [--json]
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseFlags } from "./lib/cli.mjs";

export const SECTIONS = ["Local change", "Remote change", "Differences", "Recommendation", "Risk"];
/** The inclusive sentence count of each section's prose. */
export const SENTENCE_LIMITS = {
  "Local change": [2, 3],
  "Remote change": [2, 3],
  Differences: [5, 6],
  Recommendation: [1, 1],
  Risk: [2, 2],
};
const SECTION_LINE = /^(Local change|Remote change|Differences|Recommendation|Risk):\s*(.*)$/;
const EVIDENCE_LINE = /^\s{2,}|^[+-]{3}|^@@/;
const GAIN_OR_LOSS = /lost|lose|gained|gain|kept|nothing|no change|cost|saved|preserved/i;
const ACTION = /apply|merge|push|keep|review|check|install|align|do not|leave|send|select|skip|re-run|rerun|fix|resolve|open/i;

/** The prose of a section: its label line and every line that is not indented evidence. */
export function proseOf(section) {
  return section
    .split("\n")
    .filter((line) => line.trim() !== "" && !EVIDENCE_LINE.test(line))
    .join(" ")
    .trim();
}

/** The number of sentences in a text; a sentence ends at `.`, `!` or `?` before a space or the end. */
export function sentenceCount(text) {
  return (text.match(/[.!?](?=\s|$)/g) ?? []).length;
}

/**
 * Splits a detail into its sections, in order. Returns `{ sections, errors }`: `sections` maps a label to its
 * prose and evidence, and `errors` names a missing section, a repeated label, a wrong order or content before
 * the first label.
 */
export function parseDetail(detail) {
  const errors = [];
  const found = [];
  let current = null;
  for (const line of String(detail).split("\n")) {
    const match = line.match(SECTION_LINE);
    if (match) {
      current = { label: match[1], lines: [match[2]] };
      found.push(current);
      continue;
    }
    if (!current) {
      if (line.trim() !== "") {
        errors.push(`content before Local change: ${line.trim()}`);
      }
      continue;
    }
    current.lines.push(line);
  }
  const labels = found.map((section) => section.label);
  for (const label of SECTIONS) {
    const count = labels.filter((seen) => seen === label).length;
    if (count === 0) {
      errors.push(`missing section: ${label}`);
    } else if (count > 1) {
      errors.push(`repeated section: ${label}`);
    }
  }
  const ordered = labels.filter((label, index) => index === 0 || labels[index - 1] !== label);
  if (ordered.join("|") !== SECTIONS.join("|") && errors.every((error) => !error.startsWith("missing section"))) {
    errors.push(`wrong section order: ${ordered.join(" -> ")}`);
  }
  const sections = Object.fromEntries(found.map((section) => [section.label, section.lines.join("\n")]));
  return { sections, errors };
}

/**
 * Evaluates one detail. `context` may name the artifact (`name`) and the files of the item (`files`) so the
 * content checks can prove the prose talks about this row.
 */
export function evaluateDetail(detail, { name, files = [] } = {}) {
  const { sections, errors } = parseDetail(detail);
  const result = [...errors];
  for (const label of SECTIONS) {
    const section = sections[label];
    if (section === undefined) {
      continue;
    }
    const prose = proseOf(section);
    if (prose === "") {
      result.push(`${label}: the prose is empty`);
      continue;
    }
    const count = sentenceCount(prose);
    const [min, max] = SENTENCE_LIMITS[label];
    if (count < min || count > max) {
      result.push(`${label}: expected ${min}-${max} sentences, found ${count}`);
    }
  }
  const local = proseOf(sections["Local change"] ?? "");
  const remote = proseOf(sections["Remote change"] ?? "");
  const differences = proseOf(sections.Differences ?? "");
  const recommendation = proseOf(sections.Recommendation ?? "");
  const risk = proseOf(sections.Risk ?? "");
  if (name && local !== "" && !local.includes(name)) {
    result.push(`Local change: does not name ${name}`);
  }
  if (remote !== "" && !/marketplace|remote/i.test(remote)) {
    result.push("Remote change: does not mention the marketplace or the remote");
  }
  const namedFile = files.some((file) => differences.includes(file));
  if (files.length > 0 && differences !== "" && !namedFile) {
    result.push("Differences: does not name a changed file or say that no file differs");
  }
  if (recommendation !== "" && !ACTION.test(recommendation)) {
    result.push("Recommendation: does not name an action");
  }
  if (risk !== "" && !GAIN_OR_LOSS.test(risk)) {
    result.push("Risk: does not name a loss or a gain");
  }
  return { ok: result.length === 0, errors: result };
}

/** The evaluated details of a summary: the rows that carry a detail evaluation, with source rows skipped. */
export function evaluateSummary(summary) {
  const evaluated = summary.items.filter((item) => item.detailEvaluation);
  const items = evaluated.map((item) => ({ id: item.id, ...item.detailEvaluation }));
  const skipped = summary.items.filter((item) => !item.detailEvaluation).map((item) => item.id);
  return { ok: items.every((item) => item.ok), items, ...(skipped.length > 0 ? { skipped } : {}) };
}

function main() {
  const options = parseFlags(process.argv.slice(2), { values: { "--detail": "detail" }, switches: { "--json": "json" } });
  if (!options.detail) {
    throw new Error("Missing --detail <file|->");
  }
  const detail = options.detail === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(path.resolve(options.detail), "utf8");
  const result = evaluateDetail(detail);
  console.log(options.json ? JSON.stringify(result, null, 2) : result.ok ? "ok" : result.errors.join("\n"));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
