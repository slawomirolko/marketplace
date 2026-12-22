import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const E2E_DIR = import.meta.dirname;
const APP_DIR = path.dirname(E2E_DIR);
const FACTORY_DIR = path.dirname(APP_DIR);
const OUT_DIR = path.join(E2E_DIR, "out");
const SERVER = path.join(FACTORY_DIR, "dist", "viewer-server.mjs");
const CYPRESS = path.join(APP_DIR, "node_modules", ".bin", "cypress");
const SCREENSHOTS_DIR = path.join(APP_DIR, "cypress", "screenshots");
const DEFAULT_PORT = 7395;
/** The specs in a stable order: the sessions spec needs no project, the optimizer tab needs the seeded project. */
const SPECS = [
  { name: "sessions.cy.js", file: "cypress/e2e/sessions.cy.js", seed: false },
  { name: "opencode.cy.js", file: "cypress/e2e/opencode.cy.js", seed: true },
];

const hasBrowser = (command) => {
  const probe = spawnSync(command, ["--version"], { stdio: "ignore" });
  return !probe.error && probe.status === 0;
};

/**
 * A real Chromium takes screenshots deterministically; headless Electron times out on a busy machine.
 * FACTORY_E2E_BROWSER overrides the choice, and without any installed browser Cypress keeps its own default.
 */
const BROWSER = process.env.FACTORY_E2E_BROWSER
  ?? (hasBrowser("chromium") ? "chromium" : hasBrowser("google-chrome") || hasBrowser("chrome") ? "chrome" : null);

const sleep = (milliseconds) => new Promise((resolve) => {
  setTimeout(resolve, milliseconds);
});

const portIsFree = (candidate) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.unref();
  probe.once("error", () => resolve(false));
  probe.listen(candidate, "127.0.0.1", () => {
    probe.close(() => resolve(true));
  });
});

const firstFreePort = async (start) => {
  for (let candidate = start; candidate < start + 30 && candidate < 65536; candidate += 1) {
    if (await portIsFree(candidate)) {
      return candidate;
    }
  }
  throw new Error(`no free port between ${start} and ${start + 29}`);
};

const fetchHealth = async (url, timeoutMs = 2000) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return response.json();
};

const waitForHealth = async (url, child, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await fetchHealth(url, 1000);
    } catch {
      if (child.exitCode !== null) {
        throw new Error(`the viewer exited with ${child.exitCode}`);
      }
      if (Date.now() > deadline) {
        throw new Error(`the viewer did not answer ${url} within ${timeoutMs} ms`);
      }
      await sleep(250);
    }
  }
};

const stopViewer = async (viewer) => {
  if (!viewer || viewer.exitCode !== null) {
    return;
  }
  viewer.kill("SIGTERM");
  const ended = await Promise.race([
    new Promise((resolve) => viewer.once("exit", () => resolve(true))),
    sleep(3000).then(() => false),
  ]);
  if (!ended && viewer.exitCode === null) {
    viewer.kill("SIGKILL");
  }
};

const countOf = (output, word) => {
  const match = output.match(new RegExp(`^\\s*(\\d+)\\s+${word}\\b`, "mi"));
  return match ? Number(match[1]) : null;
};

/** Runs one spec in its own Cypress process, forwards its output and reads the passing/failing counts from it. */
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

/** Registers the E2E project for the opencode spec, so its tab appears without a real project in the user's home. */
const seedProject = (tempHome, project) => {
  const registry = { schemaVersion: 1, roots: [], projects: [{ id: "e2e-project", path: path.resolve(project) }] };
  fs.writeFileSync(path.join(tempHome, "projects.json"), `${JSON.stringify(registry, null, 2)}\n`);
};

const listPngs = (dir) => fs.existsSync(dir)
  ? fs.readdirSync(dir, { recursive: true }).filter((entry) => typeof entry === "string" && entry.endsWith(".png")).map((entry) => path.join(dir, entry))
  : [];

/** Copies one spec's screenshots into the out folder before the next Cypress process clears them. */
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

const summaryOf = ({ status, port, screenshots, meta, specs }) => {
  const ok = status === 0 && (meta ? meta.ok !== false : true);
  return {
    title: "Viewer browser E2E",
    ok,
    ...(meta ? { passed: meta.passed, failed: meta.failed } : ok ? {} : { passed: 0, failed: 1 }),
    cypressStatus: status,
    port,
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

const main = async () => {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.rmSync(SCREENSHOTS_DIR, { recursive: true, force: true });

  const port = await firstFreePort(Number(process.env.FACTORY_E2E_PORT ?? DEFAULT_PORT) || DEFAULT_PORT);
  const base = `http://127.0.0.1:${port}`;
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "factory-e2e-home-"));
  const e2eProject = process.env.FACTORY_E2E_PROJECT;
  let viewer = null;
  let serverStderr = "";
  let status = 0;
  const specResults = [];
  const savedShots = [];

  try {
    const models = path.join(os.homedir(), ".skill-factory", "models.json");
    if (fs.existsSync(models)) {
      fs.copyFileSync(models, path.join(tempHome, "models.json"));
    }
    const childEnv = { ...process.env };
    delete childEnv.FACTORY_DATA_DIR;
    Object.assign(childEnv, {
      FACTORY_HOME_DIR: tempHome,
      FACTORY_WATCHES: "off",
      FACTORY_VIEWER_PORT: String(port),
      FACTORY_SESSION_POLL_MS: "60000",
    });
    viewer = spawn(process.execPath, [SERVER], {
      cwd: FACTORY_DIR,
      env: childEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    viewer.on("error", () => undefined);
    viewer.stderr.on("data", (chunk) => {
      serverStderr = (serverStderr + chunk).slice(-8000);
    });
    const health = await waitForHealth(`${base}/health`, viewer, 20000);
    if (health?.name !== "skill-factory-viewer") {
      throw new Error(`unexpected /health answer: ${JSON.stringify(health)}`);
    }
    console.log(`viewer ready on ${base}`);
    for (const spec of SPECS) {
      if (spec.seed && !e2eProject) {
        specResults.push({ name: spec.name, status: "skipped", passing: null, failing: null, reason: "FACTORY_E2E_PROJECT is not set", shots: [] });
        continue;
      }
      if (spec.seed) {
        seedProject(tempHome, e2eProject);
      }
      try {
        const result = await runCypress(port, spec);
        const shots = preserveScreenshots(spec);
        specResults.push({ ...result, shots: shots.map((entry) => entry.name) });
        savedShots.push(...shots);
        if (result.status !== 0) {
          status = 1;
        }
      } finally {
        if (spec.seed) {
          fs.rmSync(path.join(tempHome, "projects.json"), { force: true });
        }
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    status = 1;
  } finally {
    await stopViewer(viewer);
    try {
      fs.rmSync(tempHome, { recursive: true, force: true });
    } catch {
      // A leftover temporary home must not hide the Cypress result.
    }
  }

  const summary = summaryOf({ status, port, screenshots: savedShots, meta: readMeta(), specs: specResults });
  fs.writeFileSync(path.join(OUT_DIR, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  if (status !== 0 && serverStderr.trim()) {
    console.error(`viewer-server stderr:\n${serverStderr.trim().slice(-2000)}`);
  }
  process.exitCode = status;
};

if (!fs.existsSync(SERVER)) {
  console.error(`missing ${SERVER}: run \`cd factory && pnpm build\` first`);
  process.exitCode = 1;
} else if (!fs.existsSync(CYPRESS)) {
  console.error(`missing ${CYPRESS}: run \`cd factory && pnpm install\` first`);
  process.exitCode = 1;
} else {
  await main();
}
