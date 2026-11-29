/**
 * Three-way merge of marketplace skills and agents installed in one project.
 *
 * `prepare` takes every installed artifact that is `outdated`, every `modified` copy the marketplace has
 * moved on for, every `modified` copy whose content matches the marketplace HEAD but lacks the bookkeeping
 * `version:` line (`alignable`, written as the HEAD copy plus the registry version), every `modified` copy with
 * no newer marketplace version (a push row: its proposed copy is the local change, so apply writes nothing and
 * hands the artifact to the two-PR sync), and adds an install row for every `missing` artifact an installed copy
 * requires; it builds the proposed copy of each: the marketplace
 * version the copy came from (base), the
 * project copy without its adapter (local) and the marketplace default branch (upstream) are merged file by
 * file with `git merge-file`. It writes only into its own output folder and the plan file, never into the project or
 * the marketplace. The plan file (`--plan`, default `<out>.plan.json`) lies outside the output folder, so the agent that
 * resolves conflicts in that folder cannot change it; `<out>/plan.json` is a copy for that agent and is never read back.
 * The plan records, per item, the hash of each project copy and of each proposed file. The three sides of each item
 * (base, local without the adapter, upstream) go to `<out>/sides/<item>/`, so the agent needs no other folder and no shell.
 *
 * What is installed, its portable content and its marketplace history come from the installed-artifact model
 * of the olko-factory-project skill, and the states from its project status, so the merge and the status agree.
 * Installed copies of a marketplace source checkout (harness `source`) are not merged; when the project is such a
 * checkout, prepare adds its own rows instead: a fast-forward pull row and one draft-PR row per modified or local-only
 * skill or agent (see scripts/olko-marketplace-merge-source.mjs). Those rows need no resolve step.
 *
 * This is a marketplace gate: it runs from a marketplace checkout (`<marketplace>/scripts/`), never from an
 * installed skill. See "Script ownership" in docs/project-change-upstream.md.
 *
 * `apply` then writes the proposed copies of the selected items, and only those, into every location of the
 * project that holds the item, leaves the adapter (`project.md`, `*.local.*`, the agent `model:` line) alone,
 * removes the files the merge removed, and records the new base and the approved content hash in the project's
 * marketplace lock. A selected push row writes nothing: it hands the artifact to the two-PR sync.
 * The project and the marketplace come from its own flags, never from a file. It checks every
 * selected item first and writes nothing when one of them still holds conflict markers, has a conflicted file its
 * `resolution.json` does not name, has a proposed file that changed outside the conflicts or a file not in the plan,
 * or has a project copy that changed after prepare. Then it writes every item, then records every item in the lock.
 *
 * For the selected source rows apply checks the checkout first (refusing everything before any action when it moved,
 * has uncommitted changes or commits not on the remote, or an artifact changed after prepare), then pulls, then opens
 * the draft PRs, each after the sanitize gate passes.
 *
 * `summary` reads the plan and the `resolution.json` an agent wrote per item and prints the rows of the one
 * merge question: `{ ids, items: [{ id, label, detail, checked, upload?, detailEvaluation? }], detailOk }`. Every
 * item detail is five sections in this order: `Local change:` (2-3 sentences), `Remote change:` (2-3), `Differences:`
 * (5-6), `Recommendation:` (1) and `Risk:` (2, always last). The `merge-detail-evaluator` checks the shape, the
 * sentence counts and the required facts; a row whose detail fails is unchecked and `detailOk` is false. A row is
 * checked by default only when its base is known, every conflict is resolved and explained, every resolved hunk is
 * marked sure, no proposed file changed outside the conflicts, an update item with a local content change is
 * classified and its detail passes. A push row starts unchecked and carries `upload: true`; an update row with a
 * local change carries it too. The bookkeeping `version:` line is ignored when content is compared and the merge
 * writes the version from the registry or manifest.
 *
 * Usage:
 *   node scripts/olko-marketplace-merge.mjs prepare --project <dir> --marketplace <dir> --out <dir> [--plan <file>] [--no-fetch] [--json]
 *   node scripts/olko-marketplace-merge.mjs summary --plan <file> [--json]
 *   node scripts/olko-marketplace-merge.mjs evaluate --plan <file> [--json]
 *   node scripts/olko-marketplace-merge.mjs apply --plan <file> --project <dir> --marketplace <dir> --selected <id,id,...|none> [--terms-file <json>] [--json]
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_DEPTH,
  HASH_PREFIX,
  LOCATIONS,
  copyAt,
  copyAtLocation,
  git,
  hashFiles,
  installedArtifacts,
  isAdapterFile,
  marketplaceVersions,
  normalizeText,
  portableText,
  sameIgnoringVersion,
  withoutVersionLine,
} from "../skills/software-factory/olko-factory-project/scripts/installed-artifacts.mjs";
import { projectStatus } from "../skills/software-factory/olko-factory-project/scripts/project-scan.mjs";
import { isArtifactId, readLock, record } from "./olko-marketplace-lock.mjs";
import { applySource, diffLines, fetchCheckout, isSourceItem, sourceItems, sourceRefusals, sourceRow, versionConflict } from "./olko-marketplace-merge-source.mjs";
import { evaluateDetail, evaluateSummary, SECTIONS } from "./merge-detail-evaluator.mjs";
import { parseFlags } from "./lib/cli.mjs";

const SOURCE_HARNESS = "source";
const FRONT_MATTER_FENCE = "---\n";
const PREPARE = "prepare";
const SUMMARY = "summary";
const APPLY = "apply";
const EVALUATE = "evaluate";
/** The copy of the plan in the work directory, for the resolve agent only; prepare writes it and nothing reads it back. */
const AGENT_PLAN_FILE = "plan.json";
const PLAN_SUFFIX = ".plan.json";
/** The folder of the work directory that holds the base, local and upstream copy of each item, for the resolve agent; never installed. */
const SIDES_DIR = "sides";
const SHORT_COMMIT = 7;
/** The file an agent step may write into an item folder; it describes the resolution and is never installed. */
const RESOLUTION_FILE = "resolution.json";
/** A conflict marker line of `git merge-file`, in the merge or the diff3 style. */
const CONFLICT_MARKER = /^(?:<{7}|\|{7}|>{7})(?: .*)?$|^={7}$/m;
const CRLF = /\r\n/;
const NONE = "none";
/** The apply results of a source row that count as applied. */
const SOURCE_DONE_PREFIXES = ["pulled", "draft PR opened", "already on the remote"];
const MERGE_LABELS = ["-L", "local", "-L", "base", "-L", "upstream"];
const MAX_CONFLICT_STATUS = 127;

/**
 * An artifact state the merge lists: an update, or a local change the person may push to the marketplace.
 * A `local-only` copy has no marketplace counterpart and is not a difference, so it is never listed.
 */
function isMergeable(artifact) {
  if (artifact.harness === SOURCE_HARNESS) {
    return false;
  }
  return artifact.state === "outdated" || artifact.state === "modified";
}

