# OpenCode agents

This catalog distributes OpenCode V1 Markdown subagents separately from the
skill registry. `index.json` is the agent manifest; it declares each agent's
stack, role, definition file, and exact skills. The installer validates that
metadata and installs only the declared skills.

Roles are deliberately separated:

- `auditor` reviews and may make scoped edits, but cannot execute shell commands;
- `implementer` changes scoped code and tests, with shell commands requiring
  approval and Git history-changing commands denied;
- `test-runner` runs the affected tests without editing files.
- `orchestrator` coordinates a bounded workflow through its explicitly
  declared skills; it does not gain access to unrelated skills.
- `comparator` is read-only and reports a bounded comparison to its calling
  orchestrator; it may declare no skills.

`olko-plan-documentation-orchestrator` performs a saved-plan workflow in this
order: `olko-plan-editor`, `olko-investigate-existing`, then an optional second
`olko-plan-editor` pass to fold verified discrepancies back into the same plan.
It is a visible primary agent, intended for direct user invocation. For each technology in the technical document's implementation scope, it delegates a
read-only architecture and style review to the matching stack auditor, including
separate Kotlin/Android, React web, and React Native auditors. The
installer installs declared delegate agents and their declared skills with the
requesting agent.

`olko-marketplace-skill-sync-manager` is a visible primary agent for comparing
project-local skills with marketplace sources. It delegates one read-only
comparison per skill, aggregates the results, and waits for an explicit
per-skill decision before changing marketplace content, publishing, or
reinstalling anything. In `decide: auto` mode a conflict goes through
`olko-marketplace-sync-risk`, a read-only risk gate that reports `none` only for
a mechanical, lossless merge that keeps project-specific content out of the
marketplace; a zero-risk conflict is resolved without asking, and only a risky
one is put to the user. Every run that writes files must deliver two pull
requests: the marketplace one for portable artifacts, and a second one in the
local project for project adapters, local bindings, local-only versions, and the
reinstalled copies. The local pull request is not optional and is never replaced
by the marketplace merge.

`olko-implementation-orchestrator` writes failing tests before code: step 3a
delegates `olko-test-first-author` (one failing test per acceptance criterion, one call
per stack); step 3b implementers make those tests pass and never write or change
tests. Children return `Blocked:` instead of choosing a new dependency or
convention alone. Step 7c runs `olko-review-orchestrator` on the local Task diff.

Review runs with `mode: all`, so other orchestrators can call
`olko-review-orchestrator`. `olko-review-requirements-lens` checks the diff or a plan
against the acceptance criteria, and `olko-project-rules-check` checks confirmed findings
against the project's decision store (see `docs/skill-adaptation-contract.md` §9).
`olko-project-context` builds the store digest for a Task or a review: the binding
ADR and rule lines for the given paths, from `scripts/check-store.mjs` of
`olko-init-project-docs`. Implementers and checkers read that digest first and open
a full ADR only for a conflict.
Its PLAN ROUTE reviews a plan before the user approves it.

An orchestrator that calls `olko-review-orchestrator` nests subagents two levels deep. OpenCode allows one level by default, so the installer sets `experimental.subagent_depth` in the project's `opencode.json` to the deepest delegation chain it installs (it never lowers an existing value).

`olko-review-orchestrator` is the entry point for code review. For
someone else's PR or a local diff it runs a read-only review: one
`olko-review-bugs-lens` plus one stack lens per changed stack in parallel,
every finding checked by `olko-review-verifier`, then a ranked list. None of
these agents can edit files; posting a PR comment requires approval of each
command. For the user's own PR it routes to `olko-review-feedback-handler`,
which agrees a plan per review comment before changing code and never resolves
threads.

`olko-plan-graph` is a lightweight, user-invocable visual presenter. It loads only `olko-plan-graphs`, accepts a plan/notes/files and generates self-contained interactive HTML diagrams plus optional Markdown with Mermaid under `docs/diagrams/` by default. It never runs Feature/Task planning, grilling, trackers, acceptance manifests, commit, push, PR or network commands; its shell permission is limited to the bundled diagram validator and an optional local `mmdc` render check.

The marketplace `registry.json` remains skill-only. Before adopting a newer
OpenCode major version, update the manifest format and agent permission syntax
as a compatibility change.
