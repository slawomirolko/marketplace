---
name: olko-project-architecture
version: 1.2.0
description: "Check whole-monorepo architecture compliance for a project with marketplace defaults. Discover app/service/platform surfaces and workspace packages; verify top-level separation, DDD module boundaries, dependency direction, shared-code ownership, independent buildability, React Native workspace/package/Metro/native-linking boundaries, and AI context layout. Use when reviewing monorepo architecture, onboarding a surface/module, or checking repository structure for drift."
---

# Olko Project Architecture

## What I do
- Discover the project's top-level layout and buildable surfaces (`apps/*`, `services/*`, `platform/*`, `ai/*`, `docs/*`, `infrastructure/*`, `tests/*`, plus `tools/`, `playground/`, `examples/`).
- Read architecture rules from `.agents/skill-config.md`, `.agents/skills/olko-project-architecture/project.md`, scoped `AGENTS.md`, and `ARCHITECTURE.md`.
- Verify the top-level separation, DDD module layering and dependency direction, and cross-surface communication conventions.
- Delegate the `ai/` subtree check to `olko-ai-architecture`.
- Report violations with file, line, broken rule, and rule source.

## Optional dependencies (uses)

This skill may delegate the `ai/` subtree check when declared in the project adapter (`.agents/skills/olko-project-architecture/project.md`):

```yaml
uses:
  - olko-ai-architecture
```

If `olko-ai-architecture` is not declared, run the built-in `ai/` checks below.

## Configuration keys

Read from `.agents/skill-config.md` first, then the project adapter:

| Key | Default | Meaning |
|-----|---------|---------|
| `projectArchitectureCommand` | — | Command to run whole-project architecture checks. |
| `appsDir` | `apps/` | Runnable applications root (web/api/mobile, etc.). |
| `servicesDir` | `services/` | Standalone deployable services root. |
| `platformDir` | `platform/` | Shared cross-cutting platform root. |
| `aiRoot` | `ai/` | AI context tree root (delegated to olko-ai-architecture). |
| `docsDir` | `docs/` | Documentation root. |
| `infrastructureDir` | `infrastructure/` | Infrastructure definitions root. |
| `testsDir` | `tests/` | Cross-cutting tests root. |
| `moduleLayers` | `api, application, domain, infrastructure, contracts` | DDD layers expected inside a module. |
| `workspaceRoot` | repository root | Package-manager workspace root when the repository uses workspaces. |
| `workspaceConfig` | discover from package-manager manifests | Workspace manifest/config path. |
| `workspaceGlobs` | discover from workspace config | Directories included in the package workspace. |
| `readArchitectureDocs` | `true` | Whether to read architecture docs. |

- Sections moved to [SKILL-project-rules.md](./SKILL-project-rules.md): ## Default project architecture rules

## Workflow

### Step 1 - Resolve scope
Use changed files from the caller when provided. Otherwise inspect `git status --porcelain` and `git diff --name-only HEAD`.

Discover the top-level layout by convention (`apps/`, `services/`, `platform/`, `ai/`, `docs/`, `infrastructure/`, `tests/`) unless config/docs override the directory names. When workspace manifests exist, map package roots to the runnable app or shared package they own.

### Step 2 - Load adaptation layers
Follow precedence:

```text
Configuration > Project Adapter > AGENTS.md > Marketplace Skill
```

Read:
- `.agents/skill-config.md`
- `.agents/skills/olko-project-architecture/project.md` when `projectAdapter: true`
- nearest `AGENTS.md`, `ARCHITECTURE.md` walking up from each changed file
- repo root `AGENTS.md`

Docs are the rule source of truth. If a doc conflicts with this skill, follow the doc and report the conflict.

### Step 3 - Inspect top-level separation
Check the documented top-level layout plus marketplace defaults. Common checks:
- runnable code outside `apps/`/`services/`
- shared platform code living inside an app or service
- business logic inside `docs/`, `infrastructure/`, or `tools/`
- a deployable placed under `apps/` instead of `services/` (or vice versa)
- a React Native app or native project misclassified as a service/platform surface
- workspace packages outside documented workspace globs, duplicate app/package ownership, or app-specific scripts/config owned by the wrong root

### Step 4 - Inspect DDD layering and dependency direction
For each changed module, check:
- missing expected layers (`api`/`application`/`domain`/`infrastructure`/`contracts`)
- `domain`/`contracts` importing `infrastructure`/`api`
- `api` calling `infrastructure` directly, bypassing `application`
- infrastructure concerns inside `domain`
- a module importing another module's internals instead of its `contracts`
- a service depending on another service's internals
- `platform/*` depending on a specific app/service
- cycles between modules, services, or layers
- workspace package imports that bypass declared dependencies, import another app's internals, or create package cycles
- duplicate React/React Native or native module instances within one runnable app
- Metro, codegen, Gradle, CocoaPods, or autolinking resolving a different package/root than the package manager intended
- shared mobile packages that Metro cannot see or native build/autolinking cannot consume

Use import/dependency inspection where practical. Avoid brittle text-only checks.

### Step 5 - Inspect cross-surface communication and shared code
- cross-module/cross-service calls bypassing `platform/contracts` / `platform/messaging`
- duplicated contract or utility definitions across surfaces
- a module reimplementing platform transport

### Step 6 - Delegate the ai/ subtree
If `olko-ai-architecture` is declared in `uses`, delegate all `ai/` checks to it and follow its result. Otherwise run the built-in `ai/` checks above against the `ai/` subtree.

### Step 7 - Run architecture command when configured
If `projectArchitectureCommand` exists, run it from the repo root or documented working directory.

If no command exists, do not invent one. Continue with structure-based inspection.

### Step 8 - Report result
If violations exist:

```text
Project architecture violations:
  1. <file-or-dir>:<line> - <rule broken> (source: <doc>:<line-or-section>)
```

If command checks fail, include the failing command and the smallest useful error snippet.

If clean:

```text
No project architecture violations found.
```

## Rules
- Marketplace defaults are allowed here to avoid repeating standard monorepo/DDD conventions per project.
- Never hardcode project-specific app, service, or module names — discover them by convention or from docs.
- Prefer documented project rules over generic architecture opinions.
- Do not fix code unless the user or parent workflow asks for fixes.
- Keep output short and actionable.