/** True when `commit` is a commit of the marketplace. */
function isCommit(marketplace, commit) {
  try {
    git(marketplace, "cat-file", "-e", `${commit}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

/** The marketplace version of a source path at or before `commit`, or null when the path does not exist there. */
function versionAt(marketplace, kind, source, commit) {
  return marketplaceVersions(marketplace, kind, source, 1, commit).versions[0] ?? null;
}

/**
 * The base of a group of copies. A `modified` copy takes the project lock's `sourceCommit` when the
 * marketplace has it and the lock entry is for one of the group's locations; else the base is the scan's
 * guess. An `outdated` copy equals a marketplace version exactly, so the scan's base is never a guess.
 */
function baseOf(marketplace, lock, status, locations, source) {
  const entry = lock && Object.hasOwn(lock, status.id) ? lock[status.id] : null;
  const lockCommit = typeof entry?.sourceCommit === "string" ? entry.sourceCommit : null;
  const lockCovers = entry && (entry.location === undefined || locations.includes(entry.location));
  if (status.state === "modified" && lockCommit && lockCovers && isCommit(marketplace, lockCommit)) {
    const version = versionAt(marketplace, status.kind, source, lockCommit);
    if (version) {
      return { commit: lockCommit, version, guessed: false };
    }
  }
  const version = versionAt(marketplace, status.kind, source, status.base);
  return { commit: status.base, version, guessed: status.state === "modified" };
}

/** Runs `git merge-file` on three texts; returns the merged text and whether it holds conflicts. */
function mergeText(tempDir, local, base, upstream) {
  const files = { local, base, upstream };
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(tempDir, name), text);
  }
  const result = spawnSync("git", ["merge-file", "-p", ...MERGE_LABELS, "local", "base", "upstream"], { cwd: tempDir, encoding: "utf8" });
  if (result.status === null || result.status > MAX_CONFLICT_STATUS) {
    throw new Error(`git merge-file failed: ${result.stderr}`);
  }
  return { text: result.stdout, conflict: result.status > 0 };
}

/** The merge of one file; `local`, `base` and `upstream` are text or undefined for an absent file. */
function mergeFile(tempDir, local, base, upstream) {
  if (local === upstream) {
    return { result: "clean", text: local };
  }
  if (local === base) {
    return { result: "upstream", text: upstream };
  }
  if (upstream === base) {
    return { result: "local", text: local };
  }
  if (local === undefined) {
    return { result: "conflict", conflictKind: "deleted-locally", text: upstream };
  }
  if (upstream === undefined) {
    return { result: "conflict", conflictKind: "deleted-upstream", text: local };
  }
  const merged = mergeText(tempDir, local, base ?? "", upstream);
  return merged.conflict ? { result: "conflict", conflictKind: "both-edited", text: merged.text } : { result: "clean", text: merged.text };
}

/** The index of the `model:` line among the front matter lines of a copy's file, or -1 without one. */
function modelLineIndex(copyPath) {
  const text = normalizeText(fs.readFileSync(copyPath, "utf8"));
  if (!text.startsWith(FRONT_MATTER_FENCE)) {
    return -1;
  }
  const end = text.indexOf("\n---", FRONT_MATTER_FENCE.length);
  return text.slice(FRONT_MATTER_FENCE.length, end < 0 ? 0 : end).split("\n").findIndex((line) => /^model:/.test(line));
}

/** The front matter lines of `text` and the index of its closing `\n---`, or null without one. */
function frontMatterLines(text) {
  if (typeof text !== "string" || !text.startsWith(FRONT_MATTER_FENCE)) {
    return null;
  }
  const end = text.indexOf("\n---", FRONT_MATTER_FENCE.length);
  return end < 0 ? null : { lines: text.slice(FRONT_MATTER_FENCE.length, end).split("\n"), end };
}

/** The `version:` line of a text and how many non-version front matter lines precede it, or null. */
function versionLineOf(text) {
  if (typeof text !== "string") {
    return null;
  }
  const front = frontMatterLines(normalizeText(text));
  if (!front) {
    return null;
  }
  const index = front.lines.findIndex((line) => /^version:/.test(line));
  return index < 0 ? null : { line: front.lines[index], position: front.lines.slice(0, index).filter((line) => !/^version:/.test(line)).length };
}

/**
 * The text with its front matter version lines replaced by `entry` (none when null) at the entry's position;
 * a null position puts it after `name:` when the front matter has one.
 */
function withVersionLine(text, entry) {
  const front = frontMatterLines(text);
  if (!front) {
    return text;
  }
  const lines = front.lines.filter((line) => !/^version:/.test(line));
  if (entry) {
    const name = lines.findIndex((line) => /^name:/.test(line));
    const position = entry.position ?? (name < 0 ? 0 : name + 1);
    lines.splice(Math.min(position, lines.length), 0, entry.line);
  }
  return `${FRONT_MATTER_FENCE}${lines.join("\n")}${text.slice(front.end)}`;
}

/** The text with the project's `model:` line put back at its line index in the front matter (the end when the front matter is shorter). */
function withModelLine(text, model, index) {
  if (!model || !text.startsWith(FRONT_MATTER_FENCE)) {
    return text;
  }
  const end = text.indexOf("\n---", FRONT_MATTER_FENCE.length);
  if (end < 0) {
    return text;
  }
  const front = text.slice(FRONT_MATTER_FENCE.length, end).split("\n");
  front.splice(index < 0 ? front.length : Math.min(index, front.length), 0, model);
  return `${FRONT_MATTER_FENCE}${front.join("\n")}${text.slice(end)}`;
}

/** Merges every file of a copy; returns the file records and the proposed copy (path to text). */
function mergeCopy({ kind, local, base, upstream, model, modelIndex, version }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-merge-"));
  try {
    const files = [];
    const proposed = new Map();
    const names = [...new Set([...local.keys(), ...base.keys(), ...upstream.keys()])].sort();
    for (const name of names) {
      const frontMatter = kind === "agent" ? /^[^/]+\.md$/.test(name) : name === "SKILL.md";
      const strip = (text) => (frontMatter && typeof text === "string" ? withoutVersionLine(text) : text);
      const merged = mergeFile(tempDir, strip(local.get(name)), strip(base.get(name)), strip(upstream.get(name)));
      const upstreamLine = versionLineOf(upstream.get(name));
      const entry = kind === "skill" && version ? { line: `version: ${version}`, position: upstreamLine?.position ?? null } : upstreamLine;
      let text = merged.text === undefined ? undefined : frontMatter ? withVersionLine(merged.text, entry) : merged.text;
      if (kind === "agent" && text !== undefined) {
        text = withModelLine(text, model, modelIndex);
      }
      if (text !== undefined) {
        proposed.set(name, text);
      }
      const unchanged = local.get(name) === base.get(name) && upstream.get(name) === base.get(name);
      if (!unchanged) {
        files.push({ path: name, result: merged.result, ...(merged.conflictKind ? { conflictKind: merged.conflictKind } : {}) });
      }
    }
    return { files, proposed };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/** The folder name of an item id: letters, digits, dots and dashes only. */
function safeName(id) {
  return id.replace(/[^a-zA-Z0-9.]+/g, "-");
}

/** The SHA-256 hex digest of a text or buffer. */
function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** The SHA-256 of every file under `dir` by relative path; empty when `dir` does not exist. */
function fileHashes(dir) {
  if (!fs.existsSync(dir)) {
    return {};
  }
  return Object.fromEntries(listFiles(dir).map((name) => [name, sha256(fs.readFileSync(path.join(dir, ...name.split("/"))))]));
}

/**
 * The hash of one installed copy as apply would overwrite it, bytes as they are: the agent file, or every file of a
 * skill folder except its adapter. Null when the copy is missing or the location is not an installed location.
 */
function locationHash(project, kind, name, location) {
  const target = copyAtLocation(project, kind, name, location)?.target;
  if (!target || !fs.existsSync(target)) {
    return null;
  }
  if (kind === "agent") {
    return sha256(fs.readFileSync(target));
  }
  const files = Object.entries(fileHashes(target)).filter(([file]) => !isAdapterFile(file));
  return sha256(files.map(([file, hash]) => `${file}\0${hash}\n`).join(""));
}

/** Writes the proposed files under `dir`, replacing whatever was there. */
function writeProposed(dir, proposed) {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [name, text] of proposed) {
    const target = path.resolve(dir, name);
    if (!target.startsWith(`${path.resolve(dir)}${path.sep}`)) {
      throw new Error(`An artifact file path leaves its folder: ${name}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  fs.mkdirSync(dir, { recursive: true });
}

/** Groups the copies of one artifact id whose portable content and model line are the same. */
function groupCopies(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = `${entry.status.contentHash}\0${entry.copy.model ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()];
}

/** The mergeable status rows with their installed copy, grouped per artifact id in id order. */
function collect(project, status) {
  const copies = new Map(installedArtifacts(project).map((copy) => [copy.location, copy]));
  const byId = new Map();
  for (const artifact of status.artifacts.filter(isMergeable)) {
    const copy = copies.get(artifact.location);
    if (copy) {
      byId.set(artifact.id, [...(byId.get(artifact.id) ?? []), { status: artifact, copy }]);
    }
  }
  return [...byId].sort(([left], [right]) => left.localeCompare(right));
}

/** Builds the plan item of one group of identical copies. */
function buildItem({ project, marketplace, ref, lock, out, id, group }) {
  const { status, copy } = group[0];
  const locations = group.map((entry) => entry.status.location);
  const align = status.alignable === true;
  const base = baseOf(marketplace, lock, status, locations, status.source);
  const baseExact = base.version ? sameIgnoringVersion(copy.contents, base.version.contents) : false;
  if (align || baseExact || status.baseClose === true) {
    base.guessed = false;
  }
  const upstream = marketplaceVersions(marketplace, status.kind, status.source, 1, ref).versions[0];
  const localChange = !align && !sameIgnoringVersion(copy.contents, base.version?.contents ?? new Map());
  /** A local change with no newer marketplace content: the merge hands it to the two-PR sync and writes nothing. */
  const upstreamOnly = localChange && (base.version ? sameIgnoringVersion(base.version.contents, upstream.contents) : false);
  const remoteMoved = localChange && !upstreamOnly && base.commit !== upstream.commit;
  const merged = mergeCopy({ kind: status.kind, local: copy.contents, base: align ? copy.contents : base.version?.contents ?? new Map(), upstream: upstream.contents, model: copy.model, modelIndex: copy.model ? modelLineIndex(copy.path) : -1, version: upstream.version });
  const dir = path.join(out, safeName(id));
  writeProposed(dir, upstreamOnly ? copy.contents : merged.proposed);
  const sides = path.join(out, SIDES_DIR, safeName(id));
  const texts = { base: base.version?.contents ?? new Map(), local: copy.contents, upstream: upstream.contents };
  for (const [side, files] of Object.entries(texts)) {
    writeProposed(path.join(sides, side), files);
  }
  const conflict = upstreamOnly ? null : versionConflict({
    local: copy.version ?? null,
    base: base.version?.version ?? null,
    upstream: upstream.version ?? null,
    differsFromBase: localChange,
    differsFromUpstream: !align && !sameIgnoringVersion(copy.contents, upstream.contents),
  });
  return {
    id,
    kind: status.kind,
    name: status.name,
    state: status.state,
    ...(align ? { align: true } : {}),
    ...(localChange ? { localChange: true } : {}),
    ...(remoteMoved ? { upstreamMoved: true } : {}),
    ...(upstreamOnly ? { action: "upstream" } : {}),
    locations,
    versionConflict: conflict,
    base: align ? upstream.commit : base.commit,
    baseGuessed: base.guessed,
    versions: { local: base.version?.version ?? null, upstream: upstream.version ?? null, localCommit: base.version?.commit ?? base.commit, upstreamCommit: upstream.commit },
    files: merged.files,
    dir,
    sides,
    proposedHashes: fileHashes(dir),
    projectHashes: Object.fromEntries(locations.map((location) => [location, locationHash(project, status.kind, status.name, location)])),
  };
}

/** Builds an install row for a missing artifact: the marketplace HEAD copy and the lock entry apply writes. */
function buildInstallItem({ project, marketplace, ref, out, status }) {
  const version = marketplaceVersions(marketplace, status.kind, status.source, 1, ref).versions[0];
  if (!version) {
    return null;
  }
  const folder = LOCATIONS.find((entry) => entry.kind === status.kind).dir;
  const location = status.kind === "skill" ? `${folder}/${status.name}` : `${folder}/${status.name}.md`;
  const files = new Map(version.contents);
  if (status.kind === "skill" && version.version) {
    const text = files.get("SKILL.md");
    if (text !== undefined) {
      files.set("SKILL.md", withVersionLine(text, { line: `version: ${version.version}`, position: versionLineOf(text)?.position ?? null }));
    }
  }
  if (status.kind === "agent" && version.model) {
    const text = files.get(`${status.name}.md`);
    if (text !== undefined) {
      files.set(`${status.name}.md`, withModelLine(text, version.model, -1));
    }
  }
  const id = `${status.kind}:${status.name}`;
  const dir = path.join(out, safeName(id));
  writeProposed(dir, files);
  return {
    id,
    kind: status.kind,
    name: status.name,
    state: "missing",
    action: "install",
    locations: [location],
    base: version.commit,
    baseGuessed: false,
    versionConflict: null,
    versions: { local: null, upstream: version.version ?? null, localCommit: null, upstreamCommit: version.commit },
    files: [...files.keys()].sort().map((file) => ({ path: file, result: "added" })),
    dir,
    proposedHashes: fileHashes(dir),
    projectHashes: { [location]: locationHash(project, status.kind, status.name, location) },
  };
}

/** The default plan file of a work directory: next to it, outside it. */
export function defaultPlanFile(out) {
  return `${path.resolve(out)}${PLAN_SUFFIX}`;
}

/**
 * Prepares the merge of every outdated, modified-with-upstream-move or alignable artifact of a project, and an install
 * row for every missing artifact an installed copy requires, into `out`; writes the plan to `plan` (outside `out`) and
 * a copy for the resolve agent to `<out>/plan.json`, and returns the plan. A marketplace source checkout adds its pull
 * and publish rows (`source` counts them). Nothing is written to the project or the marketplace (`fetch` refreshes the
 * remote refs of the marketplace and of a source checkout, as the status scan does).
 */
export function prepare({ project, marketplace, out, plan: planFile = defaultPlanFile(out), fetch = true }) {
  if (isInside(out, planFile)) {
    throw new Error("The plan file must be outside the work directory");
  }
  const status = projectStatus({ project, marketplace, factory: path.join(marketplace, "factory"), depth: DEFAULT_DEPTH, fetch });
  const lock = readLock(project);
  fs.mkdirSync(out, { recursive: true });
  const installed = [];
  for (const [artifactId, entries] of collect(project, status)) {
    const groups = groupCopies(entries);
    for (const group of groups) {
      const id = groups.length === 1 ? artifactId : `${artifactId}@${group[0].status.location}`;
      installed.push(buildItem({ project, marketplace, ref: status.ref, lock, out, id, group }));
    }
  }
  if (status.marketplaceSource && fetch && path.resolve(project) !== path.resolve(marketplace)) {
    fetchCheckout(project);
  }
  const missing = status.artifacts
    .filter((artifact) => artifact.state === "missing" && artifact.harness !== SOURCE_HARNESS && artifact.source)
    .map((artifact) => buildInstallItem({ project, marketplace, ref: status.ref, out, status: artifact }))
    .filter(Boolean);
  const items = [...installed, ...missing, ...(status.marketplaceSource ? sourceItems(project, status) : [])];
  const plan = {
    project,
    marketplace,
    out: path.resolve(out),
    ref: status.ref,
    head: status.head,
    ids: items.map((item) => item.id),
    conflicts: installed.reduce((sum, item) => sum + item.files.filter((file) => file.result === "conflict").length, 0),
    modified: installed.filter((item) => item.state === "modified").length,
    localChanges: installed.filter((item) => item.localChange === true && item.action !== "upstream").length,
    upstream: installed.filter((item) => item.action === "upstream").length,
    missing: missing.length,
    source: items.length - installed.length,
    items,
  };
  const text = `${JSON.stringify(plan, null, 2)}\n`;
  fs.mkdirSync(path.dirname(path.resolve(planFile)), { recursive: true });
  fs.writeFileSync(planFile, text);
  fs.writeFileSync(path.join(out, AGENT_PLAN_FILE), text);
  return plan;
}

/** The plan prepare wrote to `planFile`. */
function readPlan(planFile) {
  return JSON.parse(fs.readFileSync(planFile, "utf8"));
}

/** The relative paths of every file under `root`, in path order, with `/` separators. */
function listFiles(root, base = root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(full, base));
    } else if (entry.isFile()) {
      files.push(path.relative(base, full).split(path.sep).join("/"));
    }
  }
  return files.sort();
}

/** True when `target` is `root` or inside it. */
function isInside(root, target) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  return resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`);
}

/** The text of the proposed files of an item folder: no adapter files and no `resolution.json`; an agent has its one file. */
function proposedFiles(item) {
  const files = new Map();
  for (const name of listFiles(item.dir)) {
    if (!isAdapterFile(name) && name !== RESOLUTION_FILE) {
      files.set(name, fs.readFileSync(path.join(item.dir, name), "utf8"));
    }
  }
  if (item.kind === "agent") {
    const file = `${item.name}.md`;
    if (!files.has(file)) {
      throw new Error(`The proposed copy of ${item.id} has no ${file}`);
    }
    return new Map([[file, files.get(file)]]);
  }
  return files;
}

/** True when `id` is exactly the id prepare gives the item: `kind:name`, or `kind:name@location` for its one location. */
function isItemId(item) {
  const artifactId = `${item.kind}:${item.name}`;
  const locations = Array.isArray(item.locations) ? item.locations : [];
  return item.id === artifactId || (locations.length === 1 && item.id === `${artifactId}@${locations[0]}`);
}

/** The project path of a location, including a missing artifact's default location where no copy exists yet. */
function targetOf(project, kind, name, location) {
  const found = copyAtLocation(project, kind, name, location);
  if (found) {
    return found.target;
  }
  const folder = LOCATIONS.find((entry) => entry.kind === kind && (location === entry.dir || location.startsWith(`${entry.dir}/`)))?.dir;
  if (!folder) {
    return undefined;
  }
  return path.join(project, ...(kind === "skill" ? [folder, name] : [location]).split("/"));
}

/** An item of the plan, checked: its id, kind, name, locations and folder cannot reach outside the project or the work directory. */
function loadItem(project, out, item) {
  const kindOk = item.kind === "skill" || item.kind === "agent";
  if (!kindOk || !isArtifactId(`${item.kind}:${item.name}`) || !isItemId(item)) {
    throw new Error(`The plan holds an invalid item: ${item.id}`);
  }
  if (typeof item.dir !== "string" || !isInside(out, item.dir) || path.resolve(item.dir) === path.resolve(out)) {
    throw new Error(`The folder of ${item.id} is outside the work directory`);
  }
  const locations = Array.isArray(item.locations) ? item.locations : [];
  const targets = locations.map((location) => (typeof location === "string" ? targetOf(project, item.kind, item.name, location) : undefined));
  if (targets.length === 0 || targets.some((target) => target === undefined)) {
    throw new Error(`The plan holds an invalid location for ${item.id}`);
  }
  const files = proposedFiles(item);
  const portable = new Map([...files].map(([name, text]) => [name, portableText(item.kind, text)]));
  return { item, lockId: `${item.kind}:${item.name}`, files, hash: hashFiles(portable).hash, targets: locations.map((location, index) => ({ location, target: targets[index] })) };
}

/** The conflicted files of an item that still hold the markers `prepare` wrote. */
function unresolvedFiles(loaded) {
  return loaded.item.files.filter((file) => file.result === "conflict" && CONFLICT_MARKER.test(loaded.files.get(file.path) ?? "")).map((file) => file.path);
}

/**
 * What changed in an item folder since prepare, besides the conflicted files (the agent's job) and `resolution.json`:
 * `changed` lists proposed files whose bytes differ or that are gone, `extra` the files prepare did not write.
 */
function driftOf(item) {
  const conflicted = new Set(item.files.filter((file) => file.result === "conflict").map((file) => file.path));
  const expected = item.proposedHashes && typeof item.proposedHashes === "object" ? item.proposedHashes : {};
  const actual = fileHashes(item.dir);
  const changed = Object.keys(expected).filter((name) => !conflicted.has(name) && actual[name] !== expected[name]);
  const extra = Object.keys(actual).filter((name) => name !== RESOLUTION_FILE && !conflicted.has(name) && !Object.hasOwn(expected, name));
  return { changed: changed.sort(), extra: extra.sort() };
}

/** The locations of an item whose project copy differs from the copy prepare merged. */
function changedLocations(project, item) {
  const recorded = item.projectHashes && typeof item.projectHashes === "object" ? item.projectHashes : {};
  return item.locations.filter((location) => !Object.hasOwn(recorded, location) || locationHash(project, item.kind, item.name, location) !== recorded[location]);
}

/** Why apply refuses one loaded item, one reason per problem; empty when it may be written. */
function refusalsOf(project, loaded) {
  const listed = (label, names) => (names.length > 0 ? [`${label}: ${names.join(", ")}`] : []);
  const drift = driftOf(loaded.item);
  return [
    ...listed("Conflict markers remain", unresolvedFiles(loaded)),
    ...listed("No resolution covers", unexplainedFiles(loaded.item)),
    ...listed("Proposed files changed outside the conflicts", drift.changed),
    ...listed("Files not in the plan", drift.extra),
    ...listed("The copy changed in the project after prepare", changedLocations(project, loaded.item)),
  ];
}

/** The `resolution.json` an agent wrote into an item folder, or null when it is missing or unreadable. */
function readResolution(item) {
  try {
    const resolution = JSON.parse(fs.readFileSync(path.join(item.dir, RESOLUTION_FILE), "utf8"));
    return resolution && typeof resolution === "object" ? resolution : null;
  } catch {
    return null;
  }
}

/** The hunks of a resolution that name a file, or an empty list. */
function hunksOf(resolution) {
  return Array.isArray(resolution?.hunks) ? resolution.hunks.filter((hunk) => hunk && typeof hunk.file === "string") : [];
}

/** The conflicted files of an item that `<item.dir>/resolution.json` does not name in `hunks[].file`; all of them without a readable resolution. */
function unexplainedFiles(item) {
  const named = hunksOf(readResolution(item)).map((hunk) => hunk.file);
  return item.files.filter((file) => file.result === "conflict" && !named.includes(file.path)).map((file) => file.path);
}

/** True when the project and the lock already hold the proposed result of an item. */
function isApplied(lock, loaded) {
  const { item, lockId, hash } = loaded;
  const entry = lock && Object.hasOwn(lock, lockId) ? lock[lockId] : null;
  const recorded = entry?.sourceCommit === item.versions.upstreamCommit && `${HASH_PREFIX}${entry.approved}` === hash;
  const written = loaded.targets.every(({ location, target }) => fs.existsSync(target) && copyAt(item.kind, item.name, null, location, target).contentHash === hash);
  return recorded && written;
}

/** Removes `directory` and its parents up to `root` while they are empty. */
function pruneEmpty(directory, root) {
  let current = directory;
  while (current !== path.resolve(root) && isInside(root, current) && fs.readdirSync(current).length === 0) {
    fs.rmdirSync(current);
    current = path.dirname(current);
  }
}

/** Writes LF `text` to `file` only when its content changes: an existing file keeps CRLF line endings and its mode; a new file gets LF. */
function writeText(file, text) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return;
  }
  const current = fs.readFileSync(file, "utf8");
  const wanted = CRLF.test(current) ? text.replace(/\r?\n/g, "\r\n") : text;
  if (wanted !== current) {
    const { mode } = fs.statSync(file);
    fs.writeFileSync(file, wanted);
    fs.chmodSync(file, mode);
  }
}

