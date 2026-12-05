---
name: olko-factory-workflow-sync
version: 0.3.2
description: "Script commands that keep the Software Factory workflows in step with the Olko marketplace: scan the lock for changed, removed and new sources, count mapping rounds and validate, build the YAML diff, plan the publish, and lock or revert. Use when you run the workflow sync loop or a mapping round of it. Triggers: 'workflow sync', 'sync factory workflows', 'factory workflows stale', 'olko-factory-workflow-sync'."
---

# olko-factory-workflow-sync

## Routing Summary
Deterministic commands for the factory workflow sync loop. Run each command as `node <this skill>/scripts/workflow-sync.mjs <command> [flags]`. The factory work runs through the factory entry points `sources:lock` and `workflows:validate` (scripts of `<factory>/package.json`), never through factory source paths. Each command prints one JSON object on stdout. Exit code 0 means success. Any other exit code means an error, with the message on stderr: report the error and stop.

## Commands
- `scan [--marketplace <checkout>] [--factory <factory folder>] [--workflows <folder>] [--state-dir <folder>] [--only <name>]...`
  Compares `workflows.lock.json` with the marketplace and saves a copy of every YAML file in `<state dir>/snapshot`. Without flags, it uses the marketplace checkout that contains this skill, its `factory` folder and `factory/workflows`, and it makes a new temporary state folder. An installed copy is not inside a checkout (no `registry.json` four folders up): it uses `FACTORY_MARKETPLACE_DIR` and `FACTORY_DIR` (default `<marketplace>/factory`), and exits 2 when neither `--marketplace` nor `FACTORY_MARKETPLACE_DIR` is set. `--only` (repeatable, or one comma-separated list) keeps only the items whose source is one of these skill or agent names, for example the artifacts installed in one project; without it, every item is kept.
  Output: `stateDir`, `workflows`, `marketplace`, `factory`, `head`, `pending` (the number of sources plus workflows missing from the lock), `summary`, and `items`: one per source, `{n, kind: changed|missing|new, source, ask, itemFile}`. `missing` means the source was removed from the marketplace. `ask` is true only for `new`, a new main agent. The `itemFile` JSON names the YAML files that implement the source (`yamlFiles`), every file of the workflows that contain them (`family`) and the `diffFile` with the source diff (the full text for a new agent).
- `round --state-dir <dir> --source <source> [--needs-op "<line>"]... [--last-verdict <pass|fail>] [--last-engine-gaps <n>]`
  Ends one mapping round of a source. It records the verdict of the verifier of the previous round (the `--last-*` flags), counts this round, sets the verdict of this source to open, keeps the `needs engine op` lines, and runs the factory validator. Output: `source`, `round`, `valid`, `errors` (up to 20 validator lines).
- `diff --state-dir <dir> [--last-verdict <pass|fail>] [--last-engine-gaps <n>]`
  Records the last verifier verdict, then compares the YAML with the copy from `scan`. Output: `stat` (`no YAML changed` when nothing changed), `changed` (the number of changed files), `diffFile` (the full diff), `needsOp`, `open` (sources whose last verdict was not pass). `needsOp` and `open` are text with one entry per line, or `none`.
- `publish-plan --state-dir <dir>`
  Read-only: compares the YAML with the copy from `scan` and returns what a publish step needs. Output: `stateDir`, `marketplace`, `factory`, `workflows`, `head`, `repo` (the GitHub owner/name of the marketplace remote, or null), `branch` (a feature branch named after the state folder), `lockFile` (the lock relative to the marketplace, or null when it is outside the checkout), `lockChanged`, `changedFiles`, `addedFiles`, `deletedFiles` (paths relative to the marketplace), `sources` (source, kind, round, verdict, needsOp, engineGaps, yamlFiles), `report`, and `diffStat`. It changes nothing.
- `finish --state-dir <dir> --decision <approve|revert|none>`
  `approve` locks the workflows whose every changed source passed, plus the workflows missing from the lock that have no source that did not pass, at the marketplace commit of `scan`. A clean diff (`diff` reported `open` and `needsOp` both `none`) is approved without asking; a diff with an open source or engine work needs the user's decision. A workflow shared by a passing and a failing source keeps its current lock entry. It validates the workflows first and refuses (exit 2) when they are invalid; with nothing to lock it leaves the lock unchanged, and the report names every workflow it did not move and why. `revert` puts every YAML file back from the copy and removes new ones; the lock is unchanged. `none` (the default) changes no file. Output: `decision`, `locked`, `report`.

## Rules
- Pass the `--last-*` flags exactly as the caller gives them; never invent a verdict.
- `--last-engine-gaps` has an effect only together with `--last-verdict`. Every verdict other than `pass` is recorded as open.
- A flag value that starts with `--` is read as a new flag. Do not start a `--needs-op` line with `--`.
- Never edit `sync.json`, the copy or the lock by hand; only these commands change them.
