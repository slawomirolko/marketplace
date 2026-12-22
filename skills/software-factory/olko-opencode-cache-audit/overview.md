# Overview

OpenCode rebuilds a request prefix from files on every request. The prefix holds the root `AGENTS.md`, `opencode.json`, the memory block, the agent definition and the descriptions of the skills the agent may load, plus the declared MCP tool schemas. A file that changes between runs invalidates the cached prefix after it, so a large mutable memory block costs far more than its own size.

## What the audit measures

The audit returns `{ blocks, findings, total, unmeasured }`.

- A block is `{ id, file, chars, tokens, owner }`. `tokens` is `ceil(chars / 4)`, the repository's estimate. `file` is the exact absolute path the audit read.
- `owner` comes from the path: `.agents/skills/olko-*/**` and `.opencode/agents/olko-*.md` are `marketplace`; `AGENTS.md`, `opencode.json`, `.opencode/memory/**` and every other file are `project-local`. The upstream suggestion reads this field, never a second list.
- `unmeasured` names the base system prompt and the tool schemas: the reported total is a lower bound.
- `total` is the sum of the block tokens.

## Findings

A finding is `{ rule, file, detail, severity, estTokens }`, and `file` is the exact file it read. The rules are:

| Rule | What it reports |
|---|---|
| `root-agents-md` | The root `AGENTS.md` is loaded on every request; keep it stable and small. |
| `memory-not-last` | The memory block is not the last section, so a memory write invalidates every section after it. |
| `memory-too-large` | The memory block or a `.opencode/memory` file exceeds the size limit. |
| `skill-catalogue-unlocked` | An agent's `permission.skill` has no `"*": deny`, so every installed skill description loads. |
| `mcp-server-frozen` | `opencode.json` declares MCP servers whose tool schemas load before the first turn. |
| `agent-not-installed` | The workflow names an agent with no installed `.opencode/agents/<name>.md` file in the project. |

## Owners and upstream

Only a changed `marketplace` path becomes a suggestion naming `olko-marketplace-upstream` with both paths. A `project-local` path is optimized in place and never suggested upstream. Nothing is committed and no pull request is opened by this skill.
