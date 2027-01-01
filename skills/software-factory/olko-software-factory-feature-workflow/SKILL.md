---
name: olko-software-factory-feature-workflow
version: 0.1.0
description: "End-to-end OpenCode workflow for one new Software Factory feature: worktree and branch, investigation, approved plan in plans/features, tests-first backend and viewer work, verification, review, automatic commit/PR, VS Code inspection and merge decision. Triggers: 'software factory feature'."
---

# olko-software-factory-feature-workflow

## Routing Summary
Guide one new Software Factory feature through planning and implementation in OpenCode. The workflow starts in a fresh worktree and branch, investigates the repository, writes and reviews a short plan in `plans/features/<slug>/plan.md`, implements tests-first, verifies with the repository commands, reviews the diff, commits and opens a pull request automatically, then opens VS Code and asks only whether to merge. Every user question goes through the question mediator (`grill-with-docs`, checked by `olko-question-reviewer` through the project question gate when configured) before it is put to the user; the workflow never asks directly.

## Project adaptation
Read `.agents/skill-config.md` and, when present, `.agents/skills/olko-software-factory-feature-workflow/project.md` before applying defaults. Precedence is configuration, project adapter, `AGENTS.md`, then this skill. This skill never loads another skill automatically; the calling agent loads only the skills it needs.

| Key | Default | Meaning |
|---|---|---|
| `softwareFactoryRoot` | `factory` | Software Factory application root in the repository. |
| `planDirectory` | `plans/features` | Gitignored directory for feature plans. |
| `packageManager` | `pnpm` | Package manager used in `factory`. |
| `typecheckCommand` | `pnpm typecheck` | TypeScript check command in `factory`. |
| `testCommand` | `pnpm test` | Offline Node test command in `factory`. |
| `viewerTestCommand` | `pnpm test:viewer` | Viewer coverage test command in `factory`. |
| `workflowValidateCommand` | `pnpm workflows:validate` | Workflow YAML validation command in `factory`. |
| `buildCommand` | `pnpm build` | Viewer and bundle build in `factory`. |
| `e2eCommand` | `pnpm --dir app test:e2e` | Browser E2E against the real running viewer-server on `127.0.0.1:7340` with the real data dir and projects; fails instead of spawning a temporary viewer, seeding `e2e-project` or skipping. |
| `scriptsTestCommand` | `node --test scripts/*.test.mjs` | Marketplace script tests from repository root. |
| `integrationTestCommand` | `pnpm test:integration` | Offline Node integration tests in `factory`. |
| `paidTestCommand` | `pnpm test:contract`, `pnpm test:smoke` | Real-model tests, only with explicit user consent. |

## Progressive Loading
- Load `overview.md` first after registry/category routing.
- Load `workflow.md` only after this skill is selected.
- Load `examples.md` only when output shape or report examples are needed.
- Load `edge-cases.md` only for uncommon branches, failure handling, and strict rules.
- Load `plan-template.md` when writing the feature plan.

## Files
- `overview.md` - scope, prerequisites, artifacts, and gates.
- `workflow.md` - ordered planning and implementation path.
- `examples.md` - plan and report output shapes.
- `edge-cases.md` - failure handling and safety rules.
- `plan-template.md` - short feature plan template.
