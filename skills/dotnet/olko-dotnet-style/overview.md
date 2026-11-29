# Olko Dotnet Style Overview

Checks .NET/C# style defaults plus project docs/adapters: method shape and naming, modern C#, performance style, EF Core style, structural rules (partial-type ban, unit-of-work and repository boundaries, DB-native idempotency, mappers, thin endpoints, instrumentation setup, smart enums, shared contracts, dedicated exceptions), build-warning hygiene, generated-file skips, and `dotnet format` defaults.

Load `workflow.md` for the ordered check procedure and the rule catalogue. Load `examples.md` for the report shape. Load `edge-cases.md` for failure handling and the strict rules.

## Configuration keys

Read from `.agents/skill-config.md` first, then the project adapter. Use these defaults only when config, adapter, or project docs do not override them.

| Key | Default | Meaning |
|-----|---------|---------|
| `projectAdapter` | `true` | Load `.agents/skills/olko-dotnet-style/project.md` when present. |
| `conventionDiscovery` | `false` | Permit repo convention discovery beyond config, the adapter, and `AGENTS.md`. |
| `dotnetStyleCommand` | `dotnet format <project>.csproj --verify-no-changes --no-restore` | Command to verify .NET style. |
| `dotnetStyleFixCommand` | `dotnet format <project>.csproj --no-restore` | Command to auto-fix .NET style. |
| `dotnetProjectRoot` | nearest `.csproj` | Override project root/project path. |
| `dotnetStyleDocs` | `AGENTS.md`, `CODING_STYLE.md`, `TESTING.md` | Convention docs read walking up from each changed file. |
| `dotnetStyleGeneratedGlobs` | `**/bin/**`, `**/obj/**`, `**/*.g.cs`, `**/*.Designer.cs`, `**/Generated/**` | Files skipped unless docs say otherwise. |
| `readArchitectureDocs` | `true` | Whether architecture docs may add style constraints. |
| `readTestingDocs` | `true` | Whether test docs may add test style constraints. |
| `resultWrapper` | `ErrorOr<T>` | Result/outcome type named by the mapping and return rules. |
| `designRulesSkill` | `olko-design-rules` | Rule-catalogue skill applied to changed lines; declared in the adapter `uses`. |

Project-specific naming rules, layer names, custom commands, and the real result wrapper belong in `.agents/skill-config.md`, `.agents/skills/olko-dotnet-style/project.md`, or `AGENTS.md`.

Repo-wide `dotnet format` noise on untouched files (e.g. `ENDOFLINE` on a CRLF repo checked out on Linux): scope with `--include` and report the scoping. Details: `edge-cases.md`.
