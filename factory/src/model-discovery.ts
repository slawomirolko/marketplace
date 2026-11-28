import { spawn } from "node:child_process";

/** How long a discovered model list is reused: a CLI lists the same models between runs. */
const CACHE_MS = 30_000;
/** How long a CLI may take to list its models before the discovery gives up. */
const DISCOVERY_TIMEOUT_MS = 5_000;
const cache = new Map<string, { at: number; models: string[] | null }>();
const inFlight = new Map<string, Promise<string[] | null>>();

/** The command run that lists models; the tests pass a stub instead of starting a CLI. */
export type ModelExec = (command: string, args: string[]) => Promise<{ code: number | null; stdout: string }>;

/** Forgets every cached list, so the next call asks the CLI again. */
export function clearModelCache(): void {
  cache.clear();
  inFlight.clear();
}

/** Lists the models of one CLI. It never waits on stdin, never outlives the timeout, and a failure is null, not a crash. */
const hostModels: ModelExec = (command, args) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    let stdout = "";
    let settled = false;
    const finish = (result: { code: number | null; stdout: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, stdout });
    }, DISCOVERY_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("error", () => finish({ code: -1, stdout }));
    child.on("close", (code) => finish({ code, stdout }));
  });

/**
 * The model ids the CLI of a backend lists, or null when it cannot list them (an older CLI, a signed-out
 * install, a backend without discovery). Null means "cannot check", never "nothing available"; an empty list
 * means the CLI answered that it knows no model.
 */
export async function availableModels(cli: string, exec: ModelExec = hostModels): Promise<string[] | null> {
  if (cli !== "opencode" && cli !== "claude") return null;
  const cached = cache.get(cli);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.models;
  const running = inFlight.get(cli);
  if (running) return running;
  const request = (async () => {
    const result = cli === "opencode" ? await exec("opencode", ["models"]) : { code: 1, stdout: "" };
    const models = result.code === 0 ? [...new Set(result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))].sort() : null;
    cache.set(cli, { at: Date.now(), models });
    inFlight.delete(cli);
    return models;
  })();
  inFlight.set(cli, request);
  return request;
}