/** Writes the proposed files into one installed copy and removes the portable files the merge removed. */
function writeCopy(loaded, target) {
  if (loaded.item.kind === "agent") {
    writeText(target, loaded.files.get(`${loaded.item.name}.md`));
    return;
  }
  for (const [name, text] of loaded.files) {
    const file = path.resolve(target, name);
    if (!isInside(target, file)) {
      throw new Error(`An artifact file path leaves its folder: ${name}`);
    }
    writeText(file, text);
  }
  if (!fs.existsSync(target)) {
    return;
  }
  for (const name of listFiles(target)) {
    if (!loaded.files.has(name) && !isAdapterFile(name)) {
      fs.rmSync(path.join(target, name));
      pruneEmpty(path.dirname(path.join(target, name)), target);
    }
  }
}

/** Records the new base and the approved hash of a written item; returns true when the result still differs from upstream. */
function recordApplied(project, marketplace, loaded) {
  const { item, lockId, hash } = loaded;
  const lock = readLock(project);
  const previous = lock && Object.hasOwn(lock, lockId) ? lock[lockId] : null;
  const location = item.locations.includes(previous?.location) ? previous.location : item.locations[0];
  const approved = hash.slice(HASH_PREFIX.length);
  const entry = record(project, lockId, { marketplace, baseCommit: item.versions.upstreamCommit, approved, location });
  return entry.hash !== hash;
}

