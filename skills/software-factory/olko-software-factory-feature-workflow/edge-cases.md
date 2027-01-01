# Edge cases

## Worktree already exists or session is in one
Reuse an attached worktree or let `olko-worktree-lifecycle-manager` resolve a valid existing branch/worktree. Never create a second worktree for the same branch and never edit in the main checkout while a worktree exists.

## Session relocation unavailable
When the runtime cannot move the session to the worktree, do not delete the worktree at the end and do not assume child agents inherit that directory. Report the exact worktree path and branch, and run worktree-scoped commands with explicit paths. For cleanup, require the worktree lifecycle manager's relocation attestation first.

## Dirty main checkout
Unrelated modified or untracked files in the main checkout are not part of the feature. Never copy them into the worktree, stage them, or discard them. Stage only explicit feature paths.

## Blocked child
A child returns `Blocked:` for a new dependency, a new convention, or a decision not settled by docs or code. Present the child's options with a recommendation through the question mediator, then re-dispatch only the blocked chunk. Never let a child choose alone or ask directly with the `question` tool.

## Test disputes and unclear criteria
- `Test dispute:`: resolve between the failing-test author and implementer using the acceptance criterion. Never weaken a correct test to make code pass; escalate to the user only when the ambiguity changes the approved scope.
- `Unclear criteria`: stop and return to the plan approval gate; do not guess an acceptance criterion.

## Verification failure
Loop the exact failure to the owning implementer, rerun the affected commands, and stop after three rounds. A missing tool, unavailable dependency, or skipped check is a reported blocker, not a pass. Paid real-model tests (`test:contract`, `test:smoke`, `test:full`) run only with explicit user consent.

## Review findings outside scope
Report them as gaps in the final report. Expand scope only after the user approves the scope change through the question mediator; never silently widen the diff.

## `gh` or `code` unavailable
- `gh` missing or unauthenticated: stop before PR creation, report the exact error, branch, and commit state.
- `code` missing or launch fails: record the error, still ask the merge question, and never claim the worktree was inspected.
- Merge failure or failed required checks: keep the pull request open, report the failure, and do not retry with force or admin overrides.

## Generated build artifacts
`factory/dist` and `factory/app/dist` are committed. Rebuild with `pnpm build` when their sources changed, inspect the generated diff, and commit the rebuilt files with the feature. Never edit generated files by hand and never commit stale output.

## Cleanup after merge
Do not remove the worktree unless the user asks. If asked, move every live session out of the worktree first and let the worktree lifecycle manager verify the relocation attestation before removal.
