import type { RunEvent } from "../types.ts";

const NODE_ENDS = new Set(["node_completed", "node_skipped", "node_failed"]);

/** The Factory step running now: the last `node_started` whose node has not ended. */
export function currentStepOf(events: RunEvent[]): string | null {
  const nodes: string[] = [];
  for (const event of events) {
    if (!event.node) {
      continue;
    }
    if (event.type === "node_started") {
      nodes.push(event.node);
    } else if (NODE_ENDS.has(event.type)) {
      const at = nodes.lastIndexOf(event.node);
      if (at >= 0) {
        nodes.splice(at, 1);
      }
    }
  }
  return nodes.at(-1) ?? null;
}
