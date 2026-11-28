---
name: olko-kotlin-architecture
version: 1.2.0
description: "Check Kotlin/Android architecture compliance for changed Kotlin projects with marketplace defaults. Reads project docs and adapters, maps changed .kt/.kts files to Gradle module roots, verifies source-set layout, module boundaries, dependency direction, MVVM/ViewModel-StateFlow separation, networking singleton ownership, Gradle dependency configuration, build/dependency management, API boundary DTO mapping, external-service client configuration, and reports violations with rule sources. Use when validating Kotlin/Android architecture, before commit/test gates, during plan review, or when olko-commit-style/olko-test/olko-plan-editor delegates Kotlin architecture checks."
---

# Olko Kotlin Architecture

## What I do
- Map changed `.kt` / `.kts` files to their nearest Gradle module root.
- Read architecture rules from `.agents/skill-config.md`, `.agents/skills/olko-kotlin-architecture/project.md`, scoped `AGENTS.md`, `ARCHITECTURE.md`, `CODING_STYLE.md`, and `TESTING.md`.
- Inspect imports, module/source-set boundaries, networking ownership, and dependency direction against documented rules.
- Run configured architecture/import checks when present.
- Report violations with file, line, broken rule, and rule source.

## Configuration keys

Read from `.agents/skill-config.md` first, then the project adapter:

| Key | Default | Meaning |
|-----|---------|---------|
| `kotlinArchitectureCommand` | — | Command to run Kotlin/Android architecture checks. |
| `kotlinProjectRoot` | nearest `gradlew` / `settings.gradle.kts` dir | Override Gradle project root. |
| `kotlinSourceRoot` | `app/src/main/java` (or `.../kotlin`) | Source root relative to the Gradle module root. |
| `kotlinTestSourceRoot` | `app/src/test` | JVM unit-test source set. |
| `kotlinInstrumentationSourceRoot` | `app/src/androidTest` | Instrumentation source set. |
| `kotlinGeneratedCodeDirs` | `build/`, generated protobuf/Route dirs | Directories excluded from manual-edit and boundary checks. |
| `readArchitectureDocs` | `true` | Whether to read architecture docs. |

- Sections moved to [SKILL-architecture-rules.md](./SKILL-architecture-rules.md): ## Default Kotlin architecture rules

## Workflow

### Step 1 - Resolve scope
Use changed files from the caller when provided. Otherwise inspect `git status --porcelain` and `git diff --name-only HEAD`.

Keep only `.kt` / `.kts` files. Skip generated files when docs identify them as generated and outside manual-edit scope. Skip `build/` outputs.

### Step 2 - Load adaptation layers
Follow precedence:

```text
Configuration > Project Adapter > AGENTS.md > Marketplace Skill
```

Read:
- `.agents/skill-config.md`
- `.agents/skills/olko-kotlin-architecture/project.md` when `projectAdapter: true`
- nearest `AGENTS.md`, `ARCHITECTURE.md`, `CODING_STYLE.md`, `TESTING.md` walking up from each changed file
- repo root `AGENTS.md`

Docs are the rule source of truth. If a doc conflicts with this skill, follow the doc and report the conflict.

### Step 3 - Map Gradle roots
For every changed file:
- find nearest `gradlew` / `settings.gradle.kts` / `build.gradle.kts`, unless `kotlinProjectRoot` overrides it
- identify source sets (`main`, `test`, `androidTest`) from the module layout or docs
- identify generated-code directories only from docs/config or established repo layout

### Step 4 - Inspect architecture
Check documented rules plus marketplace defaults when docs do not override them. Common rule types to look for:
- import direction between layers/packages
- feature/module boundary crossings
- data/domain/ui separation and MVVM boundaries
- networking singleton ownership and scattered auth/network calls
- no business logic or direct API calls in composables
- generated file ownership
- dependency configuration misuse (`api` vs `implementation`, source-set leaks)
- version catalog vs scattered hardcoded versions
- API boundary (entity vs DTO)
- external-service client config centralization and contract/instrumentation coverage
- module organization (api/auth/screens/viewmodel placement)

Use Kotlin import/package inspection where practical. Avoid brittle text-only checks.

### Step 5 - Run architecture command when configured
If `kotlinArchitectureCommand` exists, run it from the Gradle project root or documented working directory.

If no command exists, do not invent one. Continue with document-based inspection.

### Step 6 - Report result
If violations exist:

```text
Kotlin architecture violations:
  1. <file>:<line> - <rule broken> (source: <doc>:<line-or-section>)
```

If command checks fail, include the failing command and the smallest useful error snippet.

If clean:

```text
No Kotlin architecture violations found.
```

## Rules
- Marketplace defaults are allowed here to avoid repeating standard Kotlin/Android architecture conventions per project.
- Never hardcode project-specific package names, commands, or paths.
- Prefer documented project rules over generic Kotlin/Android opinions.
- Do not fix code unless the user or parent workflow asks for fixes.
- Keep output short and actionable.
