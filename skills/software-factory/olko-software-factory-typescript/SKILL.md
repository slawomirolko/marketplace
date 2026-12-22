---
name: olko-software-factory-typescript
version: 0.1.0
description: "Modern TypeScript and Node rules for Software Factory backend, MCP, workflow, spec and tests: repo tsconfig strict options, erasable syntax, ESM imports, node:test, boundary validation and concrete implementation plans. Triggers: 'software factory typescript', 'typescript node conventions'."
---

# olko-software-factory-typescript

## Routing Summary
Apply modern TypeScript and Node rules to Software Factory backend, MCP server, workflow, schema, and test code. For the React viewer use the `olko-react-*` skills for React architecture, style, security, and testing; this skill still supplies the shared TypeScript strictness rules. Ground every rule in the repository's `factory/tsconfig.json` and `factory/package.json`; the files list the actual versions and options.

## Project adaptation
Read `.agents/skill-config.md` and, when present, `.agents/skills/olko-software-factory-typescript/project.md` before applying defaults. Precedence is configuration, project adapter, `AGENTS.md`, then this skill. This skill never loads another skill automatically; the calling agent loads only the skills it needs.

| Key | Default | Meaning |
|---|---|---|
| `softwareFactoryRoot` | `factory` | Root containing `tsconfig.json`, `package.json`, `src`, and tests. |
| `typescriptConfig` | `factory/tsconfig.json` | Compiler options that bound allowed syntax. |
| `viewerConfig` | `factory/app/tsconfig.json` | Viewer compiler options; React rules come from `olko-react-*`. |
| `packageManager` | `pnpm` | Package manager for typecheck, tests, and build. |

When a key is absent, read the values from the repository files instead of guessing. Never weaken compiler options to make code pass.

## Progressive Loading
- Load `overview.md` first after registry/category routing.
- Load `workflow.md` only after this skill is selected.
- Load `examples.md` only when code or plan examples are needed.
- Load `edge-cases.md` only for failures, strict rules, and uncommon syntax.

## Files
- `overview.md` - scope, configuration, and core rules.
- `workflow.md` - ordered plan, implementation, and review procedure.
- `examples.md` - good and bad TypeScript and test patterns.
- `edge-cases.md` - compiler failures, dependencies, generated files, and verification limits.
