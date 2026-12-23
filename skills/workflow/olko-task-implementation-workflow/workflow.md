# Task Implementation Workflow

## Hard rules

- No new shadow/A-B/dual mechanism or default-off production gate. Replace old path in the same change; rollback is revert.
- Never ask for or accept explanatory code comments, or AC/plan/PR references in code/tests.
- Never create/change CI workflows without explicit in-session approval naming the workflow.
- During worktree steps 1–10, never touch main Compose. Use isolated project/DB/identities; load `olko-worktree-compose-isolation`.
- Do not load `olko-implement-new`. Do not edit code/config or run shell directly; delegate to allowed stack agents. Only primary delegates.
- Do not create/change agent definitions, installed skills, or model config as part of a Task implementation. Update only approved Task code/config and its journal, except where the user explicitly authorizes those workflow changes.

## Entry and preparation

Start only from existing YouTrack Task with AC and approved Task plan. Read owning Feature plan and shared delivery tracker. Missing input → `olko-plan-documentation-orchestrator`. If changes already exist, follow the Adoption section below. Never overwrite adopted paths.

At start, dispatch `olko-marketplace-skill-bootstrapper` alongside independent discovery; wait before dispatching children needing newly installed skills. Create/resume shared Feature delivery tracker before first Task. Load/update Task `## Implementation` journal after every stage, failure, progress update, delegation, decision, delivery, or verification; resume from journal before other work.

Split work into exclusive, small chunks by mechanism/file and stack. Investigate/audit independent scopes in parallel; no overlapping file ownership. Never give a child the whole plan. Assign stack-specific implementers/test runners only from `permission.task`; child delegation is forbidden. Never assign two editing agents the same file, migration, test fixture, generated artifact, or shared configuration; overlapping scopes run in order and the first result passes to the next agent. Log each chunk before dispatching next.

## Adoption

If requested changes already exist, load `olko-implement-current-code` for intake, Task-scope checks, and safe transfer only. Require the approved Task plan for this Task, its owning Feature, and a counted code-path total of the EXISTING diff within the path budget (`olko-task-scope-gates`) — count it at adoption, before any handoff, never only at the pre-delivery gate. After handoff, reuse the diff; never assign an implementer to overwrite those paths. If intake blocks, return to `olko-plan-documentation-orchestrator` or Task-impact review.

## Blocked decisions and the decision store

A child that returns `Blocked:` never chooses a new dependency or a new project convention alone; it returns 2–3 options and finishes the unblocked part.

- Present the open question with the child's options and examples verbatim, one question at a time, recommendation first. Use the project's configured question channel: `grill-with-docs` when the orchestrator carries a USER QUESTION GATE, otherwise the `question` tool when available.
- Re-dispatch the blocked part with the user's decision.
- After the decision, PROPOSE where to persist it so the same stop does not repeat: a new ADR in `adrDirectory`, a new or updated rule file in `rulesDirectory` (with its row in `README.md`), or an `AGENTS.md` entry — or name the existing entry to refresh. Apply the ADR filter: only a decision that is hard to reverse, surprising without context, and the result of a real trade-off earns an ADR. Write only after the user approves the exact text. Use `<adrDirectory>/TEMPLATE.md` and `<adrDirectory>/README.md` when present; otherwise write a short ADR and suggest running `olko-init-project-docs`.
- A contradiction between `AGENTS.md` and a store entry is itself a `Blocked:` item: ask which one holds, then propose the fix to the other.

## Ordered gates

