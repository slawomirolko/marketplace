# Overview

## Purpose
Plan and implement one new feature in the Software Factory repository through OpenCode. The workflow keeps the quality gates that matter for Software Factory and leaves out the multi-project machinery that does not apply: no YouTrack, backlog publishing, Obsidian, E2E matrix, memory merge gates, Docker Compose isolation, marketplace promotion, or factory YAML workflow authoring.

## Scope
- In scope: new functionality in the Software Factory repository, the repository that contains `factory/` — the Marketplace repository in this project (`factory/src`, `factory/app`, `factory/spec`, `factory/workflows`, `factory/test`, `factory/app/tests`, `factory/py` only when required, and root `scripts` only when the marketplace registry requires it). A checkout or worktree path containing `marketplace` is that repository, not another project.
- Out of scope: bug fixes, refactors, documentation-only changes, marketplace skill sync, and other projects. Stop and report when the request is not a new feature.

## Artifacts
- Worktree on branch `feature/<slug>`, created through `olko-worktree-lifecycle-manager` (`olko-worktree-create`).
- Gitignored plan at `<planDirectory>/<slug>/plan.md`, written from `plan-template.md`.
- Failing tests written before production code, then passing implementation.
- Verification report with exact commands and outcomes.
- Automatic commit, pushed branch, and open pull request.
- VS Code opened on the worktree and one merge decision from the user.

## Gates
1. Plan approved by the user after `olko-review-orchestrator` PLAN ROUTE, asked through the question mediator (`grill-with-docs`, checked by `olko-question-reviewer` through the project question gate when configured).
2. Tests fail for the right reason before implementation starts.
3. Deterministic verification passes with no skipped or substituted command; paid tests run only after explicit consent through the mediator.
4. Review has no blocking findings; any scope-change question goes through the mediator before a code change.
5. Commit and pull request run without asking; merge runs only after the explicit merge answer through the mediator following VS Code inspection.

## Default verification commands
Run from the worktree. Resolve overrides from the project adapter first; use repository-documented commands from `factory/package.json` and `AGENTS.md` when they differ.

| Changed paths | Command |
|---|---|
| always | `cd factory && pnpm typecheck` |
| always | `cd factory && pnpm test` |
| `factory/app/**` | `cd factory && pnpm test:viewer` |
| `factory/workflows/**` or workflow schema | `cd factory && pnpm workflows:validate` |
| `factory/src/**` or `factory/app/**` | `cd factory && pnpm build` (rebuilds committed `factory/dist` and `factory/app/dist`) |
| `factory/app/src/**`, `factory/app/dist/**`, `factory/app/e2e/**` or `factory/app/cypress/**` | `cd factory && pnpm --dir app test:e2e` against the real running viewer-server on `127.0.0.1:7340` (FACTORY_VIEWER_PORT) with the real data dir (`FACTORY_DATA_DIR` or `~/.skill-factory`) and real registered projects; never a temporary viewer, a seeded `e2e-project` or a skipped spec |
| `scripts/**`, registry, marketplace skills or agents | `node --test scripts/*.test.mjs` from repository root |
| integration boundary | `cd factory && pnpm test:integration` |
| real-model contract or smoke | only with explicit user consent: `cd factory && pnpm test:contract` or `pnpm test:smoke` |

Never report a command as passed unless it ran in the worktree against the final diff. Never edit `factory/dist` or `factory/app/dist` by hand; rebuild them.

## Non-goals
- No YouTrack issues, IDs, tracker context, or backlog writer.
- No Obsidian note, editor 8c record, memory 8D/8E gate, or marketplace promotion 9.1.
- No Docker Compose stack or worktree merge skill.
- No factory YAML workflow; this workflow is OpenCode-native.