/** Removes an approval that the light marketplace-upstream watch could still act on; a handoff belongs to the two-PR sync. */
function clearHandoffApproval(project, id) {
  const lock = readLock(project);
  if (lock && Object.hasOwn(lock, id)) {
    record(project, id, { clearApproved: true });
  }
}

/** The result of one plan item in an apply report. */
function itemResult(selected, written, push, id) {
  if (!selected.includes(id)) {
    return "not selected";
  }
  if (written.includes(id) && push.includes(id)) {
    return "written and handed off to the two-PR sync";
  }
  if (written.includes(id)) {
    return "written";
  }
  if (push.includes(id)) {
    return "handed off to the two-PR sync";
  }
  return "already applied";
}

/**
 * Applies the selected items of the plan in `plan` (the file prepare wrote, outside the work directory) to `project`
 * and records their new base in its lock. Refuses a plan prepared for another project or marketplace and an unknown id.
 * Then it checks every selected item that is not applied yet and writes nothing when any of them is refused (see
 * `refusalsOf`), naming each item and why. Then it writes every item without a local change, installs the missing
 * ones, records them in the lock, and hands every selected item with a local change to the two-PR sync without
 * writing it.
 * `applied` lists the items written, `skipped` every other item of the plan (not selected, already applied, or
 * handed off), `upstream` the written items whose result still differs from the marketplace, `push` the selected
 * local-change items handed off to the two-PR sync (`olko-marketplace-skill-sync`), `pushArtifacts` their names and
 * `pushArtifactsJson` that list as a JSON array for a workflow call, and `items` the result per item.
 * Selected source rows are checked in the same pass and applied first (see applySource); `gh` runs gh and
 * `termsFile` is the sanitize gate's terms file.
 */
