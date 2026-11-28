---
name: olko-dotnet-architecture
version: 1.3.0
description: "Check .NET architecture compliance for changed C# projects. Reads project docs and adapters, maps changed .cs/.csproj files to source projects, verifies layer boundaries, dependency direction, contracts ownership, architecture-test availability, and reports violations with rule sources. Use when validating .NET architecture, before commit/test gates, during plan review, or when olko-commit-style/olko-test/olko-plan-editor delegates .NET architecture checks."
---

# Olko Dotnet Architecture

## What I do
- Map changed `.cs` / `.csproj` files to their nearest source project.
- Read architecture rules from `.agents/skill-config.md`, `.agents/skills/olko-dotnet-architecture/project.md`, scoped `AGENTS.md`, `ARCHITECTURE.md`, `CODING_STYLE.md`, and `TESTING.md`.
- Inspect changed code for documented .NET architecture rules.
- Discover and optionally run architecture tests when docs/config prescribe them.
- Report every violation with file, line, broken rule, and rule source.

## Configuration keys

Read from `.agents/skill-config.md` first, then the project adapter:

| Key | Default | Meaning |
|-----|---------|---------|
| `architectureCommand` | — | Command to run architecture checks. |
| `architectureTestPattern` | `*.Architecture.Tests.csproj`, `*.Architecture.*.csproj` | Project glob for architecture tests. |
| `dotnetProjectPrefix` | — | Optional required project-name prefix, for example `Company.Product.`. |
| `dotnetPromptHelperPath` | — | Optional central prompt helper path when prompt text must be centralized. |
| `readArchitectureDocs` | `true` | Whether to read architecture docs. |
| `dotnetArchitectureRulesDisabled` | `[]` | Rule ids from `references/aspnet-core.md` to skip, for example `[A9, A22]`. |

- Sections moved to [SKILL-module-and-host-rules.md](./SKILL-module-and-host-rules.md): ## Default .NET architecture rules

- Sections moved to [SKILL-integration-and-model-rules.md](./SKILL-integration-and-model-rules.md): ### Prompt centralization, ### HTTP clients, ### Serialization and DTOs, ### Package management, ### Aggregate and slice rules, ### Application models and errors, ### Security, ### Startup validation and settings flow, ### Project naming, ### Sagas, ### External references, ### Smart enums

## Workflow

### Step 1 - Resolve scope
Use changed files from the caller when provided. Otherwise inspect `git status --porcelain` and `git diff --name-only HEAD`.

Keep only `.cs` and `.csproj` files. Skip generated files unless docs explicitly require checking them.

### Step 2 - Load adaptation layers
Follow precedence:

```text
Configuration > Project Adapter > AGENTS.md > Marketplace Skill
```

Read:
- `.agents/skill-config.md`
- `.agents/skills/olko-dotnet-architecture/project.md` when `projectAdapter: true`
- nearest `AGENTS.md`, `ARCHITECTURE.md`, `CODING_STYLE.md`, `TESTING.md` walking up from each changed file
- repo root `AGENTS.md`

Docs are the rule source of truth. If a doc conflicts with this skill, follow the doc and report the conflict. Remove every rule id in `dotnetArchitectureRulesDisabled` from the check.

### Step 3 - Map projects
For every changed source file:
- find the nearest `.csproj`
- classify source vs test project by project name and docs
- identify related contracts/application/domain/infrastructure/persistence projects only from docs, project references, or names already used by the repo

Do not invent layer names beyond what the repo uses.

### Step 4 - Inspect architecture
Check only rules found in docs/adapters/config. Common rule types to look for when documented:
- dependency direction between layers
- forbidden references from domain/application/contracts
- DTO/contract ownership and versioning
- persistence or transport concerns leaking into domain/application
- feature/module boundary crossings
- naming/location conventions for handlers, validators, repositories, migrations, and integration events
- test-double and fixture placement conventions when architecture docs include test rules

For ASP.NET Core host projects, also check the `A` rules in `references/aspnet-core.md` that are not disabled.

Use structured project files (`.csproj`) for reference checks. Do not rely on string matching when XML project references are available.

### Step 5 - Run architecture command when configured
If `architectureCommand` exists, run it from the documented working directory.

If no command exists and any .NET source changed, discover architecture test projects using `architectureTestPattern`. If found, run:

```bash
dotnet test <architecture-test-project>.csproj --no-restore
```

If docs say no architecture tests exist, skip this step.

### Step 6 - Report result
If violations exist:

```text
.NET architecture violations:
  1. <file>:<line> - <rule broken> (source: <doc>:<line-or-section> | olko-dotnet-architecture:A<n>)
```

Cite an ASP.NET Core finding as `olko-dotnet-architecture:A<n>`.

If command/tests fail, include the failing command and the smallest useful error snippet.

If clean:

```text
No .NET architecture violations found.
```

## Rules
- Never hardcode project-specific paths, layer names, or commands.
- Prefer documented rules over generic .NET opinions.
- Do not fix code unless the user or parent workflow asks for fixes.
- Keep output short and actionable.
