import { splitQuestion } from "../src/question-text.ts";

const report = "I read the changed agent text and checked every plan workflow.\n\nFindings:\n\n- rule one is covered\n- rule two is covered\n\nverify | pass | 0 | 0";

describe("splitQuestion", () => {
  test("puts the ask on top, the first paragraph as the reason, and the report behind it", () => {
    const parts = splitQuestion(`agents/opencode/x.md is still open after three rounds (validation: valid: true):\n${report}\nContinue with the next source, or stop?`);

    expect(parts.ask).toBe("Continue with the next source, or stop?");
    expect(parts.context).toBe("agents/opencode/x.md is still open after three rounds (validation: valid: true):");
    expect(parts.details).toContain("Findings:");
    expect(parts.details).toContain("verify | pass | 0 | 0");
  });

  test("keeps a short question whole", () => {
    const text = "skill:sample-skill changed in a project.\nok: open a draft PR.\nno: never ask again.";
    expect(splitQuestion(text)).toEqual({ ask: text, context: null, details: null });
  });

  test("keeps a report that does not end with a question whole", () => {
    const text = `A long report.\n\n${"x".repeat(500)}\n\nNothing ends with a question.`;
    expect(splitQuestion(text)).toEqual({ ask: text, context: null, details: null });
  });

  test("keeps the first paragraph as the report when it is too long to read as the reason", () => {
    const long = "y".repeat(500);
    const parts = splitQuestion(`${long}\n\n- a finding\n\nStop?`);

    expect(parts.context).toBeNull();
    expect(parts.details).toContain(long);
    expect(parts.details).toContain("a finding");
  });
});
