/** The parts a long question is shown in: the ask, the context line above it, and the report behind a disclosure. */
export interface QuestionParts {
  /** The line the person has to answer, when the text ends with one. */
  ask: string;
  /** The first paragraph, when it is short enough to read as the reason for the ask. */
  context: string | null;
  /** The agent report between the context and the ask; null when the question is one short text. */
  details: string | null;
}

const ASK_MAX_CHARS = 300;
const CONTEXT_MAX_CHARS = 400;

function looksLikeAsk(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.length <= ASK_MAX_CHARS && trimmed.endsWith("?");
}

/**
 * Splits the text of a question the way a person reads it: the last line is the ask, the first paragraph
 * says why it is asked, and the rest is the report the agent wrote. A short question stays whole.
 */
export function splitQuestion(text: string): QuestionParts {
  const normalized = text.replace(/\r\n/g, "\n").trimEnd();
  const lines = normalized.split("\n");
  let last = lines.length - 1;
  while (last >= 0 && lines[last]?.trim() === "") {
    last -= 1;
  }
  const askLine = lines[last] ?? "";
  if (!looksLikeAsk(askLine)) {
    return { ask: normalized.trim(), context: null, details: null };
  }
  const body = lines.slice(0, last);
  let first = 0;
  while (first < body.length && body[first]?.trim() === "") {
    first += 1;
  }
  let end = first;
  while (end < body.length && body[end]?.trim() !== "") {
    end += 1;
  }
  const firstParagraphLines = body.slice(first, end);
  const firstParagraph = firstParagraphLines.join("\n").trim();
  if (firstParagraph.length === 0) {
    return { ask: askLine.trim(), context: null, details: null };
  }
  const header = (firstParagraphLines[0] ?? "").trim();
  const headerOnly = firstParagraphLines.length > 1 && header.endsWith(":");
  const contextText = headerOnly ? header : firstParagraph;
  const context = contextText.length <= CONTEXT_MAX_CHARS ? contextText : null;
  const detailsFrom = headerOnly ? first + 1 : context === null ? first : end;
  const details = body.slice(detailsFrom).join("\n").trim();
  return { ask: askLine.trim(), context, details: details.length > 0 ? details : null };
}
