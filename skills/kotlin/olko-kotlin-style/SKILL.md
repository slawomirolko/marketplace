---
name: olko-kotlin-style
version: 1.4.0
description: "Check Kotlin/Android style compliance for changed Kotlin files with marketplace defaults. Reads project docs and adapters, maps .kt/.kts files to Gradle module roots, runs documented format/lint commands such as ktlint/detekt when configured, checks common Kotlin style expectations that docs enable (naming, formatting, imports, classes, value classes, extension/scope functions, collection ops, nullability, coroutines/Flow, Compose, networking, English-only runtime text and localized UI copy), and reports violations with rule sources. Use when validating Kotlin style, linting Kotlin changes, before commit/test gates, or when olko-commit-style delegates Kotlin style checks."
---

# Olko Kotlin Style

## What I do
- Map changed `.kt` / `.kts` files to their nearest Gradle module root.
- Read style rules from `.agents/skill-config.md`, `.agents/skills/olko-kotlin-style/project.md`, scoped `AGENTS.md`, `CODING_STYLE.md`, and `TESTING.md`.
- Run the documented Kotlin style command.
- Inspect changed files against documented style rules that tools cannot enforce.
- Report violations with file, line, broken rule, and rule source.

## Configuration keys

Read from `.agents/skill-config.md` first, then the project adapter:

| Key | Default | Meaning |
|-----|---------|---------|
| `kotlinStyleCommand` | — | Command to verify Kotlin style. |
| `kotlinStyleFixCommand` | — | Command to auto-fix Kotlin style. |
| `kotlinProjectRoot` | nearest `gradlew` / `settings.gradle.kts` dir | Override Gradle project root. |
| `kotlinStyleGeneratedGlobs` | `**/build/**`, generated protobuf/Route dirs | Files skipped unless docs say otherwise. |
| `readArchitectureDocs` | `true` | Whether architecture docs may add style constraints. |
| `readTestingDocs` | `true` | Whether test docs may add test style constraints. |

## Marketplace defaults

Use these defaults only when config, adapter, or project docs do not override them:

```yaml
kotlinStyleGeneratedGlobs:
  - "**/build/**"
readArchitectureDocs: true
readTestingDocs: true
```

These are reusable marketplace defaults. Project-specific naming rules, layer names, and custom commands belong in `.agents/skill-config.md`, `.agents/skills/olko-kotlin-style/project.md`, or `AGENTS.md`.

- Sections moved to [SKILL-style-rules.md](./SKILL-style-rules.md): ## Default Kotlin style rules

## Workflow

### Step 1 - Resolve scope
Use changed files from the caller when provided. Otherwise inspect `git status --porcelain` and `git diff --name-only HEAD`.

Keep only `.kt` / `.kts` files. Skip generated files only when docs say they are not manually edited.

### Step 2 - Load adaptation layers
Follow precedence:

```text
Configuration > Project Adapter > AGENTS.md > Marketplace Skill
```

Read:
- `.agents/skill-config.md`
- `.agents/skills/olko-kotlin-style/project.md` when `projectAdapter: true`
- nearest `AGENTS.md`, `CODING_STYLE.md`, `TESTING.md` walking up from each changed file
- repo root `AGENTS.md`

Docs are the rule source of truth. If a doc conflicts with this skill, follow the doc and report the conflict.

### Step 3 - Map Gradle roots
For every changed file:
- find nearest `gradlew` / `settings.gradle.kts` / `build.gradle.kts`, unless `kotlinProjectRoot` overrides it
- group files by Gradle module root
- identify the working directory from config, adapter, or docs

### Step 4 - Run style command
Run `kotlinStyleCommand` when configured.

If no config command exists, use the command documented in `AGENTS.md` / `CODING_STYLE.md`.

If docs name a tool but not a command, infer the narrow verify command only for standard project-local tools already configured in `build.gradle.kts` / the version catalog:
- `./gradlew ktlintCheck`
- `./gradlew detekt`

Do not install tools, add plugins, or change config.

### Step 5 - Inspect documented style rules
Check rules found in docs/adapters/config plus marketplace defaults when docs do not override them. Common rule types to look for:
- import ordering beyond formatter config
- naming conventions (files, classes, functions, constants, resource IDs)
- formatting (indent, line length, trailing commas)
- value class / sealed class / extension / scope function usage
- collection operation and nullability rules (`!!`, `lateinit`)
- coroutine/Flow conventions (`GlobalScope`, dispatcher usage, main-safety)
- Compose conventions (no logic in composables, state hoisting)
- networking style (singleton client, response wrappers)
- silent failures and fail-fast behavior for missing resources/config
- generated-code edit restrictions
- comments (code should be self-documenting)

### Step 6 - Handle violations
If violations exist and `kotlinStyleFixCommand` is configured or documented, ask before running it unless the parent workflow already authorized auto-fix.

If reporting:

```text
Kotlin style violations:
  1. <file>:<line> - <rule broken> (source: <doc>:<line-or-section>)
```

If clean:

```text
No Kotlin style violations found.
```

## Rules
- Marketplace defaults are allowed here to avoid repeating standard Kotlin/Android style conventions per project.
- Never hardcode project-specific commands, paths, or style rules.
- Prefer documented project rules over generic Kotlin/Android opinions.
- Do not fix code unless the user or parent workflow asks for fixes.
- Keep output short and actionable.
