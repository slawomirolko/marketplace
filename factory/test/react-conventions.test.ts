import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const FACTORY_DIR = path.resolve(import.meta.dirname, "..");
const MARKETPLACE_DIR = path.resolve(FACTORY_DIR, "..");
const APP_SRC = path.join(FACTORY_DIR, "app", "src");

const read = (file: string): string => fs.readFileSync(file, "utf8");

const relative = (file: string): string => path.relative(FACTORY_DIR, file);

const filesUnder = (dir: string): string[] => fs.readdirSync(dir, { recursive: true })
  .filter((entry) => typeof entry === "string")
  .map((entry) => path.join(dir, entry))
  .filter((file) => fs.statSync(file).isFile())
  .sort();

const textUnder = (dir: string): string => filesUnder(dir).map(read).join("\n");

const requirePhrase = (target: string, phrase: string): void => {
  assert.ok(fs.existsSync(target), `${target} exists`);
  const text = fs.statSync(target).isDirectory() ? textUnder(target) : read(target);
  assert.ok(text.includes(phrase), `${target} contains "${phrase}"`);
};

const sourceFiles = (): string[] => filesUnder(APP_SRC)
  .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"));

const tsxFiles = (): string[] => sourceFiles().filter((file) => file.endsWith(".tsx"));

const maskSource = (source: string): string => {
  const chars = source.split("");
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index += 1) {
      if (chars[index] !== "\n") {
        chars[index] = " ";
      }
    }
  };
  let index = 0;
  while (index < chars.length) {
    const char = chars[index];
    const next = chars[index + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      const stop = end === -1 ? chars.length : end;
      blank(index, stop);
      index = stop;
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? chars.length : end + 2;
      blank(index, stop);
      index = stop;
    } else if (char === "\"" || char === "`" || (char === "'" && !(/[A-Za-z0-9]/.test(chars[index - 1] ?? "") && /[A-Za-z0-9]/.test(chars[index + 1] ?? "")))) {
      let cursor = index + 1;
      while (cursor < chars.length) {
        if (chars[cursor] === "\\") {
          cursor += 2;
          continue;
        }
        const closing = chars[cursor] === char;
        cursor += 1;
        if (closing) {
          break;
        }
      }
      blank(index, cursor);
      index = cursor;
    } else {
      index += 1;
    }
  }
  return chars.join("");
};

const isWordChar = (char: string | undefined): boolean => char !== undefined && /[A-Za-z0-9_$]/.test(char);

