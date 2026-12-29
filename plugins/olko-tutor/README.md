# olko-tutor

Claude Code plugin. A personal tutor for any topic: a diagnostic, a plan of
subskills with levels 0-5, Socratic questions graded against hidden key points,
SM-2 spaced repetition, a session-start reminder of due reviews, a local
read-only dashboard, and a privacy gate in front of every web search.

```text
claude plugin marketplace add slawomirolko/marketplace
claude plugin install olko-tutor@olko
```

Then say "teach me <topic>", "quiz me on <topic>", "review my learning",
"find me resources on <topic>", or "open the learning dashboard".

## Components

| Component | Kind | What it does |
|-----------|------|--------------|
| `olko-tutor-learn` | skill | Diagnostic, plan, teaching loop |
| `olko-tutor-quiz` | skill | Graded quiz, weakest and due subskills first |
| `olko-tutor-review` | skill | Progress and due spaced-repetition reviews |
| `olko-tutor-resources` | skill | External resources through the privacy gate |
| `olko-tutor-dashboard` | skill | Starts the dashboard on `127.0.0.1:22222` |
| `olko-tutor-web-gate` | agent | Flags names, personal data and non-public knowledge in queries and URLs; learns patterns from rejections |
| `SessionStart` | hook | Prints how many subskills are due for review |

## Data

Plans and progress are JSON files under `~/.agents/learning/` (override with
`OLKO_TUTOR_DIR` or the `learningDir` adapter key):

```text
index.json                topics
plans/<slug>.json         goal, material, subskills
progress/<slug>.json      levels, graded checks, SM-2 schedule
queues/<slug>.json        questions prepared ahead, with hidden key points and model answers
web-gate-memory.md        rejection patterns learned by the gate
```

The scripts need a Node.js version that runs TypeScript natively (the same as
`factory/`) and have no npm dependencies. Nothing is sent anywhere by the scripts; the dashboard listens
on loopback only and answers GET only.

## Privacy gate

Every search query and fetch URL goes to `olko-tutor-web-gate` first. Clean
items pass; flagged items are shown to the user with a generalized rewrite and
are sent only after the user approves that exact text. After each decision the
gate returns the shape of the leak (never the text) as one dated lesson line,
which `tutor.ts gate-memory add` stores, so later checks catch it sooner. The
gate agent has read-only tools and writes nothing itself. The gate is a model: it
can miss things, so learner material is never pasted into queries in the first
place.

## Tests

Tests live in the marketplace root, like every other skill-script test:

```text
node --test scripts/olko-tutor.test.mjs
```

## Attribution

Inspired by [kirilxd/claude-tutor](https://github.com/kirilxd/claude-tutor)
(MIT License, Copyright (c) kirilxd): the learn / quiz / review / resources /
dashboard split, SM-2 scheduling and the session-start reminder. All code and
text here are written anew; the privacy gate, key-point grading and level rules
are additions.
