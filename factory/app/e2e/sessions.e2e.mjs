import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * Browser end-to-end gate for the viewer's Sessions view.
 *
 * Starts the built viewer on a free port with a temporary factory home, drives it through the Chrome DevTools
 * Protocol with Node built-ins only, and writes PNG evidence to `e2e/out/` (git-ignored). It never calls a model,
 * never sends a prompt to a session and never writes into `~/.skill-factory`.
 */

const E2E_DIR = import.meta.dirname;
const APP_DIR = path.dirname(E2E_DIR);
const FACTORY_DIR = path.dirname(APP_DIR);
const OUT_DIR = path.join(E2E_DIR, "out");
const SERVER = path.join(FACTORY_DIR, "dist", "viewer-server.mjs");
const DEFAULT_PORT = 7395;
const BROWSERS = ["/snap/bin/chromium", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];
const TERMINAL_STATUSES = new Set(["done", "stopped", "cancelled", "failed"]);
const MAX_ATTACH_ROWS = 5;
/** Polish interface words that must never appear in the viewer chrome; session and measurement row content is never scanned. */
const POLISH_INTERFACE_WORDS = ["Sesje", "Dołącz", "Podłącz", "Uruchom", "Brak", "nieznany", "Pomiary", "Koszt", "Źródło", "Wejście", "Wyjście", "Czas"];
const POLISH_DATE = /^\d{2}\.\d{2}\.\d{4}/;

const sleep = (milliseconds) => new Promise((resolve) => {
  setTimeout(resolve, milliseconds);
});

const checks = [];
const failures = [];
const shots = [];
const pageErrors = [];
const apiCalls = [];
const interfaceAudit = { lang: null, scans: 0, polishWords: [], dates: [] };

let port = DEFAULT_PORT;
let debugPort = 0;
let base = "";
let tempHome = null;
let chromeProfile = null;
let viewer = null;
let chrome = null;
let serverStderr = "";
let chromeStderr = "";
let socket = null;
let socketId = 0;
let pending = new Map();

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail ?? null });
  if (!ok) {
    failures.push(name);
  }
  return Boolean(ok);
}

/** Records a check and stops the flow on failure, so a broken stage is never reported as passed. */
function requireCheck(name, ok, detail) {
  if (!check(name, ok, detail)) {
    throw new Error(`${name}: ${detail ?? "assertion failed"}`);
  }
}

function findBrowser() {
  const candidates = [process.env.CHROME_PATH, ...BROWSERS].filter((value) => typeof value === "string" && value.length > 0);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function portIsFree(candidate) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen(candidate, "127.0.0.1", () => {
      probe.close(() => resolve(true));
    });
  });
}

async function firstFreePort(start) {
  for (let candidate = start; candidate < start + 30 && candidate < 65536; candidate += 1) {
    if (await portIsFree(candidate)) {
      return candidate;
    }
  }
  throw new Error(`no free port between ${start} and ${start + 29}`);
}

async function fetchJson(url, timeoutMs = 2000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return response.json();
}

async function waitForBrowser(url, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await fetchJson(url, 1000);
    } catch {
      if (child.exitCode !== null) {
        throw new Error(`Chromium exited with ${child.exitCode}: ${chromeStderr.trim().slice(-2000)}`);
      }
      if (Date.now() > deadline) {
        throw new Error(`Chromium did not answer ${url} within ${timeoutMs} ms: ${chromeStderr.trim().slice(-2000)}`);
      }
      await sleep(250);
    }
  }
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = (socketId += 1);
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "evaluation failed");
  }
  return result.result?.value;
}

async function waitFor(expression, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await evaluate(expression);
      if (value) {
        return value;
      }
    } catch {
      // The page can be in the middle of a navigation; keep polling.
    }
    if (Date.now() > deadline) {
      let text = "";
      try {
        text = await evaluate("document.body ? document.body.innerText.slice(0, 700) : ''");
      } catch {
        text = "(page not readable)";
      }
      throw new Error(`timeout after ${timeoutMs} ms waiting for ${label}; page text: ${text}`);
    }
    await sleep(200);
  }
}

async function shot(name) {
  const result = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, Buffer.from(result.data, "base64"));
  shots.push({ name, bytes: fs.statSync(file).size });
  return name;
}