export function apply({ plan: planFile, project, marketplace, selected, gh, termsFile }) {
  const plan = readPlan(planFile);
  if (path.resolve(String(plan.project)) !== path.resolve(project)) {
    throw new Error("The plan was prepared for another project");
  }
  if (path.resolve(String(plan.marketplace)) !== path.resolve(marketplace)) {
    throw new Error("The plan was prepared for another marketplace checkout");
  }
  const unknown = selected.filter((id) => !plan.ids.includes(id));
  if (unknown.length > 0) {
    throw new Error(`Not in the plan: ${unknown.join(", ")}`);
  }
  const chosen = plan.items.filter((item) => selected.includes(item.id));
  const sourceChosen = chosen.filter(isSourceItem);
  const loadedItems = chosen.filter((item) => !isSourceItem(item)).map((item) => loadItem(project, plan.out, item));
  const lock = readLock(project);
  const pending = loadedItems.filter((candidate) => candidate.item.localChange === true || !isApplied(lock, candidate));
  const refused = [
    ...sourceChosen.map((item) => ({ id: item.id, reasons: sourceRefusals(project, item) })),
    ...pending.map((loaded) => ({ id: loaded.item.id, reasons: refusalsOf(project, loaded) })),
  ].filter((entry) => entry.reasons.length > 0);
  if (refused.length > 0) {
    throw new Error(`Nothing was written. ${refused.map((entry) => `${entry.id}: ${entry.reasons.join("; ")}`).join(". ")}`);
  }
  const sourceResults = applySource(project, sourceChosen, { gh, termsFile });
  const writes = pending.filter((loaded) => loaded.item.localChange !== true || loaded.item.upstreamMoved === true);
  const handoffs = pending.filter((loaded) => loaded.item.localChange === true);
  for (const loaded of writes) {
    for (const { target } of loaded.targets) {
      writeCopy(loaded, target);
    }
  }
  const written = writes.map((loaded) => loaded.item.id);
  const push = handoffs.map((loaded) => loaded.item.id);
  const pushArtifacts = [...new Set(handoffs.map((loaded) => loaded.item.name))].sort();
  for (const loaded of handoffs) {
    clearHandoffApproval(project, loaded.item.id);
  }
  const upstream = writes.filter((loaded) => loaded.item.localChange !== true && recordApplied(project, marketplace, loaded)).map((loaded) => loaded.item.id);
  const done = sourceResults.filter((result) => SOURCE_DONE_PREFIXES.some((prefix) => result.result.startsWith(prefix))).map((result) => result.id);
  const applied = plan.ids.filter((id) => written.includes(id) || done.includes(id));
  return {
    applied,
    skipped: plan.ids.filter((id) => !applied.includes(id) && !push.includes(id)),
    upstream,
    push,
    pushArtifacts,
    pushArtifactsJson: JSON.stringify(pushArtifacts),
    items: plan.ids.map((id) => sourceResults.find((result) => result.id === id) ?? { id, result: itemResult(selected, written, push, id), upstream: upstream.includes(id), ...(push.includes(id) ? { push: true } : {}) }),
  };
}

