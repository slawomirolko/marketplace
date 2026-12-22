import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Publishes screenshots to the `e2e-screenshots` branch. The browser E2E run publishes `e2e/out/*.png` at the branch
 * root and posts them as one pull request comment; a plan walkthrough publishes its `step-<n>.png` files under
 * `plan/<slug>/` and skips the comment (`--comment none`), so the Cypress proof stays the only comment; a plan prefix
 * with `--comment gh` is rejected, because that would comment without the `gh` pre-checks.
 *
 * The branch is written with git plumbing only. The commit tree is composed from the fetched head (`read-tree`) plus
 * the new files (`update-index`), so a plan publish never drops the Cypress shots and a Cypress publish never drops
 * the walkthrough. `gh` is needed only for the comment: without it the script exits 1 with the exact error and never
 * writes a fake comment.
 */

const E2E_DIR = import.meta.dirname;
const OUT_DIR = path.join(E2E_DIR, "out");
const BRANCH = "e2e-screenshots";
const PLAN_PREFIX = /^(?:plan\/[a-z0-9-]+\/)?$/;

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

const flag = (args, name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

const parsePr = (value) => {
  if (typeof value !== "string" || !/^\d+$/.test(value) || Number(value) <= 0) {
    fail("usage: e2e:publish --pr <number>   (the pull request that receives the screenshot comment)");
  }
  return value;
};

const parsePrefix = (value) => {
  const prefix = value === undefined ? "" : value.endsWith("/") ? value : `${value}/`;
  if (!PLAN_PREFIX.test(prefix)) {
    fail(`--prefix must be empty or plan/<slug>/ (a lowercase kebab-case slug): ${JSON.stringify(value)}`);
  }
  return prefix;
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

const headOfBranch = (root) => {
  const listed = run("git", ["ls-remote", "--heads", "origin", BRANCH], { cwd: root });
  if (!listed.ok) {
    fail(`git ls-remote failed: ${outputOf(listed)}`);
  }
  const remoteBranch = listed.stdout.split(/\r?\n/).find((line) => line.endsWith(`refs/heads/${BRANCH}`));
  if (!remoteBranch) {
    return null;
  }
  const fetched = run("git", ["fetch", "--quiet", "origin", `refs/heads/${BRANCH}`], { cwd: root });
  if (!fetched.ok) {
    fail(`git fetch of ${BRANCH} failed: ${outputOf(fetched)}`);
  }
  const head = run("git", ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], { cwd: root });
  if (!head.ok) {
    fail(`cannot read the fetched head of ${BRANCH}: ${outputOf(head)}`);
  }
  return head.stdout.trim();
};

const publishTree = (root, dir, files, prefix, message) => {
  const blobs = files.map((name) => {
    const hashed = run("git", ["hash-object", "-w", "--no-filters", "--", path.join(dir, name)], { cwd: root });
    if (!hashed.ok) {
      fail(`git hash-object failed for ${name}: ${outputOf(hashed)}`);
    }
    return { name: `${prefix}${name}`, sha: hashed.stdout.trim() };
  });

  const parent = headOfBranch(root);
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-publish-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(indexDir, "index") };
  try {
    const read = run("git", parent ? ["read-tree", parent] : ["read-tree", "--empty"], { cwd: root, env });
    if (!read.ok) {
      fail(`git read-tree failed: ${outputOf(read)}`);
    }
    for (const { name, sha } of blobs) {
      const indexed = run("git", ["update-index", "--add", "--cacheinfo", "100644", sha, name], { cwd: root, env });
      if (!indexed.ok) {
        fail(`git update-index failed for ${name}: ${outputOf(indexed)}`);
      }
    }
    const tree = run("git", ["write-tree"], { cwd: root, env });
    if (!tree.ok) {
      fail(`git write-tree failed: ${outputOf(tree)}`);
    }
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
  } finally {
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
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
const dir = path.resolve(flag(args, "dir") ?? OUT_DIR);
const prefix = parsePrefix(flag(args, "prefix"));
const comment = flag(args, "comment") ?? "gh";
if (comment !== "gh" && comment !== "none") {
  fail(`--comment must be gh or none: ${JSON.stringify(comment)}`);
}
const planSlug = prefix.startsWith("plan/") ? prefix.slice("plan/".length).replace(/\/$/, "") : null;

if (comment === "gh" && planSlug) {
  fail("a plan walkthrough is pushed and never commented: pass --comment none with --prefix plan/<slug>/");
}

const pr = comment === "gh" ? parsePr(flag(args, "pr")) : null;

if (comment === "gh") {
  const ghVersion = run("gh", ["--version"]);
  if (!ghVersion.ok) {
    fail(`gh is unavailable: ${outputOf(ghVersion) || "gh was not found"}`);
  }
  const ghAuth = run("gh", ["auth", "status"]);
  if (!ghAuth.ok) {
    fail(`gh is not authenticated:\n${outputOf(ghAuth)}`);
  }
}

const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".png")).sort() : [];
if (files.length === 0) {
  fail(`no screenshots in ${dir}: run \`cd factory && pnpm --dir app test:e2e\` first`);
}

const root = repoRoot();
const message = planSlug
  ? `docs(plan): plan walkthrough of ${planSlug} (${new Date().toISOString().slice(0, 10)})`
  : `docs(e2e): browser screenshots of ${new Date().toISOString().slice(0, 10)}`;
const sha = publishTree(root, dir, files, prefix, message);

if (comment === "none") {
  console.log(`published ${files.length} screenshot(s) to ${BRANCH} at ${sha} under ${prefix || "the branch root"}; no comment was posted`);
} else {
  const slug = repoSlug(root);
  const summary = readSummary();
  const bodyDir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-publish-"));
  const bodyFile = path.join(bodyDir, "comment.md");
  fs.writeFileSync(bodyFile, commentBody(slug, files, summary));
  let posted;
  try {
    posted = run("gh", ["pr", "comment", pr, "--repo", slug, "--body-file", bodyFile], { cwd: root });
  } finally {
    fs.rmSync(bodyDir, { recursive: true, force: true });
  }
  if (!posted.ok) {
    fail(`gh pr comment ${pr} failed: ${outputOf(posted)}`);
  }
  const url = posted.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  console.log(`published ${files.length} screenshot(s) to ${BRANCH} at ${sha}`);
  console.log(`commented on pull request ${pr}${url ? `: ${url}` : ""}`);
}
