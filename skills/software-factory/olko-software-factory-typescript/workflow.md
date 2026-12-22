# Workflow

Use this procedure when writing a plan, implementing a scoped chunk, or reviewing a TypeScript/Node diff.

## 1. Read the actual configuration and patterns
- Read `factory/tsconfig.json` (and `factory/app/tsconfig.json` for viewer files), `factory/package.json`, the nearest `AGENTS.md`, and the files and tests adjacent to the planned change.
- Note the compiler options, Node execution mode, test runner, validation library (`zod`, `ajv`), and existing module conventions. Do not assume a version or option from memory.
- Check `git status --short` before edits and preserve unrelated changes.

## 2. Plan the TypeScript change
- Name the modules, exported types, functions, schemas, and error behavior to add or replace. Prefer extending existing modules and patterns over new abstractions.
- State how external input is validated: schema type, parse location, and failure result. Keep boundary validation at the edge closest to the input.
- State how state transitions and errors are modeled: discriminated unions, typed results, or throws consistent with the surrounding module.
- State the old path being replaced or removed; never plan shadow runs, A/B paths, or a default-off new mechanism.
- Name test files and test cases mapped to acceptance criteria, using `node:test` for backend or the React testing skill for `factory/app`. Include the exact verification commands.
- Record any generated artifact impact: `factory/dist` and `factory/app/dist` rebuild only through `pnpm build`.

## 3. Implement with erasable, strict TypeScript
- Use ESM imports with explicit `.ts` relative extensions and `node:` built-ins. Use `import type` for types and `export type` where only types are re-exported; honor `verbatimModuleSyntax`.
- Use only syntax Node can strip under `erasableSyntaxOnly`: type aliases, interfaces, unions, `as const` objects, type guards, `satisfies`, and plain classes. Replace enums with `as const` objects plus derived union types.
- Handle `undefined` from array or index access required by `noUncheckedIndexedAccess`; narrow before use and avoid `!` unless the invariant is proven locally.
- Use `override` where `noImplicitOverride` requires it; make `switch` branches exhaustive and non-falling-through.
- Prefer explicit types on exported module boundaries and let inference handle local values. Avoid `any`; use `unknown` and validate or narrow. Never add `@ts-ignore`, `@ts-expect-error`, or casts just to silence a real error.
- Parse untrusted input at boundaries with the repository schema library, derive types where practical, and return or throw a clear typed failure. Preserve error causes when wrapping errors.
- Handle promises explicitly: await or return them, do not leave floating promises, and clean up resources in `finally`.
- Match local error, logging, and serialization conventions; do not add narrating comments or dead compatibility code.

## 4. Write and update tests
- Backend tests live under `factory/test` and run with the repository's `node --test` entry; reuse the isolated-home helper and existing fixtures. Test names state behavior in English and stay free of plan or issue IDs.
- Viewer tests live under `factory/app/tests` and follow `olko-react-testing` and Vitest patterns.
- Prefer extending an existing test, parameterizing equivalent cases, or reusing a fixture before creating a new file. Add a regression test for every boundary changed.
- Offline tests must not call real models or external networks. Real-model contract, smoke, or full tests need explicit user approval.
- Run the tests after edits and report exact commands and outcomes. If implementation reveals a plan mismatch, update the plan with the reason and report the deviation; never drift silently.

## 5. Review a TypeScript diff
- Run `cd factory && pnpm typecheck` and `cd factory && pnpm test`; add `pnpm test:viewer`, `pnpm workflows:validate`, `pnpm build`, or `node --test scripts/*.test.mjs` when their paths changed.
- Check for hidden `any`, unchecked casts, `@ts-ignore`, non-null assertions, `enum` or non-erasable syntax, missing `.ts` import extensions, value imports used only as types, unhandled `undefined` indexing, floating promises, swallowed errors, unvalidated boundary input, and stale generated output.
- Confirm changed tests assert behavior without skipping, weakening assertions, or hiding failures.
- Report findings with `path:line`, rule, problem, and fix. Never call a diff verified when a required command did not run.