/** A version pair as "local -> upstream"; the short commits are added when the versions cannot tell the sides apart. */
function versionText(versions) {
  const { local, upstream, localCommit, upstreamCommit } = versions;
  if (local && upstream && local !== upstream) {
    return `${local} -> ${upstream}`;
  }
  const short = (commit) => String(commit ?? "").slice(0, SHORT_COMMIT);
  return `${local ?? "?"} (${short(localCommit)}) -> ${upstream ?? "?"} (${short(upstreamCommit)})`;
}

/** The text of a file, line endings normalized, or undefined when it does not exist. */
function readText(file) {
  return fs.existsSync(file) && fs.statSync(file).isFile() ? normalizeText(fs.readFileSync(file, "utf8")) : undefined;
}

/** The project copy of one item file at the item's first location. */
function projectFile(plan, item, name) {
  const target = copyAtLocation(plan.project, item.kind, item.name, item.locations[0])?.target;
  if (!target) {
    return undefined;
  }
  return item.kind === "agent" ? target : path.join(target, ...name.split("/"));
}

/** The diff lines from the project copy of a file to its proposed copy, at most DIFF_LINES of them. */
function resolutionDiff(plan, item, name) {
  const local = readText(projectFile(plan, item, name) ?? "");
  const proposed = readText(path.join(item.dir, ...name.split("/")));
  if (local === undefined || proposed === undefined) {
    return [proposed === undefined ? "the proposed copy removes this file" : "the project has no copy of this file; the proposed copy adds it"];
  }
  return diffLines(local, proposed);
}

/** The lines of one conflicted file: its kind, the agent's reason per hunk and the diff of the resolution. */
function conflictLines(plan, item, file, hunks) {
  const lines = [`Conflict in ${file.path} (${file.conflictKind}):`];
  const text = readText(path.join(item.dir, ...file.path.split("/")));
  if (text !== undefined && CONFLICT_MARKER.test(text)) {
    return [...lines, "  - conflict markers remain; apply refuses this item"];
  }
  const own = hunks.filter((hunk) => hunk.file === file.path);
  if (own.length === 0) {
    lines.push("  - no resolution yet; apply refuses this item");
  }
  for (const hunk of own) {
    lines.push(`  - ${String(hunk.reason ?? "no reason given")}${hunk.sure === true ? "" : " (unsure)"}`);
  }
  return [...lines, ...resolutionDiff(plan, item, file.path).map((line) => `    ${line}`)];
}

