---
name: olko-tutor-review
description: "Show learning progress and run the spaced-repetition reviews that are due across all olko-tutor topics. Use when the user says \"review my learning\", \"what is due\", \"how well do I know\", \"co mam do powtórki\", \"jak mi idzie nauka\"."
version: 1.0.0
---

# olko-tutor-review

## Adaptation

1. Read `.agents/skill-config.md` when present.
2. If `projectAdapter` is not `false`, load `.agents/skills/olko-tutor-review/project.md` when present.
3. Precedence: Configuration > Project Adapter > AGENTS.md > Marketplace defaults.

Recognized keys:

- `projectAdapter` (default `true`): load the project adapter.
- `learningDir` (default `~/.agents/learning`): prefix script calls with
  `OLKO_TUTOR_DIR=<learningDir>` when set.

## Steps

1. Run `node "${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/scripts/tutor.ts" due` and `status`.
2. Show per topic: skill map (levels), number of checks, due subskills with
   their review dates. Nothing due → say when the next review is and stop.
3. Ask whether to review now. On yes, read
   `${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/references/tutoring-protocol.md` and ask one recall
   question per due subskill, oldest due first, graded and recorded with
   `--recall`. Prepare the questions ahead in that topic's queue and read each
   one with `queue next` (protocol section "Question queue"). After a failed review, lower that subskill's level by one with `tutor.ts level`.
4. End with the updated map and the next review date.
