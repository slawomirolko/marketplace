import { Fragment } from "react";
import type { ReactNode } from "react";

/**
 * The Markdown a model writes in a question or a report, rendered as React elements: headings, paragraphs,
 * bullet and numbered lists (nested), fenced code, tables, quotes, rules, bold, italic, strikethrough, inline
 * code and http(s) links. It never interprets raw HTML, so text from a run cannot inject markup.
 */

interface ListItem {
  text: string;
  children: Block[];
}

type Block =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; lang: string; lines: string[] }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "rule" };

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s{0,3}```\s*([\w+-]*)\s*$/;
const FENCE_END = /^\s{0,3}```\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

function indentOf(line: string): number {
  return line.replace(/\t/g, "    ").match(/^\s*/)?.[0].length ?? 0;
}

function orderedMarker(marker: string): boolean {
  return /^\d/.test(marker);
}

interface InlinePattern {
  pattern: RegExp;
  render: (match: RegExpExecArray, key: string) => ReactNode;
}

/** The inline forms, tried left to right at the first position they match. Code wins over every other form. */
const INLINE: InlinePattern[] = [
  {
    pattern: /`([^`]+)`/,
    render: (match, key) => <code key={key}>{match[1]}</code>,
  },
  {
    pattern: /\*\*(?!\s)(.+?)(?<!\s)\*\*/,
    render: (match, key) => <strong key={key}>{inline(match[1] ?? "", key)}</strong>,
  },
  {
    pattern: /~~(?!\s)(.+?)(?<!\s)~~/,
    render: (match, key) => <del key={key}>{inline(match[1] ?? "", key)}</del>,
  },
  {
    pattern: /(?<![\w*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\w*])/,
    render: (match, key) => <em key={key}>{inline(match[1] ?? "", key)}</em>,
  },
  {
    pattern: /(?<![\w_])_(?!\s)([^_]+?)(?<!\s)_(?![\w_])/,
    render: (match, key) => <em key={key}>{inline(match[1] ?? "", key)}</em>,
  },
  {
    pattern: /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/,
    render: (match, key) => (
      <a key={key} href={match[2]} target="_blank" rel="noreferrer noopener">
        {inline(match[1] ?? "", key)}
      </a>
    ),
  },
];

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let rest = text;
  let count = 0;
  while (rest) {
    let best: { match: RegExpExecArray; form: InlinePattern } | null = null;
    for (const form of INLINE) {
      const match = form.pattern.exec(rest);
      if (match && (!best || match.index < best.match.index)) {
        best = { match, form };
      }
    }
    if (!best) {
      nodes.push(rest);
      break;
    }
    if (best.match.index > 0) {
      nodes.push(rest.slice(0, best.match.index));
    }
    nodes.push(best.form.render(best.match, `${keyPrefix}-${count++}`));
    rest = rest.slice(best.match.index + best.match[0].length);
  }
  return nodes;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    !line.trim() ||
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    ITEM.test(line) ||
    (/^\s*\|/.test(line) && next !== undefined && isTableSeparator(next))
  );
}

/** A list at one indentation: its items, each with the deeper blocks that belong to it, and where the list ends. */
function parseList(lines: string[], start: number, indent: number, ordered: boolean): { items: ListItem[]; next: number } {
  const items: ListItem[] = [];
  let i = start;
  while (i < lines.length) {
    const match = ITEM.exec(lines[i] ?? "");
    if (!match) break;
    const itemIndent = indentOf(match[1] ?? "");
    if (itemIndent !== indent || orderedMarker(match[2] ?? "") !== ordered) break;
    const item: ListItem = { text: match[3] ?? "", children: [] };
    items.push(item);
    i += 1;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (!line.trim()) break;
      const nested = ITEM.exec(line);
      const lineIndent = indentOf(line);
      if (nested && lineIndent > indent) {
        const child = parseList(lines, i, lineIndent, orderedMarker(nested[2] ?? ""));
        item.children.push({ kind: "list", ordered: orderedMarker(nested[2] ?? ""), items: child.items });
        i = child.next;
        continue;
      }
      if (!nested && lineIndent > indent) {
        item.text = `${item.text} ${line.trim()}`;
        i += 1;
        continue;
      }
      break;
    }
  }
  return { items, next: i };
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_END.test(lines[i] ?? "")) {
        body.push(lines[i] ?? "");
        i += 1;
      }
      i += 1;
      blocks.push({ kind: "code", lang: fence[1] ?? "", lines: body });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: (heading[1] ?? "#").length, text: heading[2] ?? "" });
      i += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const quote = QUOTE.exec(lines[i] ?? "");
        if (!quote) break;
        quoted.push(quote[1] ?? "");
        i += 1;
      }
      blocks.push({ kind: "quote", blocks: parseBlocks(quoted) });
      continue;
    }
    if (/^\s*\|/.test(line) && isTableSeparator(lines[i + 1] ?? "")) {
      const header = tableCells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i] ?? "")) {
        rows.push(tableCells(lines[i] ?? ""));
        i += 1;
      }
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = orderedMarker(item[2] ?? "");
      const list = parseList(lines, i, indentOf(item[1] ?? ""), ordered);
      blocks.push({ kind: "list", ordered, items: list.items });
      i = list.next;
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && !startsBlock(lines[i] ?? "", lines[i + 1])) {
      paragraph.push(lines[i] ?? "");
      i += 1;
    }
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", lines: paragraph });
    } else {
      i += 1;
    }
  }
  return blocks;
}

function renderBlocks(blocks: Block[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (block.kind) {
      case "paragraph":
        return (
          <p key={key}>
            {block.lines.map((line, lineIndex) => (
              <Fragment key={`${key}-${lineIndex}`}>
                {lineIndex > 0 && <br />}
                {inline(line, `${key}-${lineIndex}`)}
              </Fragment>
            ))}
          </p>
        );
      case "heading":
        return (
          <p key={key} className={`md-heading md-h${block.level}`} role="heading" aria-level={Math.min(block.level + 2, 6)}>
            {inline(block.text, key)}
          </p>
        );
      case "code":
        return (
          <pre key={key} className="md-code">
            <code>{block.lines.join("\n")}</code>
          </pre>
        );
      case "list": {
        const List = block.ordered ? "ol" : "ul";
        return (
          <List key={key}>
            {block.items.map((item, itemIndex) => (
              <li key={`${key}-${itemIndex}`}>
                {inline(item.text, `${key}-${itemIndex}`)}
                {item.children.length > 0 && renderBlocks(item.children, `${key}-${itemIndex}-child`)}
              </li>
            ))}
          </List>
        );
      }
      case "quote":
        return <blockquote key={key}>{renderBlocks(block.blocks, `${key}-quote`)}</blockquote>;
      case "table":
        return (
          <table key={key}>
            <thead>
              <tr>
                {block.header.map((cell, cellIndex) => (
                  <th key={`${key}-h-${cellIndex}`}>{inline(cell, `${key}-h-${cellIndex}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${key}-r-${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td key={`${key}-r-${rowIndex}-${cellIndex}`}>{inline(cell, `${key}-r-${rowIndex}-${cellIndex}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      case "rule":
        return <hr key={key} />;
    }
  });
}

/** Markdown text laid out for a person: no raw HTML, no inline styles, links open in a new tab. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={className ? `markdown ${className}` : "markdown"}>{renderBlocks(parseBlocks(text.split(/\r?\n/)), "md")}</div>;
}