/** `count` followed by its singular or plural noun. */
function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** A list as "a, b and c"; an empty list is "no file". */
function listNames(names) {
  const list = [...new Set(names)].sort();
  if (list.length === 0) {
    return "no file";
  }
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** The distinct paths of the item files whose merge result is one of `results`. */
function resultFiles(item, ...results) {
  return [...new Set(item.files.filter((file) => results.includes(file.result)).map((file) => file.path))].sort();
}

/** The sentence that says how the resolver classified a local change. */
function classificationText(item, resolution) {
  const upstream = resolution?.upstream;
  if (!upstream || typeof upstream !== "object") {
    return item.action === "upstream"
      ? "not classified yet; the two-PR sync classifies it when it opens the marketplace PR"
      : "not classified yet; the resolve step classifies it before the row can be checked";
  }
  const portable = Array.isArray(upstream.portable) ? upstream.portable : [];
  const adapter = Array.isArray(upstream.adapter) ? upstream.adapter : [];
  if (portable.length > 0 && adapter.length > 0) {
    return `${plural(portable.length, "portable hunk")} and ${plural(adapter.length, "project-specific hunk")}`;
  }
  if (portable.length > 0) {
    return "portable";
  }
  if (adapter.length > 0) {
    return "project-specific, so it stays in the project";
  }
  return "empty, so nothing would go upstream";
}

/** The `Local change:` prose, two or three sentences. */
function localChangeProse(item, resolution) {
  const name = `${item.kind} ${item.name}`;
  if (item.action === "install") {
    return `The project does not have ${name}, so there is no local copy to compare or change. Installing it adds the marketplace files to ${item.locations[0]}.`;
  }
  const local = resultFiles(item, "local", "clean", "conflict");
  if (item.align) {
    return `The project copy of ${name} has no content change from the marketplace HEAD; it only lacks the bookkeeping version line. Applying this row aligns the copy to ${item.versions.upstream ?? "the marketplace version"} and writes the registry version line.`;
  }
  if (local.length === 0) {
    return `The project copy of ${name} has no local change from base version ${item.versions.local ?? "unknown"}; it is the marketplace copy at that version. The adapter (project.md, *.local.*, the model line) stays out of the comparison.`;
  }
  const change = `The project copy of ${name} changes ${listNames(local)} from base version ${item.versions.local ?? "unknown"}.`;
  const classification = `The local change is ${classificationText(item, resolution)}.`;
  const behavior = item.upstreamMoved === true
    ? "Applying this row writes the merged update into the project, then hands the local change to the two-PR sync."
    : "Applying this row hands the local change to the two-PR sync; it writes nothing in the project now.";
  return `${change} ${classification} ${behavior}`;
}

/** The `Remote change:` prose, two or three sentences. */
function remoteChangeProse(item) {
  const name = `${item.kind} ${item.name}`;
  const upstream = item.versions.upstream ?? "unknown";
  const commit = String(item.versions.upstreamCommit ?? "").slice(0, SHORT_COMMIT);
  if (item.action === "install") {
    return `The marketplace remote provides ${name} version ${upstream} at commit ${commit}. The package contains ${plural(item.files.length, "file")}: ${listNames(item.files.map((file) => file.path))}.`;
  }
  if (item.align) {
    return `The marketplace HEAD for ${name} is version ${upstream} at commit ${commit}. The only remote difference is the bookkeeping version line, not the content.`;
  }
  if (item.action === "upstream") {
    return `The marketplace remote has no newer content for this artifact; the newest version is ${upstream} at commit ${commit}. The remote therefore contributes no file change to this merge.`;
  }
  const remote = resultFiles(item, "upstream", "clean", "conflict");
  if (remote.length === 0) {
    return `The marketplace remote has no newer content for ${name}; its version is still ${upstream} at commit ${commit}. The remote did not move from the base version.`;
  }
  return `The marketplace remote changes ${listNames(remote)} from ${item.versions.local ?? "unknown"} to ${upstream}. The newest marketplace commit is ${commit}. This is newer marketplace content, not a project change.`;
}

/** The `Differences:` prose, five or six sentences. */
function differencesProse(item) {
  const files = item.files.map((file) => file.path);
  const local = resultFiles(item, "local", "clean", "conflict");
  const remote = resultFiles(item, "upstream", "clean", "conflict");
  const clean = resultFiles(item, "clean");
  const upstreamOnly = resultFiles(item, "upstream");
  const localOnly = resultFiles(item, "local");
  const conflicts = resultFiles(item, "conflict");
  const proposed = item.proposedHashes && typeof item.proposedHashes === "object" ? Object.keys(item.proposedHashes).length : files.length;
  if (item.action === "install") {
    return [
      `The comparison covers ${plural(files.length, "marketplace file")}: ${listNames(files)}.`,
      "The project has no local copy, so every file is new.",
      `The install writes all ${plural(files.length, "file")} into ${item.locations[0]}.`,
      "No conflict exists because there is nothing to merge.",
      `The proposed copy holds ${plural(proposed, "file")} and no adapter file.`,
      "The lock records the marketplace commit and the approved content hash.",
    ].join(" ");
  }
  return [
    `The comparison covers ${plural(files.length, "file")}: ${listNames(files)}.`,
    `Local changes touch ${listNames(local)}; remote changes touch ${listNames(remote)}.`,
    item.action === "upstream"
      ? "The proposed copy is the local copy, so no file takes remote text."
      : `The merge is clean for ${listNames(clean)}, takes the remote text for ${listNames(upstreamOnly)}, and keeps the local text for ${listNames(localOnly)}.`,
    conflicts.length > 0 ? `Conflicts: ${listNames(conflicts)}.` : "No conflict remains.",
    `The proposed copy holds ${plural(proposed, "file")} and leaves out the adapter files.`,
    item.localChange === true
      ? item.upstreamMoved === true
        ? "Applying the row writes the merged update and hands the local change to the two-PR sync."
        : "Applying the row hands the local change to the two-PR sync; it writes nothing in the project now."
      : item.kind === "skill"
        ? `The front matter version is ${item.versions.upstream ?? "unchanged"}; the registry version line is written.`
        : `The front matter version is ${item.versions.upstream ?? "unchanged"}; the project model line is preserved.`,
  ].join(" ");
}

/** The `Recommendation:` prose, exactly one sentence. */
function recommendationProse(item, resolution) {
  if (item.action === "install") {
    return "Install it if the installed agent or skill needs it.";
  }
  if (typeof item.versionConflict === "string") {
    return "Do not apply it until the version conflict is resolved.";
  }
  if (item.files.some((file) => file.result === "conflict")) {
    return "Apply it only after every conflict is resolved and marked sure.";
  }
  if (item.localChange === true) {
    return item.upstreamMoved === true
      ? "Check it to write the newer marketplace version and hand the local change to the two-PR sync, which opens the marketplace PR first and the local PR after the merge."
      : "Check it to hand the local change to the two-PR sync, which opens the marketplace PR first and the local PR after the merge.";
  }
  if (item.align) {
    return "Apply it to align the bookkeeping version line.";
  }
  return "Apply it to take the newer marketplace version.";
}

/** The `Risk:` prose, exactly two sentences. */
function riskProse(item, resolution) {
  if (item.action === "install") {
    return "the new files add an artifact the project does not use yet, but nothing is overwritten because the target path is empty. The gain is the dependency the installed copy requires and a clean lock entry.";
  }
  if (typeof item.versionConflict === "string") {
    return "applying over a version conflict can overwrite one side of a real change, so the row stays unchecked. The gain of waiting is a clean version history and no lost text.";
  }
  if (item.files.some((file) => file.result === "conflict")) {
    return "choosing the wrong side of a conflicted hunk can drop local or upstream text, so the row stays unchecked until every hunk is explained and sure. The gain is a merged copy that keeps both intents where the resolver can prove it.";
  }
  if (item.localChange === true) {
    return item.upstreamMoved === true
      ? "the merge writes newer marketplace text over the base, then the two-PR sync opens the marketplace PR and the local PR, so local intent that is not portable or in the adapter can be lost. The gain is the marketplace update, a matching version in both repositories and a local PR for the project-specific part."
      : "the marketplace PR lands before the local PR, so the project version stays behind until the sync installs the merged version, but the local change is not lost. The gain is a matching version in both repositories and a local PR for the project-specific part.";
  }
  if (item.align) {
    return "only the bookkeeping version line changes, so no project content is lost. The gain is a clean status and a version that matches the registry.";
  }
  return "the update replaces the base text with newer marketplace text, so local intent that is not in the adapter is lost. The gain is the marketplace fix and the new version, while the adapter and model line stay.";
}

/** The indented evidence under `Local change:` and `Differences:`. */
function detailEvidence(plan, item, resolution, { drift, exists }) {
  const local = [];
  const differences = [];
  if (item.action === "install") {
    differences.push(`Not installed: applying installs ${item.kind} ${item.name} ${item.versions.upstream ?? ""} from ${String(item.versions.upstreamCommit).slice(0, SHORT_COMMIT)}.`.trim());
    differences.push(...driftLines(drift));
    if (exists) {
      differences.push("The target already exists; apply refuses this row.");
    }
    return { "Local change": local, Differences: differences };
  }
  if (item.align) {
    local.push("Aligns to the current marketplace version: it adds or fixes the bookkeeping version line.");
  }
  local.push(...upstreamLines(item, resolution));
  if (typeof item.versionConflict === "string") {
    differences.push(item.versionConflict);
  }
  differences.push(...driftLines(drift));
  if (item.baseGuessed) {
    differences.push("Base guessed: the project lock does not record which marketplace version this copy came from.");
  }
  const clean = item.files.filter((file) => file.result !== "conflict");
  if (clean.length > 0) {
    differences.push(`Merged cleanly: ${clean.map((file) => `${file.path} (${file.result})`).join(", ")}`);
  }
  for (const file of item.files.filter((entry) => entry.result === "conflict")) {
    differences.push(...conflictLines(plan, item, file, hunksOf(resolution)));
  }
  return { "Local change": local, Differences: differences };
}

/** The five-section detail of one merge row: local change, remote change, differences, recommendation, risk. */
function buildDetail(plan, item, resolution, options) {
  const risk = riskProse(item, resolution);
  const prose = {
    "Local change": localChangeProse(item, resolution),
    "Remote change": remoteChangeProse(item),
    Differences: differencesProse(item),
    Recommendation: recommendationProse(item, resolution),
    Risk: `${risk.charAt(0).toUpperCase()}${risk.slice(1)}`,
  };
  const evidence = detailEvidence(plan, item, resolution, options);
  return SECTIONS.flatMap((label) => [`${label}: ${prose[label]}`, ...(evidence[label] ?? []).map((line) => `  ${line}`)]).join("\n");
}

/** The lines that say what would go upstream as a draft PR. */
function upstreamLines(item, resolution) {
  if (item.localChange !== true) {
    return ["Upstream: nothing to send (no local change)."];
  }
  const lines = ["Handed off: applying hands this row to the two-PR sync (olko-marketplace-skill-sync). It bumps the version in the marketplace PR by patch, merges that PR first, then installs the merged version and opens the local PR."];
  const upstream = resolution?.upstream;
  if (!upstream || typeof upstream !== "object") {
    return [...lines, "Upstream: not classified yet; the two-PR sync classifies the change before the marketplace PR."];
  }
  const portable = Array.isArray(upstream.portable) ? upstream.portable.map(String) : [];
  const adapter = Array.isArray(upstream.adapter) ? upstream.adapter.map(String) : [];
  return [
    ...lines,
    portable.length > 0 ? `Upstream part: ${portable.join("; ")}` : "Upstream: nothing portable; the change stays in the project.",
    ...(adapter.length > 0 ? [`Stays in the project: ${adapter.join("; ")}`] : []),
  ];
}

/** The lines that say which files changed in the item folder outside the conflicts since prepare. */
function driftLines(drift) {
  return [
    ...(drift.changed.length > 0 ? [`Changed outside the conflicts: ${drift.changed.join(", ")}; apply refuses this item.`] : []),
    ...(drift.extra.length > 0 ? [`Not in the plan: ${drift.extra.join(", ")}; apply refuses this item.`] : []),
  ];
}

/** One row of the merge question for a plan item. */
function summaryRow(plan, item) {
  if (typeof item.dir !== "string" || !isInside(plan.out, item.dir)) {
    throw new Error(`The folder of ${item.id} is outside the work directory`);
  }
  const resolution = readResolution(item);
  const hunks = hunksOf(resolution);
  const conflicts = item.files.filter((file) => file.result === "conflict");
  const clean = item.files.filter((file) => file.result !== "conflict");
  const unresolved = conflicts.some((file) => CONFLICT_MARKER.test(readText(path.join(item.dir, ...file.path.split("/"))) ?? ""));
  const location = item.id.includes("@") ? ` at ${item.locations.join(", ")}` : "";
  const drift = driftOf(item);
  const drifted = drift.changed.length > 0 || drift.extra.length > 0;
  const target = item.action === "install" ? targetOf(plan.project, item.kind, item.name, item.locations[0]) : undefined;
  const exists = target !== undefined && fs.existsSync(target);
  const detail = buildDetail(plan, item, resolution, { drift, exists });
  const evaluation = evaluateDetail(detail, { name: item.name, files: item.files.map((file) => file.path) });
  if (item.action === "install") {
    return {
      id: item.id,
      label: `${item.kind} ${item.name} (missing) ${item.versions.upstream ?? ""}`.trim(),
      detail,
      checked: !drifted && !exists && evaluation.ok,
      detailEvaluation: evaluation,
    };
  }
  if (item.action === "upstream") {
    return {
      id: item.id,
      label: `${item.kind} ${item.name}${location} (local change${item.versions.local ? `, base ${item.versions.local}` : ""})`,
      detail,
      checked: false,
      upload: true,
      detailEvaluation: evaluation,
    };
  }
  const classified = item.state !== "modified" || item.localChange !== true || (resolution?.upstream !== null && typeof resolution?.upstream === "object");
  const sure = classified && hunks.every((hunk) => hunk.sure === true);
  return {
    id: item.id,
    label: `${item.kind} ${item.name}${location} (${item.state}) ${versionText(item.versions)}`,
    detail,
    checked: !item.baseGuessed && !item.versionConflict && !unresolved && !drifted && unexplainedFiles(item).length === 0 && sure && evaluation.ok,
    ...(item.localChange === true ? { upload: true } : {}),
    detailEvaluation: evaluation,
  };
}

/**
 * The rows of the one merge question for the plan in `plan` (the file prepare wrote): per item a label (kind, name,
 * state, versions), a five-section detail (local change, remote change, differences, recommendation, risk), whether it
 * is checked by default (a known base, every conflict resolved and explained, every hunk sure, no file changed outside
 * the conflicts, an update item classified and a detail that passes the evaluator), and `upload` for a row that pushes
 * a local change. A push row always starts unchecked. Reads only.
 */
export function summary({ plan: planFile }) {
  const plan = readPlan(planFile);
  const items = plan.items.map((item) => (isSourceItem(item) ? sourceRow(plan.project, item) : summaryRow(plan, item)));
  const evaluated = items.filter((item) => item.detailEvaluation);
  const failures = evaluated.filter((item) => !item.detailEvaluation.ok);
  return {
    ids: plan.ids,
    items,
    detailOk: failures.length === 0,
    ...(failures.length > 0 ? { detailErrors: failures.map((item) => ({ id: item.id, errors: item.detailEvaluation.errors })) } : {}),
  };
}

function requireFlag(options, key, flag) {
  if (!options[key]) {
    throw new Error(`Missing ${flag}`);
  }
  return path.resolve(options[key]);
}

function runPrepare(rest) {
  const options = parseFlags(rest, { values: { "--project": "project", "--marketplace": "marketplace", "--out": "out", "--plan": "plan" }, switches: { "--no-fetch": "noFetch", "--json": "json" } });
  const project = requireFlag(options, "project", "--project");
  const marketplace = requireFlag(options, "marketplace", "--marketplace");
  const out = requireFlag(options, "out", "--out");
  const plan = prepare({
    project,
    marketplace,
    out,
    plan: options.plan ? path.resolve(options.plan) : defaultPlanFile(out),
    fetch: !options.noFetch,
  });
  return { result: plan, json: options.json };
}

function runApply(rest) {
  const options = parseFlags(rest, { values: { "--plan": "plan", "--project": "project", "--marketplace": "marketplace", "--selected": "selected", "--terms-file": "termsFile" }, switches: { "--json": "json" } });
  if (!options.selected) {
    throw new Error("Missing --selected <id,id,...|none>");
  }
  const selected = options.selected === NONE ? [] : [...new Set(options.selected.split(",").filter(Boolean))];
  const result = apply({
    plan: requireFlag(options, "plan", "--plan"),
    project: requireFlag(options, "project", "--project"),
    marketplace: requireFlag(options, "marketplace", "--marketplace"),
    selected,
    termsFile: options.termsFile ? path.resolve(options.termsFile) : undefined,
  });
  return { result, json: options.json };
}

function runSummary(rest) {
  const options = parseFlags(rest, { values: { "--plan": "plan" }, switches: { "--json": "json" } });
  return { result: summary({ plan: requireFlag(options, "plan", "--plan") }), json: options.json };
}

function runEvaluate(rest) {
  const options = parseFlags(rest, { values: { "--plan": "plan" }, switches: { "--json": "json" } });
  const result = evaluateSummary(summary({ plan: requireFlag(options, "plan", "--plan") }));
  if (!result.ok) {
    process.exitCode = 1;
  }
  return { result, json: options.json };
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const commands = { [PREPARE]: runPrepare, [SUMMARY]: runSummary, [EVALUATE]: runEvaluate, [APPLY]: runApply };
  if (!Object.hasOwn(commands, command ?? "")) {
    throw new Error(`Unknown command: ${command}. Use ${PREPARE}, ${SUMMARY}, ${EVALUATE} or ${APPLY}.`);
  }
  const { result, json } = commands[command](rest);
  console.log(json ? JSON.stringify(result, null, 2) : JSON.stringify(result));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
