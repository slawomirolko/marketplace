# Workflow

Follow these steps in order. All file reads, edits, test runs, and Git operations after step 1 use the worktree path returned by the worktree manager. When the runtime has a session-move capability, move the orchestrator session to the worktree and verify the resolved project directory before dispatching children.

Question mediator: `grill-with-docs` composes every user question in the user's response language; when `.agents/skill-config.md` sets `questionReviewerAgent` and `questionGateCommand`, `olko-question-reviewer` checks it against the decision registry before the user sees it. Never call the `question` tool directly.

## Step 0 — Intake and scope gate
- Confirm the request is a new feature in Software Factory: the repository that contains `factory/`, which is this Marketplace repository, so a path containing `marketplace` is in scope when the feature targets `factory/**` or the root scripts the factory uses. If it is a bug fix, refactor, documentation change, marketplace catalog sync, or another project, stop and report the mismatch without creating a worktree.
- Choose a short kebab-case slug and list the affected Software Factory areas.
- Read `AGENTS.md`, the nearest scoped agent instructions, and `factory/package.json` plus `factory/tsconfig.json` when TypeScript is in scope.
- Check `git status --short` in the main checkout and preserve existing unrelated changes.

## Step 1 — Worktree and branch
- Delegate `olko-worktree-lifecycle-manager` phase `create` with the main repository path, branch `feature/<slug>`, and worktree base from the manager's skill. If the session already runs in an attached worktree, reuse it instead of creating another.
- Use the returned `worktreePath` and `branchName`; never edit or commit in the main checkout.
- Ensure `plans/features/` is ignored by Git in the worktree; if it is not yet listed in `.gitignore`, add the entry as part of the feature changes and keep the plan itself untracked.
- The plan file is `<worktreePath>/plans/features/<slug>/plan.md`; never stage or commit it.

## Step 2 — Parallel investigation
- Dispatch the four read-only investigation workers in parallel through the feature agent: `olko-investigation-flow-worker`, `olko-investigation-test-worker`, `olko-investigation-runtime-worker`, and `olko-investigation-readiness-worker`.
- Give each worker only the feature goal, slug, scope boundaries, and target areas. Require real `file:line` evidence and a candidate file/test list. Workers never edit files or ask plan questions.
- Fold their evidence into the plan; resolve contradictions by reading the code, not by guessing.

## Step 3 — Write the plan
- Load `olko-software-factory-typescript` before planning TypeScript or Node scope and `olko-design-rules` for DRY, YAGNI, and KISS checks.
- Write a short plan from `plan-template.md` to `plans/features/<slug>/plan.md`; the feature agent is the only writer of that file.
- Include: goal, testable acceptance criteria, out of scope, evidence, approach, affected paths, tests-first plan, verification commands, dependencies and build artifacts, risks, and open decisions. No shadow modes or default-off replacement paths; the new behavior replaces the old path in the same change and rollback is `git revert`.
- Do not include code yet.

## Step 4 — Plan review and approval
- Delegate `olko-review-orchestrator` PLAN ROUTE with the plan text, acceptance criteria, and target paths. Fix confirmed findings in the plan and rerun the review when findings required a plan change.
- Require the plan's shape: `## Dependencies` with a Mermaid diagram; `## Architecture` with at least two fenced `mermaid` diagrams that show how the change works, the data flow and the module and route dependencies; `## Goal` as a list whose first item is a Markdown link to `ui/preview.html`; `## UI` naming the exact viewer view and component with an ASCII wireframe and the screenshots to capture, or exactly `No UI change`. Whenever the UI section declares a change, the plan agent creates `ui/preview.html` beside the plan as a click path with at least three `data-step` screens `1..n` in document order, exactly one `data-arrow="next"` between each consecutive pair, a `data-zoom="last"` on the last screen as a zoom on the new control and the `data-filter="step"` switch the renderer uses. The agent edits only `plans/**`.
- Before the approval question, open the plan in Visual Studio Code with a direct `code --new-window --disable-workspace-trust <absolute plan path>`; never use `--wait` and never target the main checkout. A missing or failing `code` is recorded as the exact error, and the question still runs.
- The plan gate `builtin.planFiles` reads the plan, its `## Architecture` diagrams and its preview before you are asked: a missing architecture section, fewer than two `mermaid` diagrams, or a missing preview path, link, step, zoom or filter stops the run with that exact gap, while a plan whose UI section says `No UI change` needs no preview file.
- Ask through the question mediator: approve, revise, or stop, presenting the plan path and a concise summary of scope and verification.
- On `revise`, the same mediator asks one free-text question for the requested plan change, then update the plan and repeat review and the gate. On `stop`, report the plan path and stop. On `approve`, continue to step 5.

