# Olko Plan Graphs Examples

Load this file only when the output shape or diagram selection is unclear.

## Example prompt

"Show this order-platform plan as a visual: existing store is PostgreSQL, new pricing and inventory services over gRPC, event bus for OrderPlaced, rollout over 8 weeks, need to decide whether to reuse the existing order store. Give me HTML and Markdown for GitHub."

Expected selection (`standard + both`):

1. Architecture/components — clients, gateway, order/pricing/inventory/notification services, database, event bus.
2. Request flow — POST /orders happy path plus out-of-stock branch.
3. Roadmap — 4 phases across 8 weeks with milestones.
4. Decision tree — storage choice and single-writer ownership.
5. Order state lifecycle — draft through fulfilled, cancelled, refunded.

Outputs:

- `docs/diagrams/atlas-orders-plan.html` — one self-contained interactive HTML with 5 inline SVG views and text alternatives.
- `docs/diagrams/atlas-orders-plan.md` — one Markdown file with 5 Mermaid blocks (`accTitle`/`accDescr` in each).

## Shipped reference outputs

- `examples/sample-plan.html` — full self-contained HTML: tabs, theme toggle, node/neighbor highlight, SVG/PNG export, print/PDF layout, 5 diagrams.
- `examples/sample-plan.md` — Markdown with 5 accessible Mermaid diagrams matching the same fictional plan.
- Fictional plan used: "Atlas Orders Platform" modernizes order capture with a gateway, orders dry-run service, pricing, inventory, notification, PostgreSQL and an event bus. All names are invented; no real project data.

## Quick-mode example

Input: "Draw the dependencies of our monorepo: apps/web depends on packages/ui and packages/api-client; apps/api depends on packages/db; both depend on packages/shared."

Output (`quick + html`): one architecture/dependency view with 6 nodes and labeled edges, zones "Apps", "Packages", "Shared"; title, legend and text alternative. No roadmap or state diagrams because the input carries no time or lifecycle facts.

## Markdown-only example

Input: "Add a sequence diagram of login to the README, we use GitHub." Output (`quick + md`): one `sequenceDiagram` block with `accTitle` and `accDescr`, actors Browser, Web App, Auth Service, Identity Provider, messages ordered top-to-bottom, literal labels, validated structurally.

## Validation and report shape

```text
Generated:
- docs/diagrams/atlas-orders-plan.html (5 views: architecture, request flow, roadmap, decision tree, order state)
- docs/diagrams/atlas-orders-plan.md (5 Mermaid blocks)

Validation: PASS (structural; mmdc unavailable, render check not run)
Assumptions: notification channel left generic (input named no provider); operator credentials redacted 0
```

## What not to do

- Do not restate the plan in long paragraphs above the diagrams.
- Do not pack 30 nodes into one view; split into overview + detail.
- Do not use unlabeled arrows or color alone to encode meaning.
- Do not include CDN scripts/styles in HTML or `click` links in Mermaid.
- Do not ask grilling questions or create Feature/Task plans/acceptance files.
