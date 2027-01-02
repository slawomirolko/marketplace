const HEADER = /^\*\*([^*\s][^*]*)\*\* — (\d+)\b.*$/;
const ITEM = /^(?:[-*+]|\d+[.)])\s+(\S.*)$/;
const SENTENCE_END = /[.!?]$/;

function stripInlineCode(text) {
  return text.replace(/`[^`]*`/g, "code");
}

function isOneSentence(text) {
  const plain = stripInlineCode(text).trim();
  if (!SENTENCE_END.test(plain)) return false;
  const body = plain.slice(0, -1);
  return !/[.!?](\s|$)/.test(body);
}

function readDetails(lines, start) {
  let index = start;
  while (index < lines.length && lines[index].trim() === "") index += 1;
  if (index >= lines.length || !lines[index].trim().startsWith("<details>")) return { error: "missing <details> block", next: index };
  const open = index;
  let close = -1;
  for (let cursor = open; cursor < lines.length; cursor += 1) {
    if (lines[cursor].trim().endsWith("</details>")) {
      close = cursor;
      break;
    }
  }
  if (close === -1) return { error: "unclosed <details> block", next: lines.length };
  const inner = lines.slice(open, close + 1).map((line) => line.trim()).join("\n");
  if (!/<summary>[^<]*\S[^<]*<\/summary>/.test(inner)) return { error: "<details> block has no <summary>", next: close + 1 };
  const fence = /```[^\n]*\n([\s\S]*?)\n```/.exec(inner);
  if (!fence || fence[1].trim() === "") return { error: "<details> block has no non-empty fenced code", next: close + 1 };
  return { fragment: fence[1], next: close + 1 };
}

/**
 * Validates a blocked-fragment sync report and returns its parsed blocks.
 * @param {string} text
 * @returns {{ ok: boolean, errors: string[], blocks: { artifact: string, declared: number, items: { reason: string, fragment: string }[] }[] }}
 */
export function validateBlockedReport(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const errors = [];
  const blocks = [];
  let index = 0;
  while (index < lines.length && lines[index].trim() === "") index += 1;
  if (index >= lines.length) return { ok: false, errors: ["report is empty"], blocks };
  if (!HEADER.test(lines[index])) errors.push(`line ${index + 1}: report must start with "**<artifact>** — <count>"`);

  let current;
  while (index < lines.length) {
    const line = lines[index];
    const header = HEADER.exec(line);
    if (header) {
      current = { artifact: header[1].trim(), declared: Number(header[2]), items: [] };
      blocks.push(current);
      index += 1;
      continue;
    }
    const item = ITEM.exec(line);
    if (item && current) {
      if (index > 0 && lines[index - 1].trim() !== "") errors.push(`line ${index + 1}: item must start a new paragraph`);
      const reason = item[1].trim();
      if (!isOneSentence(reason)) errors.push(`line ${index + 1}: item must be exactly one sentence`);
      const details = readDetails(lines, index + 1);
      if (details.error) errors.push(`line ${index + 1}: ${details.error}`);
      current.items.push({ reason, fragment: details.fragment ?? "" });
      index = details.next;
      continue;
    }
    if (line.trim() !== "" && current) errors.push(`line ${index + 1}: unexpected text outside an item`);
    index += 1;
  }

  for (const block of blocks) {
    if (block.declared !== block.items.length) {
      errors.push(`${block.artifact}: header count ${block.declared} does not match ${block.items.length} items`);
    }
    if (block.items.length === 0) errors.push(`${block.artifact}: block has no items`);
  }
  return { ok: errors.length === 0, errors, blocks };
}
