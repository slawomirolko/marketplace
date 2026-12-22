---
name: olko-opencode-cache-audit
version: 0.1.0
description: "Audit and reduce what OpenCode loads on every request of one workflow: the root AGENTS.md and opencode.json, the memory block, agent files, installed skill descriptions and declared MCP servers, measured as chars/4 token estimates with a marketplace or project-local owner per path. Use when you optimize an OpenCode project for prompt caching or run the cache optimizer workflow. Triggers: 'opencode cache audit', 'optimize opencode cache', 'opencode request prefix', 'olko-opencode-cache-audit'."
---

# olko-opencode-cache-audit

## Routing Summary
Measure and shrink the OpenCode request prefix of one project for one workflow. The audit names every file OpenCode loads on every request, its character and token estimate and its owner; the rules say which edit removes which cost; the manual mode runs the audit through `factory/src/opencode-audit.ts`. The audit never invents a saving and never reports behavior it cannot see.

## Project adaptation
Read `.agents/skill-config.md` and, when present, `.agents/skills/olko-opencode-cache-audit/project.md` before applying defaults. Precedence is configuration, project adapter, `AGENTS.md`, then this skill. This skill never loads another skill automatically; the calling agent loads only the skills it needs.

| Key | Default | Meaning |
|---|---|---|
| `factoryRoot` | `factory` | Folder holding `src/opencode-audit.ts`. |
| `auditCommand` | `node factory/src/opencode-audit.ts` | The module CLI of the audit. |
| `charToTokenRatio` | `4` | Characters per estimated token, rounded up. |

## Progressive Loading
- Load `overview.md` first after registry/category routing.
- Load `workflow.md` only after this skill is selected.
- Load `examples.md` only when output shapes or a worked measurement are needed.
- Load `edge-cases.md` only for failures, limits and strict rules.
- Load `references/cache-rules.md` before proposing or applying an edit.

## Files
- `overview.md` - scope, owners, measurement and the gates.
- `workflow.md` - ordered measure, optimize, measure, compare and report path.
- `examples.md` - audit and report shapes.
- `edge-cases.md` - failure handling, limits and safety rules.
- `references/cache-rules.md` - the cache rules and the finding each one prevents.
