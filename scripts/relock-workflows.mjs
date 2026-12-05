/**
 * Relocks the factory workflows whose source files a publish changed.
 *
 * `factory/workflows.lock.json` stores, per workflow, the hash of every marketplace file the workflow was built
 * from. When a publish changes an agent or a skill, every workflow whose source list names that file becomes
 * `stale` until the lock records the new hash. This script closes that gap in the same pull request:
 *
 * - it diffs the publish commit against the branch it was opened from (`--base`, default `origin/main`);
 * - it takes every workflow whose recorded source files include one of the changed files and recomputes those
 *   hashes from the working tree;
 * - it points those entries at the publish commit and writes the lock;
 * - with `--push` it commits the lock on the current branch and pushes it, so the already opened pull request
 *   carries the lock update. The push is a fast-forward on the same branch, never a force.
 *
 * The script needs the changed source file to be known to the lock already. A brand-new artifact that a wildcard
 * source (`skills/*`) did not record yet is the workflow sync's job, not the publish's.
 *
 * This is a marketplace gate: it runs from a marketplace checkout (`<marketplace>/scripts/`), so no dependency
 * from the factory is needed and the worktree a sync works in can run it as it is.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOCK = path.join("factory", "workflows.lock.json");

function git(marketplace, ...args) {
  return execFileSync("git", ["-C", marketplace, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function fileHash(file) {
  if (!fs.existsSync(file)) return "missing";
  return crypto.createHash("sha256").update(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
}

function sortedLock(lock) {
  return Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b)));
}

/** Relocks the workflows one commit changed and returns what it touched; `push` commits and pushes the lock. */
export function relockWorkflows({ marketplace, base = "origin/main", commit = "HEAD", push = false }) {
  const repo = git(marketplace, "rev-parse", "--show-toplevel");
  const lockFile = path.join(repo, LOCK);
  if (!fs.existsSync(lockFile)) throw new Error(`no ${LOCK} in ${repo}`);
  const sha = git(repo, "rev-parse", commit);
  const changedFiles = git(repo, "diff", "--name-only", `${base}...${sha}`).split(/\r?\n/).filter(Boolean);
  const lock = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  const workflows = [];
  for (const [workflow, entry] of Object.entries(lock)) {
    const files = Object.keys(entry.files ?? {}).filter((file) => changedFiles.includes(file));
    if (files.length === 0) continue;
    const hashes = Object.fromEntries(files.map((file) => [file, fileHash(path.join(repo, file))]));
    if (entry.commit === sha && files.every((file) => entry.files[file] === hashes[file])) continue;
    Object.assign(entry.files, hashes);
    entry.commit = sha;
    workflows.push(workflow);
  }
  const result = { changed: workflows.length > 0, workflows, files: changedFiles, commit: sha, branch: null };
  if (!result.changed) return result;
  const branch = push ? git(repo, "rev-parse", "--abbrev-ref", "HEAD") : null;
  if (push && branch === "HEAD") throw new Error(`${repo} has a detached HEAD; the lock cannot be pushed`);
  if (push && (branch === "main" || branch === "master")) throw new Error(`refusing to push the workflow lock onto ${branch}`);
  fs.writeFileSync(lockFile, `${JSON.stringify(sortedLock(lock), null, 2)}\n`);
  if (!push) return result;
  git(repo, "add", "--", LOCK);
  git(repo, "commit", "-q", "-m", `chore(workflows): lock ${workflows.length} workflow${workflows.length === 1 ? "" : "s"} at ${sha.slice(0, 7)}`);
  git(repo, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  return { ...result, branch };
}

function flags(argv) {
  const values = new Map();
  const switches = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) continue;
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      values.set(value.slice(2), next);
      index += 1;
    } else {
      switches.add(value.slice(2));
    }
  }
  return { values, switches };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, switches } = flags(process.argv.slice(2));
  try {
    const result = relockWorkflows({
      marketplace: path.resolve(values.get("marketplace") ?? process.cwd()),
      base: values.get("base") ?? "origin/main",
      commit: values.get("commit") ?? "HEAD",
      push: switches.has("push"),
    });
    if (switches.has("json")) {
      console.log(JSON.stringify(result));
    } else {
      console.log(
        result.changed
          ? `relocked ${result.workflows.join(", ")} at ${result.commit.slice(0, 7)}${result.branch ? ` and pushed to ${result.branch}` : ""}`
          : `nothing to relock: no workflow sources one of ${result.files.length} changed file${result.files.length === 1 ? "" : "s"}`,
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
