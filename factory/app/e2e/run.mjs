import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const E2E_DIR = import.meta.dirname;
const APP_DIR = path.dirname(E2E_DIR);
const OUT_DIR = path.join(E2E_DIR, "out");
const CYPRESS = path.join(APP_DIR, "node_modules", ".bin", "cypress");
const SCREENSHOTS_DIR = path.join(APP_DIR, "cypress", "screenshots");
const DEFAULT_VIEWER_PORT = 7340;
const VIEWER_HEALTH = "skill-factory-viewer";

export const SPECS = [
  { name: "sessions.cy.js", file: "cypress/e2e/sessions.cy.js" },
  { name: "opencode.cy.js", file: "cypress/e2e/opencode.cy.js" },
];

const hasBrowser = (command) => {
  const probe = spawnSync(command, ["--version"], { stdio: "ignore" });
  return !probe.error && probe.status === 0;
};

const BROWSER = process.env.FACTORY_E2E_BROWSER
  ?? (hasBrowser("chromium") ? "chromium" : hasBrowser("google-chrome") || hasBrowser("chrome") ? "chrome" : null);

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

export const resolveTarget = (env = process.env, home = os.homedir()) => {
  const rawPort = env.FACTORY_VIEWER_PORT;
  const port = rawPort === undefined || rawPort === "" ? DEFAULT_VIEWER_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`FACTORY_VIEWER_PORT must be a TCP port, got ${JSON.stringify(rawPort)}`);
  }
  const dataDir = path.resolve(env.FACTORY_DATA_DIR ?? env.FACTORY_HOME_DIR ?? path.join(home, ".skill-factory"));
  return { url: `http://127.0.0.1:${port}`, port, dataDir };
};

export const verifyRealViewer = async (target, fetchImpl = fetch) => {
  let health;
  try {
    const response = await fetchImpl(`${target.url}/health`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) {
      throw new Error(`GET /health answered ${response.status}`);
    }
    health = await response.json();
  } catch (error) {
    throw new Error(
      `the real viewer-server is not running at ${target.url} (${errorMessage(error)}). Start it with \`node factory/dist/viewer-server.mjs\` with FACTORY_VIEWER_PORT=${target.port} and FACTORY_DATA_DIR=${target.dataDir}.`,
    );
  }
  if (health?.name !== VIEWER_HEALTH || health?.dataDir !== target.dataDir) {
    throw new Error(
      `${target.url}/health answered ${JSON.stringify(health)}; expected the real viewer-server with name "${VIEWER_HEALTH}" and dataDir "${target.dataDir}"`,
    );
  }
  let projects;
  try {
    const response = await fetchImpl(`${target.url}/viewer/api/projects`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      throw new Error(`GET /viewer/api/projects answered ${response.status}`);
    }
    const body = await response.json();
    projects = Array.isArray(body?.projects) ? body.projects : [];
  } catch (error) {
    throw new Error(`cannot list registered projects from ${target.url}: ${errorMessage(error)}`);
  }
  if (projects.length === 0 || projects[0]?.exists !== true) {
    throw new Error(`${target.url} serves ${target.dataDir} but has no existing first registered project; register a real project before the browser E2E`);
  }
  return { health, project: projects[0].id };
};

const countOf = (output, word) => {
  const match = output.match(new RegExp(`^\\s*(\\d+)\\s+${word}\\b`, "mi"));
  return match ? Number(match[1]) : null;
};

const runCypress = (port, spec) => new Promise((resolve) => {
  const args = ["run", "--spec", spec.file, ...(BROWSER ? ["--browser", BROWSER] : []), "--config", `baseUrl=http://127.0.0.1:${port}`];
  const child = spawn(CYPRESS, args, {
    cwd: APP_DIR,
    env: { ...process.env, CYPRESS_BASE_URL: `http://127.0.0.1:${port}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const forward = (chunk, stream) => {
    output += chunk.toString();
    stream.write(chunk);
  };
  child.stdout.on("data", (chunk) => forward(chunk, process.stdout));
  child.stderr.on("data", (chunk) => forward(chunk, process.stderr));
  const resultOf = (status) => {
    const passing = countOf(output, "passing");
    return { name: spec.name, status, passing, failing: countOf(output, "failing") ?? (passing === null ? null : 0) };
  };
  child.on("error", (error) => {
    console.error(`cypress could not start for ${spec.name}: ${error.message}`);
    resolve(resultOf(1));
  });
  child.on("exit", (code, signal) => {
    resolve(resultOf(code ?? (signal ? 1 : 0)));
  });
});

const listPngs = (dir) => fs.existsSync(dir)
  ? fs.readdirSync(dir, { recursive: true }).filter((entry) => typeof entry === "string" && entry.endsWith(".png")).map((entry) => path.join(dir, entry))
  : [];

const preserveScreenshots = (spec) => listPngs(path.join(SCREENSHOTS_DIR, spec.name)).map((file) => {
  const name = path.basename(file);
  const target = path.join(OUT_DIR, name);
  fs.copyFileSync(file, target);
  return { name, bytes: fs.statSync(target).size };
});

const readMeta = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(OUT_DIR, "meta.json"), "utf8"));
  } catch {
    return null;
  }
};

const summaryOf = ({ status, target, screenshots, meta, specs }) => {
  const ok = status === 0 && (meta ? meta.ok !== false : true);
  return {
    title: "Viewer browser E2E",
    ok,
    ...(meta ? { passed: meta.passed, failed: meta.failed } : ok ? {} : { passed: 0, failed: 1 }),
    cypressStatus: status,
    port: target?.port ?? null,
    dataDir: target?.dataDir ?? null,
    specs,
    session: meta?.session ?? null,
    runId: meta?.runId ?? null,
    runStatus: meta?.runStatus ?? null,
    assertions: meta?.assertions ?? [],
    shots: screenshots.map((entry) => entry.name),
    screenshots,
    interface: meta?.interface ?? null,
    apiCalls: [],
    pageErrors: [],
  };
};

export const main = async () => {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.rmSync(SCREENSHOTS_DIR, { recursive: true, force: true });

  let status = 0;
  let target = null;
  const specResults = [];
  const savedShots = [];

  try {
    target = resolveTarget();
    const verified = await verifyRealViewer(target);
    console.log(`real viewer ready on ${target.url} (data ${target.dataDir}, project ${verified.project})`);
    for (const spec of SPECS) {
      const result = await runCypress(target.port, spec);
      const shots = preserveScreenshots(spec);
      specResults.push({ ...result, shots: shots.map((entry) => entry.name) });
      savedShots.push(...shots);
      if (result.status !== 0) {
        status = 1;
      }
    }
  } catch (error) {
    console.error(errorMessage(error));
    status = 1;
  }

  const summary = summaryOf({ status, target, screenshots: savedShots, meta: readMeta(), specs: specResults });
  fs.writeFileSync(path.join(OUT_DIR, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = status;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(CYPRESS)) {
    console.error(`missing ${CYPRESS}: run \`cd factory && pnpm install\` first`);
    process.exitCode = 1;
  } else {
    await main();
  }
}
