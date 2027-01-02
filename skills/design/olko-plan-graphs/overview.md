# Olko Plan Graphs Overview

A lightweight, graphic-first presenter for plans, architecture and approaches. It accepts a plan, notes, a description or file paths and turns them into readable graphs. The goal is to move as much information as possible from prose into visuals: component and dependency graphs, request/business flows, sequences, state machines, roadmaps, decision trees, comparison quadrants and domain models.

It is deliberately NOT `olko-plan-editor`, `olko-feature-plan-workflow`, `olko-plan-documentation-orchestrator` or the Software Factory viewer:

- no Feature/Task hierarchy, no acceptance manifests, no tracker, no grilling;
- no commit, push, PR, worktree or network workflow;
- no reading of `plans/` unless the user explicitly names and points to a file there;
- no invented domain facts: unclear facts stay marked as assumptions or a short open question.

## Modes

| Mode / option | Meaning | Default |
|---|---|---|
| `quick` scope | One best diagram for the core message | no |
| `standard` scope | 3–5 complementary views | yes |
| `full` scope | 5–7 views, including overview + detail | no |
| `html` format | One self-contained interactive HTML file with inline SVG views | yes |
| `md` format | Markdown with accessible Mermaid blocks | no |
| `both` format | HTML plus Markdown from the same graph model | no |

Formats can be combined with scopes, for example `standard + both`. When the user only says "diagram" or "show the plan", choose `standard + html`. When the user mentions GitHub, README, ADR or Obsidian, include `md`. When both audiences exist, choose `both`.

## Adaptation and precedence

Read `.agents/skill-config.md` first. If `projectAdapter` is not `false`, load `.agents/skills/olko-plan-graphs/project.md` when it exists. Apply:

```text
Configuration > Project Adapter > AGENTS.md > Marketplace Skill
```

With no config and no adapter, the defaults below apply unchanged. Project-specific output locations, export commands, house styles and constraints belong in `.agents/skill-config.md`, the project adapter or `AGENTS.md` — never hardcoded in this skill.

## Configuration keys

| Key | Default | Meaning |
|---|---|---|
| `planGraphsOutputDir` | `docs/diagrams` | Directory for generated `.html` and `.md` deliverables |
| `planGraphsDefaultFormat` | `html` | `html`, `md` or `both` |
| `planGraphsTheme` | `auto` | `auto`, `light` or `dark`; HTML follows OS in `auto` |
| `planGraphsMaxNodesPerDiagram` | `15` | Soft cap per diagram; never exceed `20` |
| `planGraphsMermaidRenderer` | none | Optional executable path for `mmdc` (absolute or project-root-relative); `MMDC_PATH` overrides it; if unavailable, structural validation runs |
| `planGraphsSplitHtml` | `false` | `false` = one multi-view HTML; `true` = one HTML per diagram |

## Core rules

- Graphics first: prefer a diagram over a paragraph. Keep prose to titles, legends, labels and short text alternatives.
- One level of abstraction per view: no databases next to actors on the same overview; split when the scope is too large.
- Target 5–15 elements per diagram, hard split above 20; at most roughly two edges per element.
- Every diagram has a title, readable labels, a legend for visual encoding, and a text alternative for accessibility.
- Never encode meaning by color alone: pair color with labels, shapes or line styles; keep WCAG AA contrast.
- Label every meaningful arrow with a verb and, when useful, a protocol ("calls (gRPC)", "publishes OrderPlaced").
- Use stable, generic notation. Avoid beta-only syntax when a stable diagram type says the same thing.
- Do not copy secrets, credentials, tokens, private URLs or personal data into any output.

## Choosing the output

- **HTML** is the primary deliverable: offline, interactive, crisp inline SVG, print/PDF-ready, PNG/SVG export without external libraries. Best for presenting a whole plan, stakeholder walkthroughs and rich layout.
- **Markdown + Mermaid** is the lightweight repository deliverable: diffable, reviewable next to code, renders on GitHub/GitLab/VS Code/Obsidian and many static sites. Best when the diagram must live in docs or a PR and the renderer is available.
- Do not put Graphviz, D3, Excalidraw or other heavy dependencies into the marketplace skill. Use native HTML/SVG/CSS/vanilla JS and Mermaid text. See `references/` for the full contracts.