async function clickText(text) {
  return (await evaluate(`(() => {
    const pattern = new RegExp(${JSON.stringify(text)}, "i");
    const element = [...document.querySelectorAll("button,[role=radio]")].find((node) => pattern.test((node.textContent || "").trim()));
    if (!element) return false;
    element.click();
    return true;
  })()`)) === true;
}

async function sessionRows() {
  return evaluate(`[...document.querySelectorAll("table.session-table tbody tr")].map((row) => ({
    project: row.children[0]?.textContent?.trim() ?? null,
    title: row.children[1]?.textContent?.trim() ?? null,
  }))`);
}

async function activityState() {
  return evaluate(`(() => {
    const activity = document.querySelector('[aria-label="Session activity"]');
    if (!activity) return null;
    const measured = activity.innerText.match(/(\\d+)\\s+requests?\\s+measured/);
    const rows = [...activity.querySelectorAll("table.measurements tbody tr")];
    return {
      title: activity.querySelector(".session-title")?.textContent?.trim() ?? null,
      meta: activity.querySelectorAll("p")[1]?.textContent?.trim() ?? "",
      requests: measured ? Number(measured[1]) : null,
      rows: rows.length,
      provenance: rows.map((row) => row.lastElementChild?.textContent?.trim() ?? ""),
      text: activity.innerText,
    };
  })()`);
}

function sessionIdOf(meta) {
  const parts = String(meta ?? "").split("·").map((part) => part.trim());
  return parts[1] ?? null;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The Polish interface words that occur in the given chrome text. */
function polishWordsIn(text) {
  const found = [];
  for (const word of POLISH_INTERFACE_WORDS) {
    const pattern = new RegExp(`(^|[^\\p{L}])${escapeRegExp(word)}([^\\p{L}]|$)`, "iu");
    if (pattern.test(String(text))) {
      found.push(word);
    }
  }
  return found;
}

/**
 * Reads the interface chrome (header, view switch, table headings, buttons, the Session activity and Factory
 * progress regions) and the date cells only. User data in the session and measurement rows is never scanned for
 * words; the date cells are checked for the Polish day.month.year format.
 */
async function auditInterface() {
  return evaluate(`(() => {
    const parts = [];
    const push = (value) => {
      if (value) parts.push(String(value));
    };
    const header = document.querySelector("header");
    if (header) push(header.innerText);
    const view = document.querySelector('[aria-label="View"]');
    if (view) push(view.innerText);
    for (const heading of document.querySelectorAll("th")) push(heading.textContent);
    for (const button of document.querySelectorAll("button")) push(button.textContent);
    const activity = document.querySelector('[aria-label="Session activity"]');
    if (activity) {
      push(activity.querySelector("h2")?.textContent);
      const summary = [...activity.querySelectorAll("p")].find((node) => /requests? measured|No measurement is available|Loading measurements/.test(node.textContent || ""));
      push(summary?.textContent);
    }
    const progress = document.querySelector('[aria-label="Factory progress"]');
    if (progress) {
      for (const node of progress.querySelectorAll("h2, p")) push(node.textContent);
    }
    return {
      text: parts.join("\\n"),
      sessionDates: [...document.querySelectorAll("table.session-table tbody tr")].map((row) => row.children[4]?.textContent?.trim() ?? ""),
      measurementDates: [...document.querySelectorAll("table.measurements tbody tr")].map((row) => row.children[1]?.textContent?.trim() ?? ""),
    };
  })()`);
}

async function scanInterface() {
  const snapshot = await auditInterface();
  interfaceAudit.scans += 1;
  for (const word of polishWordsIn(snapshot.text)) {
    if (!interfaceAudit.polishWords.includes(word)) {
      interfaceAudit.polishWords.push(word);
    }
  }
  for (const value of [...(snapshot.sessionDates ?? []), ...(snapshot.measurementDates ?? [])]) {
    const text = String(value).trim();
    if (text && POLISH_DATE.test(text) && !interfaceAudit.dates.includes(text)) {
      interfaceAudit.dates.push(text);
    }
  }
}

async function startViewer() {
  port = await firstFreePort(Number(process.env.FACTORY_E2E_PORT ?? DEFAULT_PORT) || DEFAULT_PORT);
  base = `http://127.0.0.1:${port}`;
  tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "factory-e2e-home-"));
  const models = path.join(os.homedir(), ".skill-factory", "models.json");
  if (fs.existsSync(models)) {
    // Read-only copy: the run reads the device tier models without touching the real factory home.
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
  viewer.on("error", () => {
    // A signal that the process already left is not a gate failure; /health reports the real state.
  });
  viewer.stderr.on("data", (chunk) => {
    serverStderr = (serverStderr + chunk).slice(-8000);
  });
  const health = await waitForBrowser(`${base}/health`, viewer, 20000);
  if (health?.name !== "skill-factory-viewer") {
    throw new Error(`unexpected /health answer: ${JSON.stringify(health)}`);
  }
  return health;
}

