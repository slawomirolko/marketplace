# Examples

## Plan path
```text
plans/features/viewer-run-filter/plan.md
```
The directory `plans/features/` is listed in `.gitignore`; the plan is local working material and is never committed.

## Plan excerpt
```markdown
## Acceptance criteria
- AC1: The viewer lists runs where the status filter matches the selected value.
- AC2: An empty filter shows all runs.

## Affected paths
- factory/src/viewer/routes/runs.ts
- factory/app/src/components/RunList.tsx
- factory/app/tests/RunList.test.tsx

## Tests first
- AC1 → factory/app/tests/RunList.test.tsx → filters runs by status
- AC2 → factory/app/tests/RunList.test.tsx → shows all runs without a filter
```

## Final report shape
```markdown
## Wynik
- Plan: `plans/features/viewer-run-filter/plan.md` (lokalny, niecommitowany)
- Worktree: `../marketplace-viewer-run-filter`, branch `feature/viewer-run-filter`
- Commit: `abc1234 feat(viewer): filter runs by status`
- PR: https://github.com/owner/repo/pull/123
- Merge: PR otwarty / scalony / zatrzymany

## Weryfikacja
- `cd factory && pnpm typecheck` — PASS
- `cd factory && pnpm test` — PASS
- `cd factory && pnpm test:viewer` — PASS
- `cd factory && pnpm build` — PASS
- `cd factory && pnpm --dir app test:e2e` — PASS (real viewer process on 127.0.0.1:7340, real data dir and projects)
- `node --test scripts/*.test.mjs` — nie dotyczy (brak zmian w scripts)

## Review
- `olko-review-orchestrator` REVIEW ROUTE — brak blocking findings
- Otwarte braki: brak
```

## One-question merge gate
After opening VS Code on the worktree, the question mediator composes the question and the workflow asks only:

```text
Otworzyłem worktree w VS Code. Co zrobić z PR #123?
Opcje: merge / zostaw otwarty / stop
```
