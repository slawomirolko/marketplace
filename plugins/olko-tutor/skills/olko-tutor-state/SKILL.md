---
name: olko-tutor-state
description: "Read and write olko-tutor learning data (plans, progress, SM-2 schedule, web-gate memory) through one deterministic script, and hold the tutoring protocol and web-research references the other olko-tutor skills follow. Dedicated to the olko-tutor skills, the gate agent and the SessionStart hook. Triggers: 'tutor state', 'learning data', 'olko-tutor-state'."
version: 1.0.0
---

# olko-tutor-state

## Adaptation

1. Read `.agents/skill-config.md` when present.
2. If `projectAdapter` is not `false`, load `.agents/skills/olko-tutor-state/project.md` when present.
3. Precedence: Configuration > Project Adapter > AGENTS.md > Marketplace defaults.

Recognized keys:

- `projectAdapter` (default `true`): load the project adapter.
- `learningDir` (default `~/.agents/learning`): passed as `OLKO_TUTOR_DIR`.

## Command

```text
node "${CLAUDE_PLUGIN_ROOT}/skills/olko-tutor-state/scripts/tutor.ts" <command>
```

In the olko-tutor skills, `tutor.ts` means this full command. Always use it;
never edit the JSON files by hand. It validates ids and writes atomically.

| Command | Does |
|---------|------|
| `init <slug>` | Creates progress and index entries from `plans/<slug>.json` |
| `record <slug> <subskill> <ok\|partial\|wrong\|skip> <kind> [--recall]` | Stores a graded check and schedules the next review (SM-2) |
| `level <slug> <subskill> <0-5>` | Sets a subskill level |
| `due` | Lists subskills due for review today |
| `status [<slug>]` | Prints the learning dir and topics, or one topic's progress |
| `gate-memory show` | Prints the web-gate memory |
| `gate-memory add -` | Appends one lesson line read from stdin (quoted heredoc) |

Slugs, subskill ids and kinds match `^[a-z0-9]+(-[a-z0-9]+)*$`.

## Files

Under `$OLKO_TUTOR_DIR`, else `~/.agents/learning/`:

| File | Holds |
|------|-------|
| `index.json` | Topics with title and created date |
| `plans/<slug>.json` | Topic, goal, material, subskills |
| `progress/<slug>.json` | Levels, graded checks, SM-2 schedule per subskill |
| `web-gate-memory.md` | One dated rejection-pattern lesson per line |

## References

- `references/tutoring-protocol.md`: question loop, grading, levels.
- `references/web-research.md`: privacy-gated web research.