const skipSpace = (text: string, index: number): number => {
  let cursor = index;
  while (cursor < text.length && /\s/.test(text[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
};

const matchDelimiter = (text: string, openIndex: number, open: string, close: string): number => {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === open) {
      depth += 1;
    } else if (text[index] === close) {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return -1;
};

interface Shape {
  parameterStart: number;
  parameterEnd: number;
  bodyStart: number | null;
  bodyEnd: number | null;
}

interface Declaration extends Shape {
  name: string;
  exported: boolean;
  declarationIndex: number;
  parameterText: string;
}

const arrowIndex = (text: string, index: number): number => {
  let depth = 0;
  for (let cursor = index; cursor < text.length; cursor += 1) {
    const char = text[cursor];
    if (char === "(" || char === "[" || char === "{" || char === "<") {
      depth += 1;
    } else if (char === ")" || char === "]" || char === "}" || char === ">") {
      depth = Math.max(0, depth - 1);
    } else if (char === "=" && text[cursor + 1] === ">" && depth === 0) {
      return cursor;
    } else if ((char === ";" || char === "\n") && depth === 0) {
      return -1;
    }
  }
  return -1;
};

const bodyIndex = (text: string, index: number): number | null => {
  let cursor = skipSpace(text, index);
  if (text[cursor] === ":") {
    let depth = 0;
    for (cursor += 1; cursor < text.length; cursor += 1) {
      const char = text[cursor];
      if (char === "(" || char === "[" || char === "<") {
        depth += 1;
      } else if (char === ")" || char === "]" || char === ">") {
        depth = Math.max(0, depth - 1);
      } else if (char === "{" && depth === 0) {
        return cursor;
      } else if ((char === ";" || char === "\n") && depth === 0) {
        return null;
      }
    }
    return null;
  }
  return text[cursor] === "{" ? cursor : null;
};

const initializerIndex = (text: string, index: number): number => {
  let depth = 0;
  for (let cursor = index; cursor < text.length; cursor += 1) {
    const char = text[cursor];
    if (char === "<" || char === "(" || char === "[" || char === "{") {
      depth += 1;
    } else if (char === ">" || char === ")" || char === "]" || char === "}") {
      depth = Math.max(0, depth - 1);
    } else if (char === "=" && depth === 0 && text[cursor + 1] !== ">" && !["=", "!", "<", ">"].includes(text[cursor - 1] ?? "")) {
      return cursor + 1;
    } else if (char === ";" && depth === 0) {
      return -1;
    }
  }
  return -1;
};

const parseFunctionShape = (text: string, index: number): Shape | null => {
  let cursor = skipSpace(text, index);
  if (/[A-Za-z_$]/.test(text[cursor] ?? "")) {
    const name = /^[A-Za-z_$][\w$]*/.exec(text.slice(cursor));
    if (!name) {
      return null;
    }
    cursor = skipSpace(text, cursor + name[0].length);
  }
  if (text[cursor] === "<") {
    const close = matchDelimiter(text, cursor, "<", ">");
    if (close === -1) {
      return null;
    }
    cursor = skipSpace(text, close + 1);
  }
  if (text[cursor] !== "(") {
    return null;
  }
  const close = matchDelimiter(text, cursor, "(", ")");
  if (close === -1) {
    return null;
  }
  const body = bodyIndex(text, close + 1);
  if (body === null) {
    return null;
  }
  const bodyEnd = matchDelimiter(text, body, "{", "}");
  return { parameterStart: cursor + 1, parameterEnd: close, bodyStart: body, bodyEnd: bodyEnd === -1 ? null : bodyEnd };
};

const parseArrowShape = (text: string, index: number): Shape | null => {
  let cursor = skipSpace(text, index);
  if (text.startsWith("async", cursor) && !isWordChar(text[cursor + 5])) {
    cursor = skipSpace(text, cursor + 5);
  }
  if (text.startsWith("function", cursor) && !isWordChar(text[cursor + 8])) {
    return parseFunctionShape(text, cursor + 8);
  }
  if (text[cursor] === "<") {
    const close = matchDelimiter(text, cursor, "<", ">");
    if (close === -1) {
      return null;
    }
    cursor = skipSpace(text, close + 1);
  }
  let parameterStart: number;
  let parameterEnd: number;
  let after: number;
  if (text[cursor] === "(") {
    const close = matchDelimiter(text, cursor, "(", ")");
    if (close === -1) {
      return null;
    }
    parameterStart = cursor + 1;
    parameterEnd = close;
    after = close + 1;
  } else {
    const name = /^[A-Za-z_$][\w$]*/.exec(text.slice(cursor));
    if (!name) {
      return null;
    }
    parameterStart = cursor;
    parameterEnd = cursor + name[0].length;
    after = parameterEnd;
  }
  cursor = skipSpace(text, after);
  if (text[cursor] === ":") {
    cursor = arrowIndex(text, cursor + 1);
    if (cursor === -1) {
      return null;
    }
  }
  if (!text.startsWith("=>", cursor)) {
    return null;
  }
  const body = skipSpace(text, cursor + 2);
  if (text[body] === "{") {
    const close = matchDelimiter(text, body, "{", "}");
    return { parameterStart, parameterEnd, bodyStart: body, bodyEnd: close === -1 ? null : close };
  }
  if (text[body] === "(") {
    const close = matchDelimiter(text, body, "(", ")");
    return { parameterStart, parameterEnd, bodyStart: body, bodyEnd: close === -1 ? null : close };
  }
  return { parameterStart, parameterEnd, bodyStart: null, bodyEnd: null };
};

const declarationsIn = (masked: string): Declaration[] => {
  const declarations: Declaration[] = [];
  const functionPattern = /(?:^|\n)[ \t]*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g;
  for (const match of masked.matchAll(functionPattern)) {
    const name = match[1] ?? "";
    const start = match.index ?? 0;
    const shape = parseFunctionShape(masked, start + match[0].length);
    if (shape === null) {
      continue;
    }
    declarations.push({
      name,
      exported: /\bexport\b/.test(match[0]),
      declarationIndex: start + match[0].indexOf("function"),
      parameterText: masked.slice(shape.parameterStart, shape.parameterEnd),
      ...shape,
    });
  }
  const constPattern = /(?:^|\n)[ \t]*(?:export\s+(?:default\s+)?)?const\s+([A-Za-z_$][\w$]*)/g;
  for (const match of masked.matchAll(constPattern)) {
    const name = match[1] ?? "";
    const start = match.index ?? 0;
    const initializer = initializerIndex(masked, start + match[0].length);
    if (initializer === -1) {
      continue;
    }
    const shape = parseArrowShape(masked, initializer);
    if (shape === null) {
      continue;
    }
    declarations.push({
      name,
      exported: /\bexport\b/.test(match[0]),
      declarationIndex: start + match[0].indexOf("const"),
      parameterText: masked.slice(shape.parameterStart, shape.parameterEnd),
      ...shape,
    });
  }
  return declarations;
};

const propsAnnotation = (parameterText: string): string | null => {
  const text = parameterText.trim();
  if (text.length === 0) {
    return null;
  }
  let cursor = 0;
  if (text[0] === "{") {
    const close = matchDelimiter(text, 0, "{", "}");
    if (close === -1) {
      return null;
    }
    cursor = skipSpace(text, close + 1);
  } else {
    const name = /^[A-Za-z_$][\w$]*/.exec(text);
    if (!name) {
      return null;
    }
    cursor = skipSpace(text, name[0].length);
  }
  if (text[cursor] !== ":") {
    return null;
  }
  let depth = 0;
  for (let index = cursor + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === "<" || char === "(" || char === "[" || char === "{") {
      depth += 1;
    } else if (char === ">" || char === ")" || char === "]" || char === "}") {
      depth = Math.max(0, depth - 1);
    } else if (char === "=" && depth === 0 && text[index + 1] !== ">" && text[index - 1] !== "=" && text[index - 1] !== "!" && text[index - 1] !== "<" && text[index - 1] !== ">") {
      return text.slice(cursor + 1, index).trim();
    }
  }
  return text.slice(cursor + 1).trim();
};

const isInlinePropsType = (annotation: string): boolean => annotation.includes("{") || /^Omit\s*</.test(annotation);

const lineNumberAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;

const commentLine = /^\s*(?:\/\/|\/\*|\*)/;

const commentAbove = (file: string, source: string, declaration: Declaration): string | null => {
  const line = lineNumberAt(source, declaration.declarationIndex);
  const previous = source.split("\n")[line - 2];
  if (previous !== undefined && commentLine.test(previous)) {
    return `${relative(file)}:${line} has a comment above ${declaration.name}`;
  }
  return null;
};

const commentInside = (file: string, source: string, masked: string, declaration: Declaration): string | null => {
  if (declaration.bodyStart === null || declaration.bodyEnd === null) {
    return null;
  }
  const start = declaration.bodyStart + 1;
  const bodyLines = masked.slice(start, declaration.bodyEnd).split("\n");
  const sourceLines = source.split("\n");
  const firstLine = lineNumberAt(source, start);
  let depth = 0;
  for (let offset = 0; offset < bodyLines.length; offset += 1) {
    const line = firstLine + offset;
    if (depth === 0 && commentLine.test(sourceLines[line - 1] ?? "")) {
      return `${relative(file)}:${line} has a comment inside ${declaration.name}`;
    }
    for (const char of bodyLines[offset] ?? "") {
      if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth = Math.max(0, depth - 1);
      }
    }
  }
  return null;
};

test("every viewer component declares and exports its own props interface and no component uses an inline props type", () => {
  const violations: string[] = [];
  for (const file of tsxFiles()) {
    const source = read(file);
    const masked = maskSource(source);
    const components = declarationsIn(masked)
      .filter((declaration) => declaration.exported && /^[A-Z]/.test(declaration.name));
    for (const component of components) {
      if (!new RegExp(`export\\s+interface\\s+${component.name}Props\\b`).test(source)) {
        violations.push(`${relative(file)} exports no interface ${component.name}Props for ${component.name}`);
      }
      const annotation = propsAnnotation(component.parameterText);
      if (annotation !== null && isInlinePropsType(annotation)) {
        violations.push(`${relative(file)} declares ${component.name} with an inline props type "${annotation}"; use the exported interface ${component.name}Props`);
      }
    }
  }
  assert.equal(violations.length, 0, violations.join("\n"));
});

test("the viewer source has no function declaration", () => {
  const pattern = /(?:^|[^\w$])function\s+([A-Za-z_$][\w$]*)\s*\(/;
  const violations: string[] = [];
  for (const file of sourceFiles()) {
    const masked = maskSource(read(file));
    const match = pattern.exec(masked);
    if (match !== null) {
      violations.push(`${relative(file)}:${lineNumberAt(masked, (match.index ?? 0) + match[0].indexOf("function"))} declares function ${match[1] ?? ""}`);
    }
  }
  assert.equal(violations.length, 0, violations.join("\n"));
});

test("the viewer source writes no comment above a function or inside a component", () => {
  const violations: string[] = [];
  for (const file of sourceFiles()) {
    const source = read(file);
    const masked = maskSource(source);
    const declarations = declarationsIn(masked);
    for (const declaration of declarations) {
      const above = commentAbove(file, source, declaration);
      if (above !== null) {
        violations.push(above);
      }
    }
    for (const component of declarations.filter((declaration) => /^[A-Z]/.test(declaration.name))) {
      const inside = commentInside(file, source, masked, component);
      if (inside !== null) {
        violations.push(inside);
      }
    }
  }
  assert.equal(violations.length, 0, violations.join("\n"));
});

const CONVENTION_PHRASES = [
  "`const` arrow functions",
  "`function` declaration",
  "`Intl.DateTimeFormat`",
  "never add a date library",
];

const CONVENTION_DOCS = [
  path.join(MARKETPLACE_DIR, "AGENTS.md"),
  path.join(MARKETPLACE_DIR, "skills", "react", "olko-react-style", "workflow.md"),
];

test("the React rules and agents name the conventions", () => {
  requirePhrase(path.join(MARKETPLACE_DIR, "skills", "react", "olko-react-architecture"), "Every React component declares an exported");
  requirePhrase(path.join(MARKETPLACE_DIR, "skills", "react", "olko-react-style"), "Never write a comment above a function");
  for (const doc of CONVENTION_DOCS) {
    for (const phrase of CONVENTION_PHRASES) {
      requirePhrase(doc, phrase);
    }
  }
  requirePhrase(path.join(MARKETPLACE_DIR, "agents", "opencode", "olko-react-implementer.md"), "Cypress");
  requirePhrase(path.join(MARKETPLACE_DIR, "agents", "opencode", "olko-review-react-lens.md"), "Cypress");
});
