# Overview

## Scope
Applies to TypeScript and Node code in Software Factory: `factory/src`, `factory/spec`, `factory/test`, `factory/host`, `factory/viewer` TypeScript modules, `factory/workflows` when TypeScript schema or engine code is involved, and root scripts when they are JavaScript/TypeScript. React components and hooks under `factory/app` additionally follow `olko-react-architecture`, `olko-react-style`, `olko-react-security`, and `olko-react-testing`.

## Source of truth
Always read the current repository files before planning or judging code:

- `factory/tsconfig.json` and, for viewer work, `factory/app/tsconfig.json` define the compiler options.
- `factory/package.json` defines the Node engine, package manager version, exact dependencies, typecheck, test, integration, smoke, contract, and build commands.
- Existing modules and tests define local naming, error, validation, and fixture patterns.
- `AGENTS.md` and any scoped `AGENTS.md` define repository workflow rules; they win over inferred conventions.

The Software Factory backend currently runs TypeScript directly in Node with no emit for `factory/src` and `factory/test`; `pnpm build` rebuilds the viewer and the bundle output. Confirm this in `factory/package.json` when working rather than assuming it from this skill.

## Core rules
- Keep the repository compiler options intact: strict checking, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, and explicit TypeScript import extensions.
- Write only erasable TypeScript syntax that Node can strip: no runtime `enum`, no runtime `namespace`, no constructor parameter properties, no `import =`/`export =`, no legacy decorators.
- Use ESM and `import type` for type-only imports; relative imports carry `.ts`; Node built-ins use the `node:` prefix.
- Validate external input at boundaries with existing schema tools (`zod` or `ajv` as the module already uses) and derive or bind static types to the schema.
- Prefer discriminated unions, `unknown` plus narrowing, and exhaustive `never` checks over `any`, unchecked casts, or non-null assertions.
- Use `node:test` and `node:assert/strict` for backend tests, following the existing isolated-home and fixture patterns; keep offline tests offline.
- Reuse existing types, helpers, tests, and fixtures before adding new ones; apply `olko-design-rules` at plan and code time.
- No shadow mode, default-off replacement path, or dual implementation: replace the old path in the same change and roll back with `git revert`.
- Plans must name concrete files, types, functions, contracts, error paths, tests, and commands. Do not prescribe speculative abstractions or generic placeholders.
