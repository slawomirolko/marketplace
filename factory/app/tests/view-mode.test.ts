import { parseMode, queryFor } from "../src/viewer/view-mode.ts";
import type { UrlState } from "../src/viewer/view-mode.ts";

const STATE: UrlState = { mode: "runs", workflowName: "main", runId: "", runFilter: "", onlyRan: false, projectFilter: "" };

describe("view mode", () => {
  test("parses and serialises the sessions mode", () => {
    expect(parseMode(new URLSearchParams({ mode: "sessions" }))).toBe("sessions");
    expect(parseMode(new URLSearchParams({ mode: "bogus" }))).toBe("runs");

    const query = queryFor({ ...STATE, mode: "sessions" });

    expect(query.get("mode")).toBe("sessions");
    expect(parseMode(query)).toBe("sessions");
  });
});
