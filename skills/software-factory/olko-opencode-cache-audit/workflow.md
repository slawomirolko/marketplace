# Workflow

Follow these steps in order. The only folder you may read or edit is the project the caller names; the selected workflow names what to measure.

## Step 1 — Measure before
- Run `node factory/src/opencode-audit.ts --project <project> --workflow <workflow>`, adding `--workflows-dir <dir>` only when the caller passes one.
- Keep the JSON: it is the baseline of the report. Never rewrite the numbers by hand.
- Read every finding with `references/cache-rules.md` before proposing an edit.

## Step 2 — Optimize the prefix
- Apply the smallest edit set that removes a measured cost and nothing else.
- Keep the memory block last and keep the early prefix free of values that change between runs.
- Give every agent a `permission.skill` `"*": deny` entry followed by the skills it really loads.
- Freeze the declared MCP servers, keep the root `AGENTS.md` stable, keep a fixed block order and cluster the steps of one agent.
- Do not rewrite a file that already follows a rule and never trade behavior for tokens.

## Step 3 — Measure after
- Run the same audit command again over the same project and workflow.
- A finding that the edit did not remove stays in the report; never hide it.

## Step 4 — Compare
- The comparison is `{ beforeTokens, afterTokens, savedTokens, savedPercent, improved }`; `savedPercent` is rounded and `improved` is `savedTokens > 0`.
- Run `node factory/src/opencode-audit.ts --compare <before.json> <after.json>` when you have the two audit files on disk. The CLI prints the same JSON the comparison step stores.

## Step 5 — Report
- State the before and after totals, the saved tokens and percent, all labelled `estimated`.
- Name the base system prompt and the tool schemas as unmeasured, so the total is a lower bound.
- List the applied files, give a `git -C <project> checkout -- <paths>` revert line and the upstream suggestion.
- Map each changed path to its owner: only a `marketplace` path produces a suggestion naming `olko-marketplace-upstream` with both paths.
- Never commit, push or open a pull request.
