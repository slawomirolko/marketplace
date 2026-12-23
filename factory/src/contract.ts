import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const OPERATION_CONTRACTS: Record<string, z.ZodType> = {
  "builtin.gate": z.object({ enabled: z.boolean(), required: z.boolean() }),
  "builtin.verdicts": z.object({
    attempt: z.number(),
    total: z.number(),
    passed: z.number(),
    failed: z.number(),
    all: z.boolean(),
    failures: z.array(z.object({ key: z.string(), verdict: z.string(), detail: z.string() })),
    summary: z.string(),
  }),
  "builtin.opencodeAudit": z.object({
    blocks: z.array(
      z.object({
        id: z.string(),
        file: z.string(),
        chars: z.number(),
        tokens: z.number(),
        owner: z.enum(["marketplace", "project-local"]),
        layer: z.enum(["project-rules", "skill-catalogue", "agent-prompt", "memory"]),
        agents: z.array(z.string()),
        onDemandChars: z.number(),
      }),
    ),
    findings: z.array(z.object({ rule: z.string(), file: z.string(), detail: z.string(), severity: z.string(), estTokens: z.number() })),
    total: z.number(),
    fixedTokens: z.number(),
    memoryTokens: z.number(),
    onDemandTokens: z.number(),
    unmeasured: z.array(z.string()),
  }),
  "builtin.opencodeCompare": z.object({ beforeTokens: z.number(), afterTokens: z.number(), savedTokens: z.number(), savedPercent: z.number(), improved: z.boolean() }),
  "builtin.planFiles": z.object({
    hasUi: z.boolean(),
    htmlFile: z.string(),
    hasLink: z.boolean(),
    hasArchitecture: z.boolean(),
    diagrams: z.number(),
    steps: z.number(),
    arrows: z.number(),
    zoomed: z.boolean(),
    filtered: z.boolean(),
    ok: z.boolean(),
  }),
  "list.count": z.object({ counts: z.array(z.object({ value: z.string(), count: z.number() })), total: z.number() }),
};

export function contractJson(): { operations: Record<string, unknown> } {
  const toJson = (contracts: Record<string, z.ZodType>) => Object.fromEntries(Object.entries(contracts).map(([name, schema]) => [name, z.toJSONSchema(schema, { unrepresentable: "any" })]));
  return { operations: toJson(OPERATION_CONTRACTS) };
}

function unwrap(schema: z.ZodType): z.ZodType {
  let current = schema;
  while (current instanceof z.ZodOptional || current instanceof z.ZodNullable || current instanceof z.ZodDefault) current = current.unwrap() as z.ZodType;
  return current;
}

export function missingField(schema: z.ZodType, segments: string[]): string | null {
  let current = unwrap(schema);
  for (const [index, segment] of segments.entries()) {
    if (current instanceof z.ZodObject) {
      const next = (current.shape as Record<string, z.ZodType>)[segment];
      if (!next) return segments.slice(0, index + 1).join(".");
      current = unwrap(next);
    } else if (current instanceof z.ZodArray) {
      if (segment === "length") return null;
      const element = unwrap(current.element as z.ZodType);
      if (!/^\d+$/.test(segment)) {
        const field = element instanceof z.ZodObject ? (element.shape as Record<string, z.ZodType>)[segment] : undefined;
        if (!field) return segments.slice(0, index + 1).join(".");
        current = unwrap(field);
        continue;
      }
      current = element;
    } else if (current instanceof z.ZodString) {
      return segment === "length" ? null : segments.slice(0, index + 1).join(".");
    } else if (current instanceof z.ZodBoolean || current instanceof z.ZodNumber) {
      return segments.slice(0, index + 1).join(".");
    } else {
      return null;
    }
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(contractJson(), null, 2));
}
