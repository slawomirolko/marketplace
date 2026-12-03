---
name: olko-tutor-resources
description: "Find external learning resources for a topic through the olko-tutor privacy gate — every query and URL is checked for names, personal data and non-public knowledge before it leaves, flagged items need the user's approval. Use when the user asks \"find me resources on\", \"what should I read about\", \"materiały do nauki\"."
version: 1.0.0
---

# olko-tutor-resources

## Adaptation

1. Read `.agents/skill-config.md` when present.
2. If `projectAdapter` is not `false`, load `.agents/skills/olko-tutor-resources/project.md` when present.
3. Precedence: Configuration > Project Adapter > AGENTS.md > Marketplace defaults.

Recognized keys:

- `projectAdapter` (default `true`): load the project adapter.
- `learningDir` (default `~/.agents/learning`): prefix script calls with
  `OLKO_TUTOR_DIR=<learningDir>` when set.
- `webResearch` (default `true`): `false` → say web research is disabled for
  this project and stop.

## Steps

1. Pick the topic. When it has a plan (`tutor.ts status <slug>`), map resources
   to its subskills; otherwise to the topic as a whole.
2. Follow `${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/references/web-research.md` exactly. It owns
   the gate, the approval stop, and the memory record.
3. Do not write resources into the plan file unless the user asks.