## Step 5 — Tests first
- Split tests by area and dispatch only disjoint paths:
  - `factory/app/**` viewer tests → `olko-test-first-author` with stack `react`, the acceptance criteria, target test paths, and the approved plan excerpt.
  - Node/TypeScript backend, workflow, schema, or root script tests → `olko-software-factory-typescript-implementer` in `tests-first` mode.
- Each writer creates one test per acceptance criterion where practical, runs it, and reports `criterion -> test name -> failing reason`. A test for new or changed behavior that fails for a compile error, bad import or broken fixture is fixed until it fails for the missing behavior. A preservation criterion, one that only requires existing behavior to remain unchanged, is a regression guard whose test passes on the baseline.
- If a criterion cannot be tested without guessing, stop and return it to the plan gate as an open decision; never invent behavior.

## Step 6 — Implementation
- Dispatch exclusive implementation chunks, one writer per path. Parallel execution is allowed only when file, fixture, and generated-artifact ownership are disjoint.
  - `factory/app/**` → `olko-react-implementer`.
  - `factory/src/**`, `factory/spec/**`, `factory/workflows/**`, Node tests, and root script changes required by the feature → `olko-software-factory-typescript-implementer` in `implement` mode.
- Pass each implementer only its chunk, relevant plan excerpt, acceptance criteria, tests from step 5, and verification commands. Implementers must not edit the tests from step 5, commit, push, or change agent/skill files.
- If a child returns `Blocked:` for a new dependency, convention, or unresolved behavior, stop that chunk and put the question through the mediator with the child's options and a recommendation. Re-dispatch with the answer.
- If a child returns `Test dispute:`, resolve it with the test author using the acceptance criterion; never weaken a correct test to make implementation pass.

## Step 7 — Deterministic verification
- Before the matrix runs, the question mediator asks whether to run the paid real-model tests; skipping them is recorded as skipped by the user's choice and never as PASS. Paid tests run only on explicit consent.
- Run the commands selected from the verification matrix against the final diff in the worktree, including the build when `factory/src` or `factory/app` changed and the marketplace script tests when root scripts, registry, skills, or agents changed.
- When the diff touches `factory/app/src/**`, `factory/app/dist/**`, `factory/app/e2e/**` or `factory/app/cypress/**`, run the Cypress browser E2E `cd factory && pnpm --dir app test:e2e` against the real running viewer-server on `127.0.0.1:7340` (FACTORY_VIEWER_PORT) with the real data dir (`FACTORY_DATA_DIR` or `~/.skill-factory`) and real registered projects; never a temporary viewer, a seeded `e2e-project` or a skipped spec.
- Do not skip a failed or unavailable command. Record the exact command, exit code, and first actionable failure.
- On failure, return the failing output to the owning implementer and repeat from step 6. Stop after three failed repair rounds and report the blocker; never label a failed round as `PASS`.

## Step 8 — Code review
- Delegate `olko-review-orchestrator` REVIEW ROUTE with the local diff range, changed paths, acceptance criteria, and verification results. It runs the read-only lenses and verifier.
- Block delivery on confirmed bug, security, requirements, or repo-rule findings. Send each blocking finding to the owning implementer, then rerun affected verification and review. Stop after three repair rounds and report the remaining blocker.
- Treat findings outside the feature scope as a report gap, not as silent scope expansion; when a fix would change the approved scope, put the allow/keep question through the mediator before changing any code.

