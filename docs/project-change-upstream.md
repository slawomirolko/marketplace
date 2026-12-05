# Project Change Upstream

A project that installed marketplace skills or agents may change them locally. This
flow finds those changes and turns each one into a draft marketplace PR, but only
after a person says so. A person always merges or closes the PR.

## Parts

| Part | Role |
|------|------|
| `.agents/marketplace.lock.json` (in the project) | Provenance per installed artifact: marketplace version, source commit, content hash without the project adapter (`project.md`, `*.local.*`, the agent `model:` line). Commit it with the project. |
| `scripts/olko-marketplace-lock.mjs` | `init` writes the lock (finds the base version in marketplace history), `status` lists changed artifacts, `record` stores a pending PR or a rejected content hash, moves the base (`--marketplace <dir> --base-commit <sha>` sets version, source commit, hash and files from that marketplace commit and creates a missing entry) and stores an approved content hash (`--approved <sha256>`; `status` reports `approved` when it equals the copy's `contentHash`). `approved --artifact <id> --content-hash <sha256>` answers `{ approved, reason }`: true only when the lock entry's `approved` equals that hash and the installed copy still holds that content; the upstream workflow routes on it. Reads installed copies through the shared model, see [Installed-artifact model](#installed-artifact-model). |
| `scripts/olko-sanitize.mjs` | Blocking gate, see [Sanitize gate](#sanitize-gate). Exit 0 clean, 2 blocked, 1 failed. |
| `scripts/relock-workflows.mjs` | Relocks the factory workflows one publish changed: it diffs the publish commit against its base, recomputes the hashes of the recorded source files it touched and, with `--push`, commits and pushes the lock on the same branch. |
| `scripts/olko-upstream-plan.mjs` | Deterministic PR plan: `open`, `append` (open draft PR on the same base) or `skip` (duplicate, rejected, adapter-only). |
| `olko-marketplace-upstream` (agent and skill) | `stage`, `optimize` and `publish` steps, plus `resolve` for a merge. Draft PRs only; deny rules for merge, ready, reviewers and `gh api`. |
| Factory watch `marketplace-upstream` | Every 10 minutes, per known project with a lock, runs `status`. A change whose hash is the same in two checks starts one `olko-marketplace-upstream` run. |
| `scripts/olko-marketplace-merge.mjs` and workflow `olko-marketplace-merge` | Brings marketplace updates into a project, see [Merge updates](#merge-updates). |
| `scripts/merge-detail-evaluator.mjs` | Checks the five-part detail of every merge row: the labels and order, the sentence counts and the required facts. |
| Factory viewer | Shows "Waiting for your decision" with `ok` / `no` for runs the viewer process owns. |

## Script ownership

`olko-marketplace-lock.mjs`, `olko-sanitize.mjs` and `olko-upstream-plan.mjs` are marketplace gates,
owned by the marketplace checkout and kept in its root `scripts/` folder. They are not files of the
`olko-marketplace-upstream` skill and are never installed with it:

- The upstream flow always works in a marketplace checkout (the stage, the publish worktree and the
  lock all need one), so the gates can always run from `<marketplace>/scripts/`.
- The factory workflow and the skill call them by that path. A change to a gate is a marketplace
  change with its tests in `scripts/`; it does not bump the skill version.
- The lock imports the installed-artifact model from the `olko-factory-project` skill in the same
  checkout (see below); the gates share `scripts/lib/cli.mjs` with the other root scripts.

## Flow

1. Install skills or agents, then run once in the project's marketplace checkout:
   `node scripts/olko-marketplace-lock.mjs init --project <project> --marketplace <marketplace checkout>`.
2. The factory knows a project when it is registered in the project registry (`~/.skill-factory/projects.json`, or the file named by `FACTORY_PROJECTS_FILE`), when a factory run used it (`input.project`), or when it is in the `dirs` list of `projects.json` in the factory data directory.
3. Edit an installed artifact in the project. After two checks without further change, the viewer asks.
4. `no`: the content hash is recorded as rejected; the same content is never offered again.
5. `ok`: the factory runs the steps in the background with the watch's CLI backend (set `FACTORY_WATCH_MODEL` in the factory's environment to pick the model for every tier, for example the model your OpenCode agents use): stage (adapter hunks stay out), optimize, sanitize gate, plan, publish (draft PR, label `upstream-candidate`). The PR is recorded as pending in the lock.
6. Review the draft PR on GitHub. Merge or close it yourself.

## Merge updates

Use this flow to bring marketplace updates into one project. It covers every installed copy that
is `outdated`, every `modified` copy whose marketplace source moved on after its base, every
`modified` copy whose content matches the marketplace HEAD but lacks the bookkeeping `version:`
line (`alignable`: applying the row writes the HEAD copy plus the registry version line), every
`modified` copy with a local change (a push row: applying it hands the artifact to the two-PR
sync, which writes nothing in the project now), and every `missing` artifact an installed copy
requires (applying the row installs the HEAD copy). A `local-only` copy has no marketplace
counterpart, so it is not a difference and never gets a row.
When the
project is a marketplace source checkout, it also synchronizes the checkout with its remote (see
[Marketplace source checkout](#marketplace-source-checkout)). The steps run in the factory workflow `olko-marketplace-merge` (input `project` or `projectId`, and
`marketplace`), and a person makes every decision.

### Start

In the factory viewer, open the project and click **Merge updates**. It sits next to the status
button: **Check status** before the project has a status, **Re-check status** after. The button
is enabled when the latest status has either:

- an installed skill or agent in state `outdated`, or
- an installed skill or agent in state `modified`: the marketplace moved on after its base, the
  content matches the marketplace HEAD but the bookkeeping `version:` line is missing
  (`alignable`), or the copy holds a local change with no newer marketplace version (a push row),
  or
- a `missing` skill or agent that an installed copy requires, or
- in a marketplace source checkout, commits behind its remote branch (the status reports
  `behind` and `ahead` against the branch it tracks, else the origin default branch, whatever
  files the commits touch), or a `modified`, `local-only` or `unknown-base` skill or agent, or a
  changed factory workflow (`localWorkflows`).

When the button is disabled, its title says why. For a source checkout it states the counts, for
example "0 commits behind and 3 commits ahead of origin/main".

### Steps

1. **Prepare.** `node scripts/olko-marketplace-merge.mjs prepare` merges the base, the local copy
   (adapter excluded) and the upstream text with `git merge-file`. The front matter `version:`
   line is bookkeeping, not content: the merge ignores it when comparing and writes the version
   from `registry.json` or the agent manifest, adding it to a skill that lacks it. An
   `alignable` row (content matches HEAD, the version line is missing) takes the HEAD copy and
   the registry version line. A `missing` row takes the HEAD copy for installation. A `modified`
   copy with a local change becomes a push row: its proposed copy is the local change, so applying
   it writes nothing; it hands the artifact to the two-PR sync. The result
   goes into a new work folder, `<factory home>/merges/<run id>` (`FACTORY_HOME_DIR` or
   `~/.skill-factory`). The plan goes next to it,
   `<factory home>/merges/<run id>.plan.json`, outside the folder the agent may edit; the work
   folder holds only a copy of it for the agent. The plan records a hash of each project copy and
   of each proposed file. Nothing is written to the project or the marketplace.
2. **Resolve.** When there is a conflict or an update row with a local content change, the agent
   `olko-marketplace-upstream` runs its `resolve` step. It reads and edits
   files only inside the work folder, with the read and edit tools and no shell (the step sets
   `isolate: true`). It keeps newer upstream text where the hunks allow it, and writes
   `<item>/resolution.json` with a reason for each hunk and a classification of each local change
   as portable or project-specific. A push row is skipped here: the two-PR sync classifies it
   before it opens the marketplace PR.
3. **Summary.** The `summary` subcommand reads the plan and builds one row per artifact: kind,
   name, state, versions and a five-part detail in this order:
   - `Local change:` 2-3 sentences on what the project copy changes from its base;
   - `Remote change:` 2-3 sentences on what the marketplace remote changes;
   - `Differences:` 5-6 sentences on the exact files and merge results, with the conflict reasons
     and diff lines as indented evidence;
   - `Recommendation:` one sentence on how to proceed;
   - `Risk:` exactly two sentences on what is lost or gained, always last.

   The `merge-detail-evaluator` checks the labels, the order, the sentence counts and the
   required facts. A row whose detail fails is unchecked and `summary` reports `detailOk: false`
   with `detailErrors`; `evaluate --plan <file>` runs the same evaluator over the whole plan. A
   push row also carries `upload: true`, which the viewer draws as an upload mark; an update row
   with a local change carries it too.
4. **Decide.** The viewer asks one question with one checkbox per artifact. Choose **Apply
   selected** or **Apply none**. A push row always starts unchecked: pushing is your choice. Any
   other row starts unchecked when:
   - its five-part detail fails the evaluator;
   - it has a version conflict: its content differs from the version it is compared with while
     the version is the same ("Version conflict: same version <v>, different content": the copy
     and its base, or the copy and the marketplace), or both sides changed the version to
     different values ("Version conflict: local <a>, marketplace <b>"). Content is compared
     without the bookkeeping `version:` line. Versions come from the registry or agent manifest
     first, else the front matter (a workflow: its YAML `version`);
   - its base is guessed (the project lock does not record which marketplace version the copy
     came from, and the copy differs from the nearest version by more than the version line);
   - a resolved hunk is marked unsure;
   - an update artifact with a local content change has no upstream classification;
   - a conflict is unresolved (markers remain) or unexplained (no `resolution.json` hunk names
     the file);
   - a proposed file changed outside the conflicts, or the work folder holds a file that is not
     in the plan (`resolution.json` aside);
   - for a `missing` row, the target path already exists (it was installed after prepare).
5. **Apply.** `apply` takes the project and the marketplace from the run input and the plan from
   next to the work folder. It checks every selected artifact first and writes nothing when one
   of them still holds conflict markers, has an unexplained conflict, has a proposed file that
   changed outside the conflicts or a file not in the plan, or has a project copy that changed
   after prepare; the error names each artifact and why. Otherwise it writes every selected
   update (adapter files untouched; only changed files are written, CRLF files keep CRLF and
   files keep their mode) and installs every selected `missing` artifact. It records the new base
   and the approved content hash in `.agents/marketplace.lock.json` only for artifacts without a
   local change. A selected row with a local change is written when it also takes a newer
   marketplace version, and is returned as a handoff: `push` (ids), `pushArtifacts` (names) and
   `pushArtifactsJson` (a JSON array for the workflow call).
6. **Two-PR sync.** When `pushArtifacts` is not empty, the workflow calls
   `olko-marketplace-skill-sync` with the project, the marketplace, those names and
   `decide: auto`. The sync opens the marketplace PR first, bumps the version there; after that PR
   merges it installs the merged version into the project and opens the local project PR with the
   local version bump. The merge run does not write those project copies itself, and it does not
   use the light `marketplace-upstream` watch for them. The workflow first has the
   `olko-worktree-lifecycle-manager` create a disposable worktree from `origin/main` and the sync
   works there, so the person's checkout may be on any branch and hold uncommitted changes. The
   worktree is left for the normal worktree lifecycle cleanup.
   The marketplace PR also relocks every workflow whose source file the publish changed
   (`scripts/relock-workflows.mjs`, pushed onto the same branch), so publishing an artifact does not
   leave `factory/workflows.lock.json` stale.

   The selection in the merge is the order, so the handoff passes `decide: auto`: the sync publishes
   every selected artifact as `adopt-minor`, creates a local-only artifact, and asks only about a
   `conflict`. It never leaves an artifact out on its own and never moves one to the project adapter
   by itself. It also skips the single test-suggestion question, so no tests are written in that
   mode. A standalone `olko-marketplace-skill-sync` run keeps `decide: ask` and asks for every
   difference.

An empty merge ends as done with "Nothing to merge".

### Marketplace source checkout

A marketplace source checkout keeps skills under `skills/<category>/` and lists them in
`registry.json`. Its rows come from `scripts/olko-marketplace-merge-source.mjs` and need no
resolve step, so a run with only these rows goes from prepare to the question.

- **Pull row** (`pull`): "Pull <n> commits from origin/<branch> (fast-forward)" when the current
  branch is behind the remote branch it tracks (else the origin default branch), whatever files
  the commits touch. The detail lists the commits. Applying it runs
  `git merge --ff-only` to exactly the commit the row shows, never a forced or merge-commit pull.
  The row starts unchecked, and apply refuses it, when the checkout has uncommitted changes to
  tracked files, untracked files the pull would overwrite, or commits that are not on the remote;
  the detail says which. A pull that git still refuses is reported as that row's result.
- **Publish rows** (`publish:<kind>:<name>`): one per `modified`, `local-only` or `unknown-base`
  skill or agent, and one per changed factory workflow (`factory/workflows/<name>.yaml`, kind
  `workflow`), that differs from the remote default branch. A workflow row also carries its own
  entry of `factory/workflows.lock.json` when the checkout changed it: the remote lock with only
  that entry replaced, so the entries of other workflows stay as the remote has them. The detail lists the changed files with a short
  diff. Applying one puts exactly that artifact's files (adapter files excluded) on the remote
  default branch in a temporary git worktree, stages them and runs the sanitize gate on the
  staged commit and on the PR title, body and commit message. Only when the gate passes does it
  commit, push the new branch `feature/upstream-<kind>-<name>-<hash8>` and open a draft PR with
  gh. It never pushes the default branch, never merges, never marks a PR ready and adds no
  reviewers. Your branch and working tree stay as they are. A row the gate blocks is reported by
  hit label only and nothing of it is pushed.
- The gate runs with `--config-only`: the checkout's own folder, repository and remote names are
  the marketplace's own, so only the configured leak terms (`leakTerms`, `forbiddenTerms`,
  `FACTORY_LEAK_TERMS`) and the secret patterns apply. Without a configured term the gate fails
  closed and the row is blocked.
- A publish row starts unchecked, and apply refuses it, when the remote changed the same artifact
  (for a workflow also its lock entry) after the checkout's commit (pull and merge first, so newer
  remote text is never replaced).
- A publish row also starts unchecked, though you may still check it, when it has a version
  conflict (for example a change without a version bump) or its state is `unknown-base` (it
  shares no file with any marketplace version).
- Apply refuses every selected row before any action when the checkout moved, or an artifact's
  files changed, after prepare. Then it pulls first and opens the draft PRs one by one.

### After apply

Every selected row with a local change is handed to `olko-marketplace-skill-sync`, the two-PR
sync. The merge itself writes nothing for those rows.

- The sync opens the marketplace PR first and bumps the version there (a skill in `SKILL.md` and
  `registry.json`, an agent in `agents/opencode/index.json`).
- After that PR merges, the sync installs the merged version into the project and opens the
  local project PR with the local version bump and the project-specific parts. That is the second
  repository PR the user asked for.
- The sync asks its own decisions (one per artifact) and may offer to merge the marketplace PR.
  A person still merges or closes each PR.
- The light `marketplace-upstream` watch is not used for merge handoffs. It remains the flow for
  a local change that a person approves outside Merge updates.

### What to check

- Each row: its base, its resolution reasons and its classification. A row with a local change
  shows the upload mark and says that checking it hands the artifact to the two-PR sync.
- Unchecked rows: they stay out of the project until someone checks them and applies again. A
  handoff row writes nothing even when checked, so it never changes the project copy.
- The project's `git status` after apply: selected updates, installed missing artifacts, and the
  lock for artifacts without a local change. A handoff row writes nothing unless it also takes a
  newer marketplace version. In a source checkout a pull moves the branch to the commits shown,
  and a publish row changes nothing in the checkout.

## Installed-artifact model

The lock and the project status scan (`olko-factory-project`, `scripts/project-scan.mjs`)
answer the same questions about an installed copy: what is installed, what its portable
content is, what its version is, and what its marketplace history is. One module answers them
for both: `skills/software-factory/olko-factory-project/scripts/installed-artifacts.mjs`.

- **Owner.** The module lives in the skill. An installed skill copy must work on its own, so a
  skill script cannot import the root `scripts/` folder; the lock always runs in a marketplace
  checkout, so it can import the module from the checkout path. The module imports only Node
  built-ins.
- **Locations.** `LOCATIONS` lists every harness folder (`.agents/skills`, `.claude/skills`,
  `.opencode/skills`, `.opencode/agents`, `.claude/agents`). The lock tracks the copies whose
  source exists at the marketplace HEAD, one per id: the first copy in that order. Each entry
  records its `location`; entries written before `location` existed fall back to
  `.agents/skills/<name>` and `.opencode/agents/<file>`.
- **Source paths.** `SOURCE_PATHS` is the one table of marketplace paths per kind and harness:
  `skills/<category>/<name>/`, `plugins/<plugin>/skills/<name>/`, `agents/opencode/<name>.md`
  (OpenCode agents), `plugins/<plugin>/agents/<name>.md` (Claude Code agents).
- **Adapter and portable text.** `project.md`, `*.local.*` and the agent `model:` line stay out,
  see [Skill Adaptation Contract](skill-adaptation-contract.md). CRLF and CR become LF.
- **Versions.** `registry.json` `skills[].version` (skills under `skills/<category>/`) and
  `agents/opencode/index.json` `agents[].version` at each commit; the front matter `version` when
  the index has none.
- **History.** The last `--depth` commits (default 40) of the source path, read with one
  `git cat-file --batch` per artifact. A copy older than the compared history is
  `unknown-base`; run again with a larger `--depth`.
- **State.** Exact match with HEAD: `current` (or `adapted` with an adapter or a project model);
  with an older commit: `outdated`; no exact match but a file equal to the nearest version:
  `modified` on a guessed base; no file in common: `unknown-base`. The nearest version has the
  fewest differing files, then the fewest differing lines, then is the newest.

Lock entry fields: `state` (at `init`), `version` and `sourceCommit` (the base; for `modified`
the nearest version, with `baseGuessed: true`), `base: "unknown"` with `nearestVersion` and
`nearestCommit` for `unknown-base`, `hash` and `files`, `location`, `pending`, `rejected`.

### Content hash

There is one content-hash format: `sha256:` plus the SHA-256 of each portable file's path, a
newline, its text and a newline, for every portable file in path order, plus the SHA-256 of each portable file (`hashFiles`). The lock
`hash`, the scan `contentHash`, the `status` `contentHash` (without the prefix) and the plan's
duplicate and rejected checks all use it. The lock `hash` is the hash of the base version (for
`unknown-base`, of the local copy at `init`).

The `olko-sync-state` hash (`sync-state.mjs hash`) is a different hash and is not comparable
with it: it hashes every file of the folder, the adapter and the agent model line included,
and has no prefix. It answers "did the folder change", not "did the marketplace content change".

## Security

- The marketplace is public. The sanitize gate blocks the run before anything leaves the machine; nothing is pushed when it finds a hit.
- The viewer accepts an answer only with its own request header (`x-factory-action: answer`), from a local origin and an allowed host, and only for runs its own process owns.
- Use a GitHub token limited to the marketplace repository (contents and pull requests). The flow never needs admin or workflow scopes.

## Sanitize gate

`scripts/olko-sanitize.mjs` blocks (exit 2) when a file name or line holds:

- a name derived from the project: every non-generic segment and the host of each git remote URL, the repository name (from `git rev-parse --git-common-dir`, so a worktree folder is not mistaken for it), the worktree and project folder names, package names, and the split parts of each (`billing-portal` also adds `billing` and `portal`);
- a private term (see [Forbidden terms](#forbidden-terms));
- a secret pattern: GitHub tokens, AWS access keys, Slack tokens, private key blocks, JWTs, connection strings with a password, email addresses outside placeholder domains, internal host names (`.internal`, `.corp`, `.lan`, `.local`);
- a binary file (UTF-16 with a byte order mark is decoded and scanned), or a symlink or other non-regular entry.

Matching folds Unicode (NFKC), drops zero-width characters and ignores case and the separators `-`, `_`, `.` and whitespace, so `BillingPortal`, `billing_portal` and `billing portal` all match, also inside longer words. A derived term shorter than four characters is not checked; the gate prints a warning with the count.

The workflow runs the gate twice. The `sanitize` node scans the stage directory (`--path`). The publish step stages the commit in a fresh marketplace worktree, then runs the gate on everything the draft PR publishes, before any push or `gh pr create`: the whole staged commit (`--staged <worktree>`: every added line, regenerated `registry.json` and index files included) and the commit message, PR title and PR body (`--text <file>`, reported as `text#n`). The PR body lists only file names found in the stage directory.

The gate fails closed (exit 1) when the project has no usable git remote or no private term is configured; `--allow-no-config` scans without them. Output never holds a value: a term is `#n`, a secret `#secret:<label>`, an error a fixed code such as `E_NO_TERMS`, and a file whose name holds a hit `#file<n>`.

## Forbidden terms

The repository is public, so it holds no list of forbidden words, not even hashed.
The sanitize gate reads them from private configuration only:

- `leakTerms` and `forbiddenTerms` (arrays of strings) in `~/.olko-sync/targets.json`
  (the folder named by `OLKO_SYNC_HOME`, or the file given with `--terms-file`), plus the
  last path segment of every sync target;
- `FACTORY_LEAK_TERMS`: comma-separated terms in the environment of the factory or shell.

Keep these values out of every tracked file, issue, PR and commit message.
