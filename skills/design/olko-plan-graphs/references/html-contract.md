# Self-Contained HTML Contract

The HTML deliverable is one portable file that opens in a modern browser offline. It must render its diagrams with no network, no build step and no sibling files.

## Required structure

- `<!doctype html>` at the start and `<html lang="...">` matching the content language.
- `<meta charset="utf-8">`, `<meta name="viewport" content="width=device-width, initial-scale=1">`, descriptive `<title>`.
- All CSS in a `<style>` block; all graphics as inline `<svg>`; any JavaScript in a `<script>` block at the end of `<body>` (vanilla, small, progressive enhancement only).
- No external `<link href="http...">`, `<script src="http...">`, `@import url(http...)`, `url(http...)` images/fonts, iframes, fetch/XHR/WebSocket calls or CDN references. System font stack only.
- No inline event-handler attributes (`onclick=...`) or `eval`/`new Function`; attach listeners from the script block.
- No embedded base64 screenshots or bitmaps; use vector shapes, text and CSS.
- Target under 900 KB per file (hard validator cap); typical is 20–80 KB.

## Per-view requirements

- Each view has a heading and an accessible text alternative (a concise paragraph or `<details>` summary reading the diagram's key elements and relations).
- Each `<svg>` has a `viewBox`, no fixed pixel width/height that prevents scaling, `role="img"`, `aria-labelledby` pointing to its `<title>` id and `aria-describedby` pointing to its `<desc>` id.
- Each `<title>` names diagram type + scope; each `<desc>` summarizes nodes/flow/relations.
- A visible legend explains colors, shapes and line styles whenever more than one type is used.
- All text is real SVG/HTML text (selectable, searchable, scalable), not outlines or images.
- Labels and arrows do not overlap; every arrow has a label where meaning is not obvious.
- Use explicit `<marker>` definitions with unique IDs per SVG, referenced by CSS or attributes, so a cloned SVG exports correctly.
- Wide diagrams sit in a scroll container on narrow screens (`overflow-x: auto; min-width: ...`) rather than shrinking below readable size.
- Color contrast meets WCAG AA; meaning is never carried by color alone (pair with shape/label/line style). Focus states are visible for interactive nodes/controls.

## Progressive enhancement and interaction

- Static content must be meaningful with JavaScript disabled: do not hide views in initial markup with `hidden` attributes; tabs hide inactive views from JS on load. Without JS all views remain visible in document flow.
- Useful interactions: view tabs, click/Enter highlight of a node and its direct neighbors, light/dark toggle (`prefers-color-scheme` in auto), export current view as SVG and PNG (canvas + `XMLSerializer`), print/PDF button (`window.print()`).
- Keep JS dependency-free; no third-party libraries. Export PNG should serialize SVG with a `<style>` snapshot and system font fallback at 2× scale; no external image is created.

## Print / PDF

Include `@media print` CSS that:

- hides toolbar/tab chrome and shows ALL views (override JS-hidden `hidden` attribute with `display: block !important`);
- avoids page breaks inside a diagram (`break-inside: avoid; page-break-inside: avoid`);
- prints on white/light background with dark text (do not rely on dark theme variables);
- lets SVG scale to the printable width while keeping vector text; use `print-color-adjust: exact` only where useful.
- PDF export is browser print-to-PDF; PNG/SVG export are buttons. Do not claim pixel-perfect PDFs across browsers.

## Export and file conventions

- Default file: `<outputDir>/<slug>.html`; with `planGraphsSplitHtml: true`, one `<outputDir>/<slug>-<view>.html` per view, each still self-contained.
- File slug: lowercase kebab-case derived from the plan title.
- No external anchors/links to private systems; if a node refers to a path or issue, keep it plain text or a safe relative reference the user supplied.

## Validator expectations

`scripts/validate-diagrams.mjs` checks: doctype, html lang, viewport, title, inline style/script, at least one SVG, SVG accessibility (`role="img"` or aria label/title/desc), no external `src`/`href`/`url(http`, balanced key tags (`html`, `body`, `style`, `script`, `svg`), print CSS, size ≤ 900 KB, and basic warning for missing legend when multiple SVG classes exist. Fix every error before delivering.
