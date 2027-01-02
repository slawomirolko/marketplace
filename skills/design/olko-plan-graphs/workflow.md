# Olko Plan Graphs Workflow

## Phase 0: Load context

1. Read `.agents/skill-config.md` if present. Apply `planGraphsOutputDir`, `planGraphsDefaultFormat`, `planGraphsTheme`, `planGraphsMaxNodesPerDiagram`, `planGraphsMermaidRenderer` and `planGraphsSplitHtml`.
2. If `projectAdapter` is not `false`, load `.agents/skills/olko-plan-graphs/project.md` when present.
3. Read `AGENTS.md` in scope for non-discoverable project conventions.
4. Do not load other skills automatically; this skill has no implicit `uses`. Do not inspect `plans/` unless the user explicitly points to a path inside it.
5. Never modify files outside the resolved output directory unless the user explicitly asks for a specific path.

## Phase 1: Collect input

Accepted input: a plan excerpt, architecture description, meeting notes, a bullet list, a link/PR description pasted by the user, or file paths the user names. Read only the files the user references or that are clearly part of the request.

Extract a normalized graph model before drawing:

- **Title** and one-sentence purpose.
- **Entities**: name, type, short description (1 line), technology if relevant, group/zone/boundary.
- **Relations**: source, target, verb label, protocol/condition, direction.
- **Phases/time**: order, milestones, dependencies.
- **Decisions**: questions, options, outcomes, chosen path.
- **States**: states, transitions, triggers, terminal states.
- **Open questions / assumptions**: anything not stated in the input.

If the input is empty or has no usable facts, ask one concise question for the goal/source and stop. Otherwise do not grill: make reasonable structural choices, label assumptions inside the output, and deliver.

Redact secrets/PII and drop private URLs before generating. Do not invent technical facts; if a needed connector is not in the input, use a neutral label such as "calls" instead of inventing a technology.

## Phase 2: Pick the views

Use `references/diagram-patterns.md`. Default `standard` set for a mixed plan:

1. **Overview / architecture** — components, zones and dependency direction.
2. **Main flow** — request, business process or data flow with one happy path.
3. **Roadmap or phases** — stages, milestones and dependencies (when the input has sequencing/time).
4. **Decision tree or comparison** — choices, criteria and outcomes (when alternatives exist).
5. **State lifecycle or sequence** — states/transitions or interactions over time (when behaviour matters).

`quick` selects only the single view that best answers the user's main question. `full` adds a focused detail or dependency/risk view. Deduplicate: never render two views that only restate each other. Split any view that exceeds the element cap: keep an overview and move details to named views at the same abstraction level.

For each chosen view choose the medium:

- HTML inline SVG for custom layout, zones, rich labels, interactivity and presentation.
- Mermaid text for simple graphs, sequence/state/timeline/class/ER and repository docs.
- In `both`, derive both from the same graph model; keep labels and node names consistent between HTML and Markdown.

## Phase 3: Generate HTML (when format includes `html`)

Follow `references/html-contract.md` exactly. Default output: one self-contained `<slug>.html` under `<outputDir>` containing all views as sections with a tab strip, inline SVG per view, a legend per view, a text alternative, and progressive enhancement:

- static inline SVG is meaningful without JavaScript;
- tabs, node/neighbor highlight, theme toggle, copy? (not required), SVG/PNG export and print/PDF work with vanilla JS;
- no external fonts, scripts, styles, images, CDN links, `fetch` or network calls;
- print CSS prints all views, hides toolbar chrome and keeps SVG vector/text;
- accessibility: `lang`, `<title>`, per-SVG `role="img"` with `aria-labelledby`/`aria-describedby`, `<title>`/`<desc>`, visible legend, text alternative, keyboard focus styles, contrast.

Keep the file under 900 KB (the hard validator limit); typical files are 20–80 KB. Avoid base64 images; use SVG shapes and system fonts.

## Phase 4: Generate Markdown (when format includes `md`)

Follow `references/mermaid-contract.md`. One `.md` file under `<outputDir>` with a short header, one heading per view, one ```` ```mermaid ```` block per view, a one-line text alternative and a compact legend/list when a visual encoding is used. Each block starts with a supported stable diagram type and declares `accTitle` and `accDescr`. Quote labels containing parentheses, brackets, colons or other punctuation; use plain node IDs. Never emit `click` links, external URLs, HTML labels or `<script>` inside Mermaid.

## Phase 5: Validate before reporting

Run the bundled validator from this skill (resolve the installed skill path; use `.agents/skills/olko-plan-graphs/scripts/validate-diagrams.mjs` when installed, or the skill's own `scripts/validate-diagrams.mjs` when running from the marketplace):

```bash
node <validator> <out.html> <out.md>
```

Optional real Mermaid render check:

```bash
node <validator> --mmdc <out.md>
```

`--mmdc` resolves the renderer from `MMDC_PATH`, `planGraphsMermaidRenderer` (`.agents/skill-config.md`, project adapter or `AGENTS.md`), or `mmdc` on PATH; if unavailable, report that structural validation ran instead. If a renderer is available and fails, fix the block and re-run, up to 3 attempts. Never ship an invalid HTML file or broken Mermaid block.

Also self-check: titles/legends present, no color-only meaning, no external resources, no secrets, diagrams stay within element limits, all promised formats exist.

## Phase 6: Report

Reply briefly in the user's language:

- exact output path(s);
- diagram list (one line each: view name + type);
- validation result (`PASS`, and whether `mmdc` render ran or only structural validation);
- assumptions/redactions if any.

Do not paste the full HTML into chat; link the file paths. Do not paste a second copy of the plan as prose.
