import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Publishes the browser E2E screenshots of `e2e/out/` to the `e2e-screenshots` branch and posts them as one pull
 * request comment.
 *
 * The branch is written with git plumbing only (`hash-object`, `mktree`, `commit-tree`, `push`), so the checked-out
 * branch, the index and the main branch stay untouched. `gh` must be installed and authenticated: without it the
 * script exits 1 with the exact error and never writes a fake comment.
 */

const E2E_DIR = import.meta.dirname;
const OUT_DIR = path.join(E2E_DIR, "out");
const BRANCH = "e2e-screenshots";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) {
    return { ok: false, code: -1, stdout: result.stdout ?? "", stderr: `${command}: ${result.error.message}` };
  }
  return { ok: result.status === 0, code: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

const outputOf = (result) => `${result.stderr}${result.stdout}`.trim();

const parsePr = (value) => {
  if (typeof value !== "string" || !/^\d+$/.test(value) || Number(value) <= 0) {
    fail("usage: e2e:publish --pr <number>   (the pull request that receives the screenshot comment)");
  }
  return value;
};

const repoRoot = () => {
  const result = run("git", ["rev-parse", "--show-toplevel"], { cwd: E2E_DIR });
  if (!result.ok) {
    fail(`not inside a git checkout: ${outputOf(result)}`);
  }
  return result.stdout.trim();
};

const repoSlug = (root) => {
  const remote = run("git", ["remote", "get-url", "origin"], { cwd: root });
  if (remote.ok) {
    const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(remote.stdout.trim());
    if (match) {
      return `${match[1]}/${match[2]}`;
    }
  }
  const viewed = run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd: root });
  if (viewed.ok && viewed.stdout.trim()) {
    return viewed.stdout.trim();
  }
  fail(`cannot determine the GitHub repository from origin: ${outputOf(remote) || "no origin remote"}`);
};

const readSummary = () => {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(OUT_DIR, "summary.json"), "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
};

const summaryLines = (summary) => {
  if (!summary) {
    return ["The browser E2E ran; `e2e/out/summary.json` is missing, so the assertion count is unknown."];
  }
  const passed = Number.isInteger(summary.passed) ? summary.passed : null;
  const failed = Number.isInteger(summary.failed) ? summary.failed : null;
  const total = passed !== null && failed !== null ? passed + failed : null;
  const lines = [];
  const title = typeof summary.title === "string" && summary.title ? summary.title : "Browser E2E";
  lines.push(
    total === null
      ? `${title}: the assertion count is unknown.`
      : `${title}: ${passed}/${total} assertions passed${failed ? `, ${failed} failed` : ""}.`,
  );
  if (typeof summary.runId === "string" && summary.runId) {
    lines.push(`Diagnostic run: \`${summary.runId}\`${summary.runStatus ? ` (${summary.runStatus})` : ""}.`);
  }
  if (summary.session && typeof summary.session === "object" && summary.session.sessionId) {
    lines.push(`Attached session: \`${summary.session.sessionId}\` with ${summary.session.requests ?? "unknown"} measured request(s).`);
  }
  lines.push("Screenshots are stored on the `e2e-screenshots` branch; each link below points to the raw file.");
  return lines;
};

const publishTree = (root, files) => {
  const blobs = files.map((name) => {
    const hashed = run("git", ["hash-object", "-w", "--no-filters", "--", path.join(OUT_DIR, name)], { cwd: root });
    if (!hashed.ok) {
      fail(`git hash-object failed for ${name}: ${outputOf(hashed)}`);
    }
    return { name, sha: hashed.stdout.trim() };
  });

  const treeInput = blobs.map(({ name, sha }) => `100644 blob ${sha}\t${name}\n`).join("");
  const tree = run("git", ["mktree"], { cwd: root, input: treeInput });
  if (!tree.ok) {
    fail(`git mktree failed: ${outputOf(tree)}`);
  }

  let parent = null;
  const listed = run("git", ["ls-remote", "--heads", "origin", BRANCH], { cwd: root });
  if (!listed.ok) {
    fail(`git ls-remote failed: ${outputOf(listed)}`);
  }
  const remoteBranch = listed.stdout.split(/\r?\n/).find((line) => line.endsWith(`refs/heads/${BRANCH}`));
  if (remoteBranch) {
    const fetched = run("git", ["fetch", "--quiet", "origin", `refs/heads/${BRANCH}`], { cwd: root });
    if (!fetched.ok) {
      fail(`git fetch of ${BRANCH} failed: ${outputOf(fetched)}`);
    }
    const head = run("git", ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], { cwd: root });
    if (!head.ok) {
      fail(`cannot read the fetched head of ${BRANCH}: ${outputOf(head)}`);
    }
    parent = head.stdout.trim();
  }

  const message = `docs(e2e): browser screenshots of ${new Date().toISOString().slice(0, 10)}`;
  const commitArgs = ["commit-tree", tree.stdout.trim(), "-m", message];
  if (parent) {
    commitArgs.push("-p", parent);
  }
  const commit = run("git", commitArgs, { cwd: root });
  if (!commit.ok) {
    fail(`git commit-tree failed: ${outputOf(commit)}`);
  }
  const sha = commit.stdout.trim();

  const pushed = run("git", ["push", "--quiet", "origin", `${sha}:refs/heads/${BRANCH}`], { cwd: root });
  if (!pushed.ok) {
    fail(`git push of ${BRANCH} failed: ${outputOf(pushed)}`);
  }
  return sha;
};

const commentBody = (slug, files, summary) => {
  const rawBase = `https://raw.githubusercontent.com/${slug}/${BRANCH}`;
  const lines = ["## Browser E2E screenshots", "", ...summaryLines(summary), ""];
  for (const file of files) {
    lines.push(`![${file}](${rawBase}/${file})`, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
};

const args = process.argv.slice(2);
const prIndex = args.indexOf("--pr");
const pr = parsePr(prIndex >= 0 ? args[prIndex + 1] : undefined);

const ghVersion = run("gh", ["--version"]);
if (!ghVersion.ok) {
  fail(`gh is unavailable: ${outputOf(ghVersion) || "gh was not found"}`);
}
const ghAuth = run("gh", ["auth", "status"]);
if (!ghAuth.ok) {
  fail(`gh is not authenticated:\n${outputOf(ghAuth)}`);
}

const files = fs.existsSync(OUT_DIR)
  ? fs.readdirSync(OUT_DIR).filter((name) => name.endsWith(".png")).sort()
  : [];
if (files.length === 0) {
  fail(`no screenshots in ${OUT_DIR}: run \`cd factory && pnpm --dir app test:e2e\` first`);
}

const root = repoRoot();
const slug = repoSlug(root);
const summary = readSummary();
const sha = publishTree(root, files);

const bodyDir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-publish-"));
const bodyFile = path.join(bodyDir, "comment.md");
fs.writeFileSync(bodyFile, commentBody(slug, files, summary));

let comment;
try {
  comment = run("gh", ["pr", "comment", pr, "--repo", slug, "--body-file", bodyFile], { cwd: root });
} finally {
  fs.rmSync(bodyDir, { recursive: true, force: true });
}

if (!comment.ok) {
  fail(`gh pr comment ${pr} failed: ${outputOf(comment)}`);
}

const url = comment.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
console.log(`published ${files.length} screenshot(s) to ${BRANCH} at ${sha}`);
console.log(`commented on pull request ${pr}${url ? `: ${url}` : ""}`);