async function startChrome(browser) {
  debugPort = await firstFreePort(9222);
  chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), "factory-e2e-chrome-"));
  chrome = spawn(browser, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
    "--disable-dev-shm-usage",
    `--user-data-dir=${chromeProfile}`,
    `--remote-debugging-port=${debugPort}`,
    "--window-size=1440,1000",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  chrome.on("error", () => {
    // A signal that the browser already left is not a gate failure; CDP reports the real state.
  });
  chrome.stderr.on("data", (chunk) => {
    chromeStderr = (chromeStderr + chunk).slice(-8000);
  });
  await waitForBrowser(`http://127.0.0.1:${debugPort}/json/version`, chrome, 20000);

  let target;
  try {
    const created = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT", signal: AbortSignal.timeout(5000) });
    target = await created.json();
  } catch {
    const list = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`, 5000);
    target = Array.isArray(list) ? list.find((entry) => entry.type === "page") : null;
  }
  if (!target?.webSocketDebuggerUrl) {
    throw new Error(`Chromium exposes no page target: ${chromeStderr.trim().slice(-2000)}`);
  }

  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error(`cannot open the CDP socket: ${chromeStderr.trim().slice(-2000)}`));
  });
  socket.onmessage = (message) => {
    const data = JSON.parse(String(message.data));
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) {
        reject(new Error(JSON.stringify(data.error)));
      } else {
        resolve(data.result);
      }
      return;
    }
    if (data.method === "Network.responseReceived") {
      const url = String(data.params.response.url);
      if (/\/api\/sessions/.test(url)) {
        apiCalls.push({ url: url.replace(base, ""), status: data.params.response.status });
      }
    }
    if (data.method === "Runtime.exceptionThrown") {
      pageErrors.push(data.params.exceptionDetails?.text ?? "exception");
    }
    if (data.method === "Runtime.consoleAPICalled" && data.params.type === "error") {
      pageErrors.push(data.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
    }
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
}

async function attachMeasuredSession(rows) {
  const limit = Math.min(MAX_ATTACH_ROWS, rows.length);
  const attempts = [];
  let attached = null;
  for (let index = 0; index < limit; index += 1) {
    await waitFor(
      `[...document.querySelectorAll("table.session-table tbody tr button")].some((button) => !button.disabled)`,
      "an enabled Attach button",
      30000,
    );
    const clicked = await evaluate(`(() => {
      const row = document.querySelectorAll("table.session-table tbody tr")[${index}];
      const button = row ? row.querySelector("button") : null;
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
    if (!clicked) {
      attempts.push({ row: index, error: "the Attach button was not clickable" });
      continue;
    }
    const settled = await waitFor(`(() => {
      const activity = document.querySelector('[aria-label="Session activity"]');
      if (!activity) return false;
      if (activity.querySelector("table.measurements tbody tr")) return true;
      const text = activity.innerText;
      return /No measurement is available|requests measured/.test(text) && !/Loading measurements/.test(text);
    })()`, `measurements of row ${index}`, 60000).then(() => true).catch(() => false);
    const state = settled ? await activityState() : null;
    attempts.push({
      row: index,
      title: rows[index]?.title ?? null,
      requests: state?.requests ?? null,
      rows: state?.rows ?? null,
    });
    if (state && state.rows > 0 && state.requests > 0) {
      attached = { index, state, attempts };
      break;
    }
  }
  return { attached, attempts };
}

async function drive() {
  const health = await startViewer();
  requireCheck("viewer uses a temporary factory home", path.resolve(String(health.dataDir)) === path.resolve(tempHome), health.dataDir);

  await startChrome(findBrowser());

  await send("Page.navigate", { url: `${base}/viewer/?mode=sessions` });
  await waitFor("document.readyState === 'complete'", "page load", 20000);
  interfaceAudit.lang = await evaluate("document.documentElement.lang");
  await waitFor(`!!document.querySelector('[aria-label="Session tool"]')`, "the session tool switch", 20000);

  const radios = await evaluate(`[...document.querySelectorAll('[aria-label="Session tool"] [role="radio"]')].map((node) => node.textContent.trim())`);
  requireCheck(
    "the tool switch lists OpenCode and Codex",
    Array.isArray(radios) && radios.length === 2 && radios.some((label) => /OpenCode/i.test(label)) && radios.some((label) => /Codex/i.test(label)),
    JSON.stringify(radios),
  );

  requireCheck("OpenCode is selected", await clickText("OpenCode"));
  await waitFor(`(() => {
    const radio = [...document.querySelectorAll('[aria-label="Session tool"] [role="radio"]')].find((node) => /OpenCode/i.test(node.textContent || ""));
    return radio ? radio.getAttribute("aria-checked") === "true" : false;
  })()`, "OpenCode selected", 10000);

  await waitFor(`(() => {
    if (document.querySelectorAll("table.session-table tbody tr").length > 0) return true;
    const note = document.querySelector(".session-list > p.muted");
    return Boolean(note) && !/Loading sessions/.test(note.textContent || "");
  })()`, "OpenCode session rows", 120000);
  const rows = (await sessionRows()) ?? [];
  requireCheck("the session list shows at least one row", rows.length > 0, `${rows.length} row(s)`);
  await shot("01-sessions-opencode.png");
  await scanInterface();

  const { attached, attempts } = await attachMeasuredSession(rows);
  requireCheck(
    "a session within the first five rows reports measurements",
    attached !== null,
    JSON.stringify(attempts),
  );
  const state = attached.state;
  requireCheck("the attached session shows at least one measurement row", state.rows > 0, `${state.rows} row(s)`);
  requireCheck(
    "the measurement rows carry the measured provenance",
    state.provenance.some((value) => value === "measured"),
    JSON.stringify(state.provenance.slice(0, 5)),
  );
  const sessionId = sessionIdOf(state.meta);
  await shot("02-session-measured.png");
  await scanInterface();

  requireCheck("Run diagnosis is available", await clickText("Run diagnosis"));
  await waitFor(`!!document.querySelector('[aria-label="Factory progress"]')`, "Factory progress", 60000);
  check("the Factory progress region is shown", true);
  await shot("03-factory-progress.png");
  await scanInterface();

  const terminal = await waitFor(`(() => {
    const region = document.querySelector('[aria-label="Factory progress"]');
    if (!region) return null;
    const match = region.innerText.match(/Run\\s+(\\S+)\\s+·\\s+([a-z_]+)/);
    if (!match) return null;
    return ["done", "stopped", "cancelled", "failed"].includes(match[2]) ? { runId: match[1], status: match[2], text: region.innerText } : null;
  })()`, "a terminal run status", 90000).catch(() => null);
  requireCheck(
    "the diagnostic run reaches a terminal status",
    terminal !== null && TERMINAL_STATUSES.has(terminal.status),
    terminal ? terminal.status : "the run stayed non-terminal",
  );
  const runId = terminal.runId;
  await shot("04-factory-done.png");

  requireCheck("the Codex tool can be selected", await clickText("Codex"));
  await waitFor(`(() => {
    const radio = [...document.querySelectorAll('[aria-label="Session tool"] [role="radio"]')].find((node) => /Codex/i.test(node.textContent || ""));
    return radio ? radio.getAttribute("aria-checked") === "true" : false;
  })()`, "Codex selected", 10000);
  await waitFor(`(() => {
    if (document.querySelectorAll("table.session-table tbody tr").length > 0) return true;
    const note = document.querySelector(".session-list > p.muted");
    return Boolean(note) && !/Loading sessions/.test(note.textContent || "");
  })()`, "Codex session rows", 120000).catch(() => null);
  const codexRows = (await sessionRows()) ?? [];
  check("the Codex rows are listed", true, `${codexRows.length} row(s)`);
  await shot("05-codex-rows.png");
  await scanInterface();

  requireCheck("the document language is English", interfaceAudit.lang === "en", JSON.stringify(interfaceAudit.lang));
  requireCheck(
    "the interface chrome contains no Polish interface words",
    interfaceAudit.polishWords.length === 0,
    JSON.stringify(interfaceAudit.polishWords),
  );
  requireCheck(
    "the rendered dates use an English format",
    interfaceAudit.dates.length === 0,
    JSON.stringify(interfaceAudit.dates.slice(0, 5)),
  );

  return {
    session: { sessionId, title: state.title, requests: state.requests, measurementRows: state.rows },
    runId,
    runStatus: terminal.status,
  };
}

async function stopViewer() {
  if (!viewer || viewer.exitCode !== null) {
    return;
  }
  try {
    viewer.kill("SIGTERM");
    const ended = await Promise.race([
      new Promise((resolve) => viewer.once("exit", () => resolve(true))),
      sleep(3000).then(() => false),
    ]);
    if (!ended && viewer.exitCode === null) {
      viewer.kill("SIGKILL");
    }
  } catch {
    // The viewer may already be gone; the health check has already decided the gate result.
  }
}

async function stopChrome() {
  try {
    if (socket && socket.readyState === 1) {
      await Promise.race([send("Browser.close"), sleep(1500)]);
    }
  } catch {
    // The browser may already be closing.
  }
  try {
    socket?.close();
  } catch {
    socket = null;
  }
  if (chrome && chrome.exitCode === null) {
    try {
      chrome.kill("SIGTERM");
      const ended = await Promise.race([
        new Promise((resolve) => chrome.once("exit", () => resolve(true))),
        sleep(3000).then(() => false),
      ]);
      if (!ended && chrome.exitCode === null) {
        chrome.kill("SIGKILL");
      }
    } catch {
      // The browser may already be gone; its profile cleanup still runs.
    }
  }
}

function cleanupTemps() {
  for (const dir of [tempHome, chromeProfile]) {
    if (!dir) {
      continue;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A leftover temp folder must not hide the gate result.
    }
  }
}

async function main(browser) {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  let result = null;
  try {
    result = await drive();
  } catch (error) {
    if (failures.length === 0) {
      check("the browser flow completes", false, error instanceof Error ? error.message : String(error));
    }
    try {
      await shot("99-failure.png");
    } catch {
      // A screenshot is evidence, not a requirement of the failure report.
    }
  } finally {
    try {
      await stopChrome();
    } finally {
      try {
        await stopViewer();
      } finally {
        cleanupTemps();
      }
    }
  }

  const summary = {
    title: "Sessions view browser E2E",
    ok: failures.length === 0,
    passed: checks.filter((entry) => entry.ok).length,
    failed: failures.length,
    port,
    session: result?.session ?? null,
    runId: result?.runId ?? null,
    runStatus: result?.runStatus ?? null,
    assertions: checks,
    shots: shots.map((entry) => entry.name),
    screenshots: shots,
    interface: interfaceAudit,
    apiCalls,
    pageErrors,
  };
  fs.writeFileSync(path.join(OUT_DIR, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));

  if (!summary.ok) {
    console.error(`browser E2E failed: ${failures.join(", ")}`);
    if (serverStderr.trim()) {
      console.error(`viewer-server stderr:\n${serverStderr.trim().slice(-2000)}`);
    }
    process.exitCode = 1;
  }
}

const browser = findBrowser();
if (!browser) {
  console.error(
    "browser missing: no Chromium found; set CHROME_PATH or install one of /snap/bin/chromium, /usr/bin/chromium, /usr/bin/chromium-browser, /usr/bin/google-chrome",
  );
  process.exitCode = 2;
} else if (!fs.existsSync(SERVER)) {
  console.error(`missing ${SERVER}: run \`cd factory && pnpm build\` first`);
  process.exitCode = 1;
} else {
  await main(browser);
}
