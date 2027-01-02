# Mermaid Contract for Markdown

Mermaid lives as text inside Markdown fenced code blocks. Use it when diagrams should render in GitHub, GitLab, VS Code, Obsidian or a docs site and remain diffable in pull requests.

## Supported types

Prefer stable types with broad renderer support:

- `flowchart LR|TD|BT|RL` (or `graph`) for dependency, architecture, flow and decision trees; use `subgraph` for boundaries.
- `sequenceDiagram` for interactions over time and protocol call order.
- `stateDiagram-v2` for lifecycles and status transitions.
- `timeline` for simple phases/milestones; `gantt` when real date ranges and task dependencies matter.
- `classDiagram` for domain/type relationships.
- `erDiagram` for entities and data relations.
- `quadrantChart` for trade-offs and priorities.
- `requirementDiagram`, `mindmap` only when clearly useful and supported by the target renderer.
- Avoid beta-only diagram types (`architecture-beta`, `block-beta`, etc.) unless the user explicitly targets a renderer known to support them; for rich architecture use HTML inline SVG instead.

Check syntax against the Mermaid docs when unsure; keep to widely supported syntax (for example `flowchart` not `flowchart-elk`).

## Per-block rules

- Start with the diagram keyword on the first non-frontmatter line.
- Add accessibility metadata right after the header:
  ```
  accTitle: Order lifecycle
  accDescr: An order moves from draft to payment, reservation and fulfilment, with cancellation and refund branches.
  ```
- Use short, stable, ASCII-ish node IDs (`Orders`, `N1`); put human labels in quotes: `Orders["Orders Service (v2)"]`.
- Quote any label containing parentheses, brackets, braces, quotes, colons, semicolons, pipes or arrows. Escape a double quote inside a label with `#quot;`.
- Label relationship arrows with `-->|verb|` or `->>` messages; keep labels short.
- `subgraph Id["Zone name"]` ... `end`; no nested subgraphs deeper than 2.
- No `click` callbacks, no `href` links, no external URLs, no `<script>`, no raw HTML labels; keep content plain text.
- Keep each block under 10 KB and well below GitHub's 50,000-character / 500-edge render limit; aim for ≤15 nodes.
- No comments needed; if used, `%%` lines are safe.
- One view = one diagram block with a heading and a one-line text alternative in the Markdown around it.

## Diffability and git

- Keep one diagram per fenced block; put a stable heading above it.
- Do not reorder unrelated nodes when editing; add nodes at the end of their group to keep diffs small.
- Prefer source text in Markdown over committed exported PNG/SVG; export only when a downstream consumer cannot render Mermaid.
- Use short IDs and explicit labels so a diff is readable. Avoid generated random IDs or minified lines.

## Renderer differences and validation

- GitHub renders Mermaid blocks natively (including inside issues, PRs and wikis); Obsidian and VS Code also render them, but versions differ.
- Avoid newest/beta syntax; a diagram that renders locally can fail on an older host reader. Report renderer-specific assumptions if the user names a platform.
- Structural validation is always available via the bundled validator. Real render validation uses `mmdc` when installed or configured (`--mmdc`):
  ```bash
  mmdc -i input.mmd -o /tmp/check.svg
  ```
  A non-zero exit means a parse error; `mmdc` also accepts a Markdown file and renders every block (write output to a temporary path).
- A clean parse does not guarantee visual clarity: still check element count, label collisions, arrow labels and heading/text alternative.
- If no renderer is available, state that only structural validation ran; never claim a real Mermaid render passed.
