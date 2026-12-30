# Feature plan template

````markdown
# <Feature title>

- Slug: `<slug>`
- Branch: `feature/<slug>`
- Status: draft | approved

## Goal
- Preview of the UI change: [the preview](ui/preview.html) — the click path of the new view; this preview link is the first list item whenever the `## UI` section declares a change, and a plan whose UI section says exactly `No UI change` carries no preview link.
- <user-visible outcome and why it matters>

## Acceptance criteria
- AC1: <observable, testable behavior>
- AC2: <observable, testable behavior>

## Out of scope
- <explicit exclusion>

## Evidence
- `<path:line>` — <fact the plan relies on>
- Existing tests: <path:line> — <what is reused or extended>

## Approach
- Modules/types/contracts: <named modules, types, functions, schemas>
- Data flow and error handling: <validation boundary, failure behavior>
- Replaced behavior: <what old path is removed; no shadow mode>
- Dependencies: <none or explicit approved dependency, exact version>
- Build artifacts: <whether factory/dist or factory/app/dist must be rebuilt>

## UI
View: **<exact viewer view>** — component `<Component>` in `<path>`; not <the view it is not>.
Wireframe:

```text
+---------------------------------------------------------------+
| <the new control in its real toolbar or panel position>       |
+---------------------------------------------------------------+
```

Screenshots to capture after implementation: <the states, stored under the git-ignored screenshot folder and never committed>.
A feature with no interface change says exactly `No UI change` here instead, and then it needs no preview file.

Click-path mockup: whenever this section declares a change, create `plans/features/<slug>/ui/preview.html` beside this plan. It is a click path with at least three screens whose `data-step` values are `1..n` in document order, exactly one `data-arrow="next"` between each consecutive pair, a `data-zoom="last"` on the last screen as a zoom on the new control, and the `data-filter="step"` switch the renderer uses.

## Dependencies
```mermaid
flowchart LR
  A[<module>] --> B[<module this feature adds>]
```

## Architecture
<how the change works in two diagrams: the data flow through the new mechanism, and the module and route dependencies it touches; keep them plain `flowchart` or `stateDiagram-v2`>

```mermaid
flowchart LR
  I[<input the mechanism reads>] --> M[<the module this feature adds>]
  M --> O[<output or store it writes>]
```

```mermaid
flowchart TB
  R[<route, CLI or workflow step>] --> M[<the module this feature adds>]
  M --> D[<dependency it reuses>]
```

## Affected paths
- `<path>` — <change>

## Tests first
- AC1 → `<test path>` → <test name> (Node `node:test` or Vitest)
- AC2 → `<test path>` → <test name>

## Verification
- [ ] `cd factory && pnpm typecheck`
- [ ] `cd factory && pnpm test`
- [ ] `cd factory && pnpm test:viewer` (when viewer changed)
- [ ] `cd factory && pnpm workflows:validate` (when workflow YAML or schema changed)
- [ ] `node --test scripts/*.test.mjs` (when root scripts or marketplace files changed)
- [ ] `cd factory && pnpm build` (when src or app changed)
- [ ] `cd factory && pnpm --dir app test:e2e` (real viewer on `127.0.0.1:7340` with real data, when `factory/app/src/**`, `factory/app/dist/**`, `factory/app/e2e/**` or `factory/app/cypress/**` changed)

## Risks and open decisions
- <risk or question; answered decisions are recorded with their answer>

## Plan review
- `olko-review-orchestrator` PLAN ROUTE: <pending | findings folded>

## Ready for implementation
- <yes | no — missing value>
````
