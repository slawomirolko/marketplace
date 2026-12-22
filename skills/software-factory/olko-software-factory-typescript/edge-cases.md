# Edge cases

## Non-erasable syntax errors
`erasableSyntaxOnly` rejects runtime enums, runtime namespaces, constructor parameter properties, `import =`, `export =`, and legacy decorators because Node must be able to strip types without emitting JavaScript. Replace them with `as const` objects and union types, explicit class fields with assignment in the constructor, and standard ESM imports/exports. Never weaken the compiler option.

## Type-only import errors
`verbatimModuleSyntax` keeps import/export statements as written. Use `import type` for types and `export type` for type-only re-exports; do not rely on the compiler to erase a value import used only as a type.

## Missing file extension
Backend Node ESM with `module: nodenext` resolves relative `.ts` imports only when the extension is written. Add `.ts` to relative imports; use `node:` for built-in modules. Do not add extensionless imports or CommonJS `require`.

## Index access and optional values
With `noUncheckedIndexedAccess`, `array[0]`, `record[key]`, and similar reads may be `undefined`. Narrow with a check, use destructuring with an explicit undefined check, or return `undefined` when the API allows absence. Avoid `!` unless a local invariant proves the value exists; if the invariant is subtle, validate and throw a clear error instead.

## External input
Data from files, HTTP, MCP, workflow state, environment variables, or JSON is `unknown` until validated. Use `zod` or `ajv` consistently with the module's existing schema style, and keep the static type derived from or checked against the schema. Do not cast raw parsed JSON to a domain type without validation.

## New dependencies or conventions
Never add a new package, change the compiler configuration, or introduce a new project convention alone. Return `Blocked:` with two or three options, a short example, and a recommendation. Dependencies are pinned to exact versions when the user approves them.

## Tests and tooling
- Missing or mismatched Node version: report the actual version and the `engines`/`devEngines` requirement from `factory/package.json`; do not bypass the runtime check.
- Failing typecheck or tests: fix the implementation, not the assertion or compiler option. A skipped test is not a pass.
- Paid real-model tests: `test:contract`, `test:smoke`, `test:full` run only with explicit user consent; offline `pnpm test` must stay offline.
- Viewer files: React rules come from `olko-react-*`; this skill covers shared TypeScript strictness and test conventions for Node code, not React component design.

## Generated output
`factory/dist` and `factory/app/dist` are committed build outputs produced by `pnpm build` (viewer build plus bundle). Never hand-edit them. When source changes affect them, rebuild, verify the diff, and commit the regenerated files with the feature. If the build command is unavailable, report the blocker instead of leaving stale output.

## Workflow and schema changes
When a feature changes workflow YAML or its schema, load `olko-factory-workflow-yaml` and run `cd factory && pnpm workflows:validate`. Never invent engine operations, parser fields, or state references; validate the state contract and workflow before reporting success.
