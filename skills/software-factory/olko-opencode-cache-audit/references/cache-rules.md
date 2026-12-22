# Cache rules

Each rule names its finding and the smallest edit that removes it. Apply a rule only when the audit reports its finding.

## Memory block last
The memory block is the last section of the request prefix, so writing it invalidates nothing after it. A block followed by other sections makes every change of memory pay for those sections again.
- Finding: `memory-not-last`.
- Edit: move the `## Memory` section to the end of `AGENTS.md`, or move its content into the last `.opencode/memory` file.

## No mutable data in the early prefix
Dates, run ids, branch names, counters and status lines change between runs and invalidate the cached prefix from the first changed byte. Keep the early prefix stable.
- Finding: the position and size findings above, plus a review of `AGENTS.md` and `opencode.json` for values that change between runs.
- Edit: remove the volatile value from the early prefix or move it into the memory block that stays last.

## Memory size
A large memory block costs its own size on every request.
- Finding: `memory-too-large`.
- Edit: move history out of the memory block, keep only what the next turn needs.

## Skill deny
An agent whose `permission.skill` has no `"*": deny` may load every installed skill, so every skill description is part of the prefix.
- Finding: `skill-catalogue-unlocked`.
- Edit: add `"*": deny` and then the skills the agent really loads; the finding counts the catalogue it prevents.

## MCP frozen before the first turn
Every declared MCP server contributes tool schemas to the prefix before the first turn. Adding or removing one invalidates the cache.
- Finding: `mcp-server-frozen`.
- Edit: freeze the declared server set, start it once and keep its tool list stable.

## Stable AGENTS.md
The root `AGENTS.md` is loaded on every request.
- Finding: `root-agents-md`.
- Edit: keep it small and stable; move changeable content into the memory block that stays last.

## Fixed block order
A reordered prefix is a different prefix. Keep the order of `AGENTS.md`, `opencode.json`, memory, agents and skills fixed.

## Same-agent clustering
Keep the steps of one agent together, so one agent definition serves a contiguous part of the prefix instead of being reloaded between other agents.
- Edit: group the workflow steps that use the same agent; no separate finding, read it from the block list.
