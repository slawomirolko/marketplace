import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Renders the click-path mockup of a plan to one PNG per `data-step` screen, so the delivery phase can push a
 * plan walkthrough to the `e2e-screenshots` branch. It needs a local Chromium; without one it fails with the exact
 * error instead of skipping, because a missing walkthrough image must never be shipped as a fake one.
 */

const BROWSERS = ["chromium", "chromium-browser", "google-chrome"];

/** The `data-step` numbers of a preview in ascending order, each once. */
export function stepsOf(html) {
  return [...new Set([...String(html).matchAll(/data-step="(\d+)"/g)].map((match) => Number(match[1])))].sort((a, b) => a - b);
}

/** The browser command that renders one step: the preview opened with `?step=<n>`, and `step-<n>.png` as the screenshot. */
export function commandFor({ step, preview, out, browser }) {
  const number = typeof step === "number" ? step : (step?.step ?? step?.n ?? step?.number);
  const output = path.join(out ?? step?.outDir ?? step?.out, `step-${number}.png`);
  const target = `${pathToFileURL(preview).href}?step=${number}`;
  return [browser, "--headless", "--disable-gpu", "--hide-scrollbars", "--window-size=1280,620", `--screenshot=${output}`, target];
}

/** The first available browser: CHROME_PATH, then chromium, chromium-browser, google-chrome; null when none exists. */
export function findBrowser() {
  if (process.env.CHROME_PATH) {
    return process.env.CHROME_PATH;
  }
  for (const name of BROWSERS) {
    const probe = spawnSync(name, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (!probe.error && probe.status === 0) {
      return name;
    }
  }
  return null;
}

function flag(args, name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function main(args) {
  const preview = flag(args, "preview");
  const out = flag(args, "out");
  if (!preview || !out) {
    console.error("usage: node scripts/plan-shots.mjs --preview <plan>/ui/preview.html --out <folder>");
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(preview)) {
    console.error(`no preview at ${preview}`);
    process.exitCode = 1;
    return;
  }
  const browser = findBrowser();
  if (!browser) {
    console.error("no browser found: set CHROME_PATH or install chromium, chromium-browser or google-chrome");
    process.exitCode = 1;
    return;
  }
  const steps = stepsOf(fs.readFileSync(preview, "utf8"));
  if (steps.length === 0) {
    console.error(`no data-step screens in ${preview}`);
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(out, { recursive: true });
  for (const step of steps) {
    const command = commandFor({ step, preview, out, browser });
    const [program, ...rest] = command;
    const result = spawnSync(program, rest, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (result.error || result.status !== 0) {
      const detail = result.error?.message ?? (result.stderr || result.stdout || "").trim();
      console.error(`rendering step ${step} of ${preview} failed: ${detail}`);
      process.exitCode = 1;
      return;
    }
  }
  console.log(`rendered ${steps.length} screenshot(s) of ${preview} to ${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
