---
name: olko-kotlin-testing
version: 1.3.0
description: "Check Kotlin/Android test conventions for changed Kotlin projects with marketplace defaults. Reads project docs/adapters, maps source changes to test files, verifies instrumentation vs unit tier rules, Gradle harness conventions, no-skip/no-silent-pass policy, MockK/fake test-double boundaries, parametrization, fixture reuse, shared internal test builders, English-only self-explanatory test names with zero comments, Compose UI testing conventions, Windows Gradle hang handling, new-component test requirements, cross-boundary contract tests, and reports violations with rule sources. Use when validating Kotlin/Android tests, before commit/test gates, or when olko-test/olko-commit-style delegates Kotlin test-convention checks."
---

# Olko Kotlin Testing

## What I do
- Map changed `.kt` source files to related Kotlin test files (`app/src/test` and `app/src/androidTest`).
- Read test rules from `.agents/skill-config.md`, `.agents/skills/olko-kotlin-testing/project.md`, scoped `AGENTS.md`, `TESTING.md`, and `CODING_STYLE.md`.
- Check marketplace default Kotlin/Android test conventions unless project docs override them.
- Report violations with file, line, broken rule, and rule source.

## Configuration keys

Read from `.agents/skill-config.md` first, then the project adapter:

| Key | Default | Meaning |
|-----|---------|---------|
| `kotlinTestCommand` | `./gradlew test` | Command to run JVM unit tests. |
| `kotlinInstrumentationCommand` | `./gradlew connectedCheck` | Command to run instrumentation tests. |
| `kotlinProjectRoot` | nearest `gradlew` dir | Override Gradle project root. |
| `kotlinTestTimeoutMs` | `600000` | Explicit timeout for `./gradlew test` (Windows config-cache hang). |
| `readTestingDocs` | `true` | Whether to read test docs. |
| `kotlinTestingDocs` | `TESTING.md` | Additional test convention docs to read when present. |

- Sections moved to [SKILL-test-rules.md](./SKILL-test-rules.md): ## Default Kotlin test rules

## Workflow

### Step 1 - Resolve scope
Use changed files from the caller when provided. Otherwise inspect `git status --porcelain` and `git diff --name-only HEAD`.

Keep `.kt` files. Group source and test files by nearest Gradle project root.

### Step 2 - Load adaptation layers
Follow precedence:

```text
Configuration > Project Adapter > AGENTS.md > Marketplace Skill
```

Read:
- `.agents/skill-config.md`
- `.agents/skills/olko-kotlin-testing/project.md` when `projectAdapter: true`
- nearest `AGENTS.md`, `TESTING.md`, and `CODING_STYLE.md` walking up from each changed file
- any additional docs listed by `kotlinTestingDocs`
- repo root `AGENTS.md`

Docs are the rule source of truth. If a doc conflicts with this skill, follow the doc and report the conflict.

### Step 3 - Inspect test conventions
Check only changed files plus directly related test files. Common checks:
- instrumentation tests mocking transport/navigation/real external-service calls
- unit tests doing device/network I/O
- tests that verify config-file key presence/absence or static structure
- skipped tests (`@Ignore`, `Assume.assumeTrue`) or silent early returns that bypass assertions
- duplicate test bodies that should be parameterized
- duplicated fixture setup across test classes
- backtick (spaced) instrumentation test names on minSdk < 34
- missing `waitForIdle()` after a click that changes state, or bare `assertIsDisplayed()` inside a `LazyColumn`
- missing tests for a newly added screen/ViewModel/feature
- new screens/features added to navigation without test coverage

### Step 4 - Run tests when configured
If `kotlinTestCommand` is configured or documented, run it for related test files after convention checks pass, using the explicit timeout from `kotlinTestTimeoutMs`.

Run instrumentation tests with `kotlinInstrumentationCommand` only when an emulator/device is available.

### Step 5 - Report result
If violations exist:

```text
Kotlin test convention violations:
  1. <file>:<line> - <rule broken> (source: <doc>:<line-or-section>)
```

If clean:

```text
No Kotlin test convention violations found.
```

## Rules
- Marketplace defaults are allowed here to avoid repeating standard Kotlin/Android test conventions per project.
- Never hardcode project-specific paths, names, fixtures, or test frameworks.
- Prefer documented project rules over generic Kotlin/Android opinions.
- Do not fix tests unless the user or parent workflow asks for fixes.
- Keep output short and actionable.
