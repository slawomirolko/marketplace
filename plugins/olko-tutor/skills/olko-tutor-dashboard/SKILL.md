---
name: olko-tutor-dashboard
description: "Start the local read-only learning dashboard for olko-tutor progress (skill maps, levels, due reviews) on 127.0.0.1, port 22222 by default. Use when the user says \"open the learning dashboard\", \"show my learning progress in the browser\", \"otwórz dashboard nauki\"."
version: 1.0.0
---

# olko-tutor-dashboard

## Adaptation

1. Read `.agents/skill-config.md` when present.
2. If `projectAdapter` is not `false`, load `.agents/skills/olko-tutor-dashboard/project.md` when present.
3. Precedence: Configuration > Project Adapter > AGENTS.md > Marketplace defaults.

Recognized keys:

- `projectAdapter` (default `true`): load the project adapter.
- `learningDir` (default `~/.agents/learning`): passed as `OLKO_TUTOR_DIR`.
- `dashboardPort` (default `22222`): passed as `OLKO_TUTOR_PORT`.

## Steps

1. Run in the background (it keeps running):
   `node "${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/scripts/dashboard.ts"`, with
   `OLKO_TUTOR_PORT` / `OLKO_TUTOR_DIR` set when configured.
2. Wait for the line `Learning dashboard: http://127.0.0.1:<port>` and give the
   user that link. Port in use → say so and suggest another `dashboardPort`.
3. The server binds to 127.0.0.1 only, answers GET only, and never writes.
   Stop it by stopping the background command.
