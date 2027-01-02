---
name: olko-tutor-quiz
description: "Quiz the user on an olko-tutor topic: one question at a time, due and weakest subskills first, each answer graded against hidden key points with evidence and fed into spaced repetition. Use for \"quiz me\", \"test me\", \"przepytaj mnie\", \"sprawdź mnie z\"."
version: 1.0.0
---

# olko-tutor-quiz

## Adaptation

1. Read `.agents/skill-config.md` when present.
2. If `projectAdapter` is not `false`, load `.agents/skills/olko-tutor-quiz/project.md` when present.
3. Precedence: Configuration > Project Adapter > AGENTS.md > Marketplace defaults.

Recognized keys:

- `projectAdapter` (default `true`): load the project adapter.
- `learningDir` (default `~/.agents/learning`): prefix script calls with
  `OLKO_TUTOR_DIR=<learningDir>` when set.
- `quizLength` (default `5`): questions per quiz.

Read `${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/references/tutoring-protocol.md` before the first
question and follow it for questions, grading, recording, and levels.

## Steps

1. Pick the topic: from the request, or `tutor.ts status` lists topics. A topic
   with no plan → tell the user to start it with "teach me <topic>" and stop.
2. Load `tutor.ts status <slug>` and the plan's `material`; read the material
   the questions will cite.
3. Order subskills: due ones (`tutor.ts due`), then lowest level, then those
   whose last check was `partial`/`wrong`.
4. Ask `quizLength` questions, one per message, mixing kinds; at least one
   question re-tests an older subskill. Prepare them ahead and read each one
   from the queue (protocol section "Question queue"): `queue next` right
   after each grading, then refill to 3 in one batch after the question is out. Every answer is graded and recorded with
   `--recall` (nothing was taught right before it).
5. Finish with: score (ok / partial / wrong / skip), the updated skill map,
   gaps with one line each on what to study, and the next review date.
