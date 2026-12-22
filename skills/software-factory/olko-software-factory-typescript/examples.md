# Examples

## Discriminated union instead of enum
```ts
export const runStatus = ["queued", "running", "done", "failed"] as const;
export type RunStatus = (typeof runStatus)[number];

export type RunState =
  | { status: "queued"; createdAt: string }
  | { status: "running"; startedAt: string }
  | { status: "done"; finishedAt: string }
  | { status: "failed"; error: string };

export function isTerminal(state: RunState): boolean {
  switch (state.status) {
    case "queued":
    case "running":
      return false;
    case "done":
    case "failed":
      return true;
  }
}
```

## Type-only import and explicit extension
```ts
import type { WorkflowRun } from "../workflow.ts";
import { readFile } from "node:fs/promises";

export async function loadRun(path: string): Promise<WorkflowRun> {
  const text = await readFile(path, "utf8");
  return JSON.parse(text) as WorkflowRun;
}
```

The `JSON.parse` cast is only acceptable when the caller already validated the file through the module's schema parser; otherwise parse and validate with `zod` or `ajv` and return the validated type.

## Boundary validation with a schema
```ts
import { z } from "zod";

const runFilterSchema = z.object({
  status: z.enum(["queued", "running", "done", "failed"]).optional(),
  limit: z.number().int().positive().max(100).default(20),
});

export type RunFilter = z.infer<typeof runFilterSchema>;

export function parseRunFilter(input: unknown): RunFilter {
  return runFilterSchema.parse(input);
}
```

## Indexed access under noUncheckedIndexedAccess
```ts
export function firstRun(runs: readonly WorkflowRun[]): WorkflowRun | undefined {
  return runs[0];
}

export function requireFirstRun(runs: readonly WorkflowRun[]): WorkflowRun {
  const [first] = runs;
  if (first === undefined) {
    throw new Error("no runs available");
  }
  return first;
}
```

## Node test shape
```ts
import assert from "node:assert/strict";
import test from "node:test";
import { parseRunFilter } from "../src/run-filter.ts";

test("rejects a non-positive limit", () => {
  assert.throws(() => parseRunFilter({ limit: 0 }));
});

test("defaults the limit to twenty", () => {
  assert.deepEqual(parseRunFilter({}), { limit: 20 });
});
```

## Plan line
```markdown
- `factory/src/run-filter.ts` — export `runFilterSchema`, `RunFilter`, and `parseRunFilter`; validate route input at the boundary and return a typed error on invalid status.
- Tests: extend `factory/test/run-filter.test.ts` with invalid-status and default-limit cases before implementation.
```
