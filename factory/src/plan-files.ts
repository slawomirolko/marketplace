import fs from "node:fs";
import path from "node:path";

export interface PlanFiles {
  hasUi: boolean;
  htmlFile: string;
  hasLink: boolean;
  steps: number;
  arrows: number;
  zoomed: boolean;
  filtered: boolean;
  hasArchitecture: boolean;
  diagrams: number;
  ok: boolean;
}

const MERMAID_FENCE = /^\s*```\s*mermaid\b/;
const REQUIRED_DIAGRAMS = 2;

/** The first `## Goal`, `## UI` and `## Architecture` bodies of the plan, ignoring a heading inside a fenced code block. */
function sections(text: string): Map<string, { fenced: boolean; text: string }[]> {
  const found = new Map<string, { fenced: boolean; text: string }[]>();
  let name: string | null = null;
  let fenced = false;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) {
      if (name !== null) found.get(name)?.push({ fenced, text: line });
      fenced = !fenced;
      continue;
    }
    const heading = fenced ? null : /^##\s+(.+?)\s*$/.exec(line)?.[1] ?? null;
    if (heading !== null) {
      name = heading;
      if (!found.has(name)) found.set(name, []);
      continue;
    }
    if (name !== null) found.get(name)?.push({ fenced, text: line });
  }
  return found;
}

/** The first list item under `## Goal`: its text, or null when the section holds no list. */
function firstGoalItem(goal: { fenced: boolean; text: string }[]): string | null {
  return goal.find((line) => !line.fenced && /^\s*[-*]\s+/.test(line.text))?.text ?? null;
}

/** The `data-step` numbers of the preview in document order. */
function stepNumbers(html: string): number[] {
  return [...html.matchAll(/data-step="(\d+)"/g)].map((match) => Number(match[1]));
}

/** The full opening tag of each `data-step` screen, in document order. */
function stepTags(html: string): string[] {
  return [...html.matchAll(/<[^>]*\bdata-step="\d+"[^>]*>/g)].map((match) => match[0]);
}

/** The `data-arrow="next"` markers the preview carries. */
function arrowCount(html: string): number {
  return [...html.matchAll(/data-arrow="next"/g)].length;
}

/** The arrows between each consecutive pair of screens, and the arrows after the last screen. */
function arrowsBetweenSteps(html: string): { between: number[]; afterLast: number } {
  const steps = [...html.matchAll(/<[^>]*\bdata-step="\d+"[^>]*>/g)];
  const between: number[] = [];
  for (let index = 0; index < steps.length - 1; index += 1) {
    const rest = html.slice((steps[index]!.index ?? 0) + steps[index]![0].length, steps[index + 1]!.index ?? 0);
    between.push([...rest.matchAll(/data-arrow="next"/g)].length);
  }
  const last = steps.at(-1);
  const afterLast = last ? [...html.slice((last.index ?? 0) + last[0].length).matchAll(/data-arrow="next"/g)].length : 0;
  return { between, afterLast };
}

/** The fenced `mermaid` blocks a section opens, in document order. */
function mermaidDiagrams(section: { fenced: boolean; text: string }[]): number {
  return section.filter((line) => !line.fenced && MERMAID_FENCE.test(line.text)).length;
}

function ordered(steps: number[]): boolean {
  return steps.length >= 3 && steps.every((step, index) => step === index + 1);
}

/**
 * Reads the plan named by `planPath`, the click-path preview beside it and the architecture it carries. A UI
 * section that declares a change needs `ui/preview.html`, a preview link as the first `## Goal` item, three or
 * more ordered screens with one arrow between each pair, a zoom on the last screen and the step filter; every
 * plan needs `## Architecture` with at least two fenced `mermaid` diagrams.
 */
export function planFiles(planPath: string): PlanFiles {
  const plan = fs.readFileSync(planPath, "utf8");
  const found = sections(plan);
  const ui = found.get("UI") ?? [];
  const noUiChange = ui.some((line) => !line.fenced && line.text.trim() === "No UI change");
  const hasUi = found.has("UI") && !noUiChange;
  const goal = found.get("Goal") ?? [];
  const hasLink = /\]\(ui\/preview\.html\)/.test(firstGoalItem(goal) ?? "");
  const htmlFile = path.join(path.dirname(planPath), "ui", "preview.html");
  const exists = fs.existsSync(htmlFile);
  const html = exists ? fs.readFileSync(htmlFile, "utf8") : "";
  const numbers = stepNumbers(html);
  const arrows = arrowCount(html);
  const lastTag = stepTags(html).at(-1) ?? "";
  const zoomed = /data-zoom="last"/.test(lastTag);
  const filtered = /data-filter="step"/.test(html);
  const { between, afterLast } = arrowsBetweenSteps(html);
  const routed = between.length === numbers.length - 1 && between.every((count) => count === 1) && afterLast === 0;
  const hasArchitecture = found.has("Architecture");
  const diagrams = mermaidDiagrams(found.get("Architecture") ?? []);
  const previewReady = !hasUi || (exists && hasLink && ordered(numbers) && arrows === numbers.length - 1 && routed && zoomed && filtered);
  const architectureReady = hasArchitecture && diagrams >= REQUIRED_DIAGRAMS;
  return {
    hasUi,
    htmlFile,
    hasLink,
    steps: numbers.length,
    arrows,
    zoomed,
    filtered,
    hasArchitecture,
    diagrams,
    ok: previewReady && architectureReady,
  };
}

/** The exact reason a plan is not ready for the approval question, naming the missing architecture, path, link, step, zoom or filter. */
export function planFilesProblem(planPath: string, files: PlanFiles): string {
  const preview = path.join(path.dirname(planPath), "ui", "preview.html");
  if (!files.hasArchitecture) return `${planPath} has no ## Architecture section; add it with at least two fenced mermaid diagrams`;
  if (files.diagrams < REQUIRED_DIAGRAMS) return `The ## Architecture section of ${planPath} carries ${files.diagrams} fenced mermaid diagrams; it needs at least two`;
  if (!files.hasLink) return `The first list item under ## Goal carries no Markdown link to ui/preview.html; add it to ${planPath}`;
  if (!fs.existsSync(preview)) return `The UI plan has no preview file at ${preview}; create ui/preview.html beside the plan`;
  if (files.steps < 3) return `The preview ${preview} has ${files.steps} data-step screens; it needs at least three`;
  if (!ordered(stepNumbers(fs.readFileSync(preview, "utf8")))) return `The data-step screens of ${preview} are not 1..n in document order without a gap or repeat`;
  if (files.arrows !== files.steps - 1) return `The preview ${preview} has ${files.arrows} data-arrow="next" markers for ${files.steps} screens; it needs exactly one between each consecutive pair`;
  if (!files.zoomed) return `The last screen of ${preview} carries no data-zoom="last"`;
  if (!files.filtered) return `The preview ${preview} carries no data-filter="step" switch`;
  return `${planPath} is not ready for the approval question`;
}