## Step 9 — Automatic commit and pull request
- Without asking the user, ensure generated artifacts are current: run `cd factory && pnpm build` when `factory/src/**` or `factory/app/**` changed, and include the rebuilt committed `factory/dist` or `factory/app/dist` files.
- Stage only feature files and required generated artifacts. Never stage `plans/features/**`, unrelated dirty changes, or ignored files.
- Create one conventional commit (`feat(<scope>): <imperative summary>`) with a short body only when the reason is non-obvious.
- Push the branch. When the plan `## UI` section says exactly `No UI change` there is no `ui/preview.html`: skip the walkthrough render and push, and open the pull request body with a `Plan walkthrough` section saying `No UI change`.
- When the plan declares a UI change, render the plan walkthrough with `node scripts/plan-shots.mjs --preview <plan folder>/ui/preview.html --out <shots folder>`: one PNG per `data-step` screen, and a missing browser is the exact `no browser` error instead of a skip.
- Push the walkthrough to the `e2e-screenshots` branch under `plan/<slug>/` with `node factory/app/e2e/publish-shots.mjs --dir <shots folder> --prefix plan/<slug>/ --comment none`. `--comment none` keeps the Cypress proof comment the only comment, and the publish composes its tree from the fetched head, so neither publish drops the other.
- Create the pull request against the default branch with `gh pr create` (or update/report the existing PR for this branch). The body starts with a `Plan walkthrough` section holding one `https://raw.githubusercontent.com/<owner>/<repo>/e2e-screenshots/plan/<slug>/step-<n>.png` per step when the UI changed, or `No UI change` when it did not, before every other section; then the goal, acceptance summary, verification commands and outcomes, and review result. Never add or modify CI/CD workflow files without explicit user permission.
- The pull request body carries two separate visual sections when the feature changed the interface: the `Plan walkthrough` mockup and a `Proof` section. The `Proof` section holds the real Cypress screenshot of the changed screen, published with `cd factory && pnpm --dir app e2e:publish --pr <number>`, and the `Plan walkthrough` mockup never replaces that real Cypress screenshot. The proof is a screenshot of the working screen with its data loaded; a screenshot of an error, a 400 or an empty state is not proof, and it is a gap to fix before the pull request is opened. A missing proof screenshot is a reported gap, not a silent omission. The browser E2E proof keeps its existing screenshot comment. Produce that proof from a fresh browser E2E run made now with `cd factory && pnpm --dir app test:e2e` against the real running viewer-server on `127.0.0.1:7340` (FACTORY_VIEWER_PORT) with the real data dir (`FACTORY_DATA_DIR` or `~/.skill-factory`) and real registered projects, never from a temporary viewer, a seeded `e2e-project` or an earlier `factory/app/e2e/out`; a failing spec stops the proof section and the delivery is reported incomplete. A missing or unauthenticated `gh` stops delivery with the exact error and branch/commit state, and no PR is faked.

## Step 10 — VS Code inspection and merge decision
- Open the worktree in Visual Studio Code with `code --new-window --disable-workspace-trust <absolute worktree path>` by direct shell invocation. Never use `--wait`, never target the main checkout, and never substitute another editor.
- If the `code` command is absent or fails, record the exact error and continue to ask the merge question without claiming inspection succeeded.
- Put exactly one question through the mediator, never directly with the `question` tool: `merge` (merge the PR), `leave` (keep the PR open), or `stop` (stop reporting). This is the only delivery question.
- On `merge`, run `gh pr merge` for the PR only after the answer; never force-push or use admin overrides. If required checks fail or the merge command fails, keep the PR open and report the failure. On `leave` or `stop`, do not merge.
- Leave the worktree in place unless the user explicitly asks for cleanup. If cleanup is requested, relocate all live sessions out of the worktree before removal and follow the worktree lifecycle safety rules.

## Step 11 — Final report
- Report in Polish, keeping IDs, paths, commands, and hashes verbatim: plan path, branch and worktree path, changed files, verification commands with outcomes, review result, pull request URL, merge status, and any open gap or blocked item.
- Never report a feature as complete when any required gate or verification is missing; name what is missing and where it stopped.
