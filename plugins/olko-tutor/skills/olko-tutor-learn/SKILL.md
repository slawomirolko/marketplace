---
name: olko-tutor-learn
description: "Start or resume learning a topic with a Socratic tutor: short diagnostic, plan of 4-10 subskills (levels 0-5), optional gated web resources, then teaching by graded questions. Use for \"teach me\", \"tutor me\", \"I want to learn\", \"naucz mnie\". Not for a one-off \"what is X\"."
version: 1.0.0
---

# olko-tutor-learn

## Adaptation

1. Read `.agents/skill-config.md` when present.
2. If `projectAdapter` is not `false`, load `.agents/skills/olko-tutor-learn/project.md` when present.
3. Precedence: Configuration > Project Adapter > AGENTS.md > Marketplace defaults.

Recognized keys:

- `projectAdapter` (default `true`): load the project adapter.
- `learningDir` (default `~/.agents/learning`): where plans and progress live.
  When set, prefix every script call with `OLKO_TUTOR_DIR=<learningDir>`.
- `webResearch` (default `true`): `false` skips step 4 entirely.

Read `${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/references/tutoring-protocol.md` before the first
question; it defines the question loop, grading, levels, and script calls.

## 1. Intent guard

A one-off question ("what is X", "explain X") gets a normal answer, not this
loop. When intent is unclear, ask once: "Quick answer, or should I teach you
this properly?"

## 2. Resume or start

Run `node "${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/scripts/tutor.ts" status`. If the topic already
has a slug, load `status <slug>`, run a short review of due subskills first,
then continue at the lowest-level subskill. Otherwise continue below.

## 3. Discovery and diagnostic

Ask, one at a time and only what is missing: what the learner wants to be able
to do with the topic, what they already know, and which material they have
(paths, notes, docs). Read that material before the diagnostic.

Split the topic into 4-10 concrete subskills. Run 3-5 diagnostic questions from
easy to hard, one per message, graded by the protocol but with no teaching yet.
Then write the plan to `<learningDir>/plans/<slug>.json`:

```json
{
  "topic": "<title>",
  "goal": "<what the learner wants to do>",
  "created": "<YYYY-MM-DD>",
  "material": ["<paths or links the learner gave>"],
  "subskills": [{ "id": "<kebab-id>", "name": "<name>" }]
}
```

`<slug>` matches `^[a-z0-9]+(-[a-z0-9]+)*$`. Run
`node "${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/scripts/tutor.ts" init <slug>`, then set each
subskill's diagnostic level with `level`, show the skill map, and propose where
to start. The learner may override.

## 4. Resources (optional)

Offer external resources only when `webResearch` is not `false` and the learner
wants them. Follow `${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/references/web-research.md` exactly.
The learner's material stays local; queries carry public concepts only.

## 5. Teach

Run the protocol's question loop per subskill, lowest level first. Take each
question from the queue (protocol section "Question queue"): `queue next`, ask
it as stored right after grading the previous answer, and refill to 3 in one
batch only after that question is out. Give short
explanations only for material the learner cannot derive, then return to
questions. Interleave earlier subskills without warning. The plan ends when
every subskill reaches level 4 (5 if the learner asked for mastery); then run a
mixed final check with one question per subskill and one integrative problem.

On `stop`, summarise the map, the gaps, and the next review date from
`tutor.ts due`.