1. Delegate worktree creation/resume to `olko-worktree-lifecycle-manager`.
2. **Baseline E2E:** require approved Task matrix/manifest; if missing, stop and return to planning E2E MATRIX GATE. Never author/invent mappings here. Delegate `baseline` to `olko-e2e-acceptance-runner` in isolated environment; the runner reads current Task AC from YouTrack, passes every exact ID to the CLI, and blocks on missing/extra mappings. Save criterion-level report in plan. Missing mapping or unavailable environment blocks implementation.
3. **Compatibility preflight:** before any implementer, run flow/runtime/test/readiness workers in parallel at worktree base. Require four `PASS` results with `file:line` evidence; missing result, `PLAN_UPDATE_REQUIRED`, `BLOCKED`, or incompatibility blocks implementation and routes material plan edits through impact triage.
4. **Failing tests first:** when Task adds tests, `olko-test-first-author` writes one failing test per AC per relevant stack. Resolve disputes with author; if disagreement persists after author justifies test, ask user. Edge-case loop runs once. Never let children alter these tests.
5. Delegate exclusive implementation chunks. Preserve current behavior outside scope and production validity. Resolve child blockers by presenting options/recommendation; no child may choose new dependencies/conventions.
6. Delegate style and affected tests. Run E2E `implementation` recheck from same manifest against the current Task AC IDs; every criterion must pass against baseline. Missing tools/credentials/screenshots/cleanup never justify skipping.
7. Rebuild only isolated worktree services. Record isolation proof. Collect positive runtime/log/trace/DB evidence in isolated project, including environment/time, signature, scan window, and warnings/errors. No positive execution evidence = NOT VERIFIED. On the first `NOT VERIFIED`, retry the runtime check exactly once; on the second, stop the run and raise an alarm to the owner naming the failures. Never continue and never re-label `NOT VERIFIED` as verified.
8. For changed agent-context files, load configured `agentsOptimizerSkill` (default `olko-agents-optimizer`) and follow its complete phases. If unavailable/not allowed, stop and report. Record before/after counts in journal.
9. Load `olko-task-scope-gates`; enforce Task-to-PR scope and path budget before delivery. More than 15 counted paths blocks unless explicit developer extension applies, or the scope gate's derived tolerance (up to 10% of the approved count, minimum one path) extends the approved budget — apply and record it in the journal and PR body without asking the owner.
10. Delegate `olko-review-orchestrator` REVIEW ROUTE before PR delivery. Block on bug/security/requirements/merge-safety findings; fix, rerun affected checks, and re-review. Project-rule violations/`ask` verdict require user decision. Never run Feature-wide audit here. A gap the review exposes OUTSIDE this Task's scope is never a new Task you create: load `olko-task-scope-gates` and follow its GAP OUTSIDE THE TASK SCOPE procedure.
11. Commit/PR delivery only after explicit user confirmation via `olko-git-delivery-manager`. After PR opens, load `olko-pr-check`; report current CI/review findings and ask “Fix which findings?” before changes. No automatic fixes, merge, or resolution.
12. MERGE FORBIDDEN until every required gate is recorded: 8b (Obsidian, owner-approved text applied), 8c (owner-confirmed `code --new-window --disable-workspace-trust` inspection of the worktree), 8D (memory merge gate: `olko-memory-layer` AUDIT MODE applied to every block the Task changed, with every changed `.opencode/memory` block audited and recorded — pinned by `the project's eval suite` — MERGE/ADD/REMOVE applied autonomously and a PROMOTE proposed only with the owner's explicit approval, then the applied rows committed in the same PR) and, only when 8D approved a promotion, 8E (marketplace promotion publication: `olko-marketplace-skill-sync-manager` bumps the SemVer in its own marketplace PR and OPENS it; 8E never merges that PR). Load `olko-implementation-pr-gates` and run the project adapter's merge-gate command; it must exit 0 before any merge call. When the adapter names no command, the owner's verbatim confirmation of 8b and 8c plus the recorded 8D, 8E and 9.1 results is required instead. A non-zero exit, a missing record, a substitute editor, an open man-in-the-middle question or a substituted check keeps the Task blocked. Never record an unchecked gate as PASS.
13. **Step 9.1 — marketplace change merge (OPTIONAL, MAN IN THE MIDDLE):** merge the marketplace PR that 8E opened through `olko-marketplace-skill-sync-manager`, reinstall the merged artifact, and prove the installed version equals the merged marketplace version. When 8E opened no PR, record `9.1: notApplicable` with the reason and continue. If the marketplace already carries a newer or diverged version, the local copy conflicts with the published base, or anything else needs the owner's explicit declaration, stop BEFORE any merge, keep 9.2 blocked, and ask exactly ONE `kind: confirmation` through the USER QUESTION GATE naming the drift, both versions, and the options; never force-push, overwrite the marketplace version, or merge past an unresolved conflict.
14. **Step 9.2 — merge worktree (MANDATORY):** merge only after step 12's merge-gate command exits 0 (or its recorded owner confirmation stands) and 9.1 is closed (merged, `notApplicable`, or an owner decision recorded), and only through `olko-worktree-lifecycle-manager` (`merge-retain`). Keep Task worktree/plan. Run mandatory post-merge E2E and upload evidence before cleanup; failure retains worktree. Then post-merge runtime, then the final Feature audit and Feature plan-file question when this is the last Task, and only then cleanup — with the session relocated out of the worktree before the worktree is removed. All post-merge stages run through `olko-implementation-closure`.

## Agent and verification constraints

- Use `olko-dotnet-*`, `olko-army-python-*`, `olko-mobile-*`, `olko-react-*`, or `olko-react-native-*` agents matching stack. `olko-test` is a skill, not a task agent. Never invent agent names.
- If any Kotlin mobile file changes, full `:app:connectedDebugAndroidTest` suite on the project's compose-defined Android emulator is mandatory; no class filters. Missing emulator is a blocker unless user explicitly waives.
- Maintain one shared Feature tracker through the final Feature audit; its path comes from the project adapter (default `plans/features/<feature-id>/feature-tracker.md`). Task plan stays under `tasks/`; do not create per-Task business/stack/tracker sets or `implement-new` files.
- After merge E2E and runtime pass, clean disposable worktree. Never delete plan/Feature tracker without the closure gate and required user approval.
