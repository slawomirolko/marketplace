---
name: olko-plan-graphs
version: 1.0.0
description: "Present plans and architecture as visual graphs: self-contained interactive HTML (inline SVG) and optional Markdown Mermaid. Lightweight; no planning, grilling, tracker or acceptance. Triggers: 'plan graph', 'visualize plan', 'architecture diagram', 'rysuj plan', 'graf planu', 'olko-plan-graphs'."
user_invocable: true
---

# olko-plan-graphs

## Routing Summary
Turn a plan, architecture description, notes or files into readable graphs: a self-contained interactive HTML file (inline SVG, offline, exportable) and optional Markdown with Mermaid for GitHub/Obsidian. Lightweight presenter only: never runs Feature/Task planning, grilling, tracker updates, acceptance manifests or PR workflows.

## Progressive Loading
- Load `overview.md` first after registry/category routing.
- Load `workflow.md` only after this skill is selected.
- Load `references/diagram-patterns.md` when choosing which graphs fit the input.
- Load `references/html-contract.md` before writing any HTML output.
- Load `references/mermaid-contract.md` before writing any Mermaid output.
- Load `references/security-and-validation.md` before validating or handling sensitive input.
- Load `examples.md` only when output shape or diagram selection is unclear.
- Load `edge-cases.md` only for oversized input, failures, ambiguity or strict rules.

## Files
- `overview.md`, `workflow.md`, `examples.md`, `edge-cases.md` - main progressive docs.
- `references/` - diagram patterns, HTML contract, Mermaid contract, security and validation.
- `scripts/validate-diagrams.mjs` - bundled offline validator for HTML and Mermaid output.
- `examples/sample-plan.html`, `examples/sample-plan.md` - shipped reference outputs.
