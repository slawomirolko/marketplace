---
name: olko-python-testing
version: 1.3.0
description: "Check Python test conventions for changed Python projects with marketplace defaults. Reads project docs/adapters, maps source changes to test files, verifies integration vs unit tier rules, pytest harness conventions, no-skip/no-silent-pass policy, monkeypatch/unit-only doubles, parametrization, fixture reuse, English-only self-explanatory test names with zero comments, integration boundary rules, new-component test requirements, contract tests, and reports violations with rule sources. Use when validating Python tests, before commit/test gates, or when olko-test/olko-commit-style delegates Python test-convention checks."
---

# Olko Python Testing

## What I do
- Map changed `.py` source files to related Python test files.
- Read test rules from `.agents/skill-config.md`, `.agents/skills/olko-python-testing/project.md`, scoped `AGENTS.md`, `TESTING.md`, and `CODING_STYLE.md`.
- Check marketplace default Python test conventions unless project docs override them.
- Report violations with file, line, broken rule, and rule source.

## Configuration keys

Read from `.agents/skill-config.md` first, then the project adapter:

| Key | Default | Meaning |
|-----|---------|---------|
| `pythonTestCommand` | `pytest <test-dir> -v` | Command to run Python tests. |
| `pythonTestRoot` | nearest `pyproject.toml` / `tests/` | Override test root. |
| `readTestingDocs` | `true` | Whether to read test docs. |
| `pythonTestingDocs` | `TESTING.md` | Additional test convention docs to read when present. |

- Sections moved to [SKILL-test-rules.md](./SKILL-test-rules.md): ## Default Python test rules

## Workflow

### Step 1 - Resolve scope
Use changed files from the caller when provided. Otherwise inspect `git status --porcelain` and `git diff --name-only HEAD`.

Keep `.py` files. Group source and test files by nearest `pyproject.toml` root.

### Step 2 - Load adaptation layers
Follow precedence:

```text
Configuration > Project Adapter > AGENTS.md > Marketplace Skill
```

Read:
- `.agents/skill-config.md`
- `.agents/skills/olko-python-testing/project.md` when `projectAdapter: true`
- nearest `AGENTS.md`, `TESTING.md`, and `CODING_STYLE.md` walking up from each changed file
- any additional docs listed by `pythonTestingDocs`
- repo root `AGENTS.md`

Docs are the rule source of truth. If a doc conflicts with this skill, follow the doc and report the conflict.

### Step 3 - Inspect test conventions
Check only changed files plus directly related test files. Common checks:
- integration tests using mocks, stubs, fakes, substitutes, or `monkeypatch` on real boundaries
- unit tests doing I/O-heavy integration work
- tests that verify config-file key presence/absence or static structure
- skipped tests or silent early returns that bypass assertions
- duplicate test bodies that should be parameterized
- duplicated fixture setup across test files
- missing integration tests for a newly added runtime component
- contract tests that flatten or drop the pinned request shape
- new components in a runtime registry/config without a matching `test_<component>_integration.py`

### Step 4 - Run tests when configured
If `pythonTestCommand` is configured or documented, run it for related test files after convention checks pass.

Run from the discovered Python project root or documented working directory. Use the exact invocation the docs prescribe (e.g. `uv run --directory <py-root> pytest ...`).

### Step 5 - Report result
If violations exist:

```text
Python test convention violations:
  1. <file>:<line> - <rule broken> (source: <doc>:<line-or-section>)
```

If clean:

```text
No Python test convention violations found.
```

## Rules
- Marketplace defaults are allowed here to avoid repeating standard Python test conventions per project.
- Never hardcode project-specific paths, names, fixtures, or test frameworks.
- Prefer documented project rules over generic Python opinions.
- Do not fix tests unless the user or parent workflow asks for fixes.
- Keep output short and actionable.
