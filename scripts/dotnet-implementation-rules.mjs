const AAA_MARKER =
  /^\s*\/\/\s*(?:Arrange(?:\s*&\s*Act(?:\s*&\s*Assert)?)?|Act(?:\s*&\s*Assert)?|Assert)\s*$/;
const COMMENT = /^\s*\/\//;
const WHILE_TRUE = /\bwhile\s*\(\s*true\s*\)/;
const CLASSIC_EXTENSION =
  /\bstatic\b[^;{}]*\bthis\s+[A-Za-z_][\w<>.?\[\],\n ]*\s+[A-Za-z_]\w*\s*[,)]/;
const TYPE_DECL =
  /^\s*(?:(?:public|internal|private|protected|file|sealed|static|abstract|partial|readonly|unsafe|new)\s+)*(?:class|record|interface|struct|enum)\s+\w/;
const SETTINGS_TYPE = /Settings\.cs$/;
const SETTINGS_PROPERTY = /\{\s*get\s*;\s*(?:init|set)\s*;\s*\}\s*=\s*(.+?);\s*$/;
const SETTINGS_UNSET_VALUE = /^(?:string\.Empty|\[\]|new\(\)|Array\.Empty<.+>\(\))$/;
const EXTENSION_START = /^\s*extension\s*\(/;
const PUBLIC_MEMBER = /^\s+public\s/;
const TYPE_ACCESS = /^(public|internal|private|file)\b/;

export function validateDotnetSource(source, context) {
  const violations = [];
  const lines = source.split(/\r?\n/);
  const settingsType = SETTINGS_TYPE.test((context.file ?? "").split(/[\\/]/).pop());
  let typeCount = 0;
  let firstTypeLine = 0;
  let braceDepth = 0;
  let typeAccess = null;
  let extensionDepth = null;
  let extensionOpening = false;
  let expectedTypeIndent = 0;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const lineNumber = index + 1;

    if (
      /^\s*namespace\s+[\w.]+\s*$/.test(line.trim()) ||
      /^\s*namespace\s+[\w.]+\s*\{/.test(line)
    ) {
      expectedTypeIndent = 4;
    }

    const declIndent = (line.match(/^\s*/) ?? [""])[0].length;

    if (TYPE_DECL.test(line) && declIndent === expectedTypeIndent && typeAccess === null) {
      const access = TYPE_ACCESS.exec(line.trimStart());
      typeAccess = access ? access[1] : "internal";
    }

    if (EXTENSION_START.test(line) && typeAccess !== null && typeAccess !== "public") {
      extensionOpening = true;
    }

    if (extensionOpening && line.includes("{")) {
      extensionDepth = braceDepth + 1;
      extensionOpening = false;
    }

    if (extensionDepth !== null && braceDepth === extensionDepth && PUBLIC_MEMBER.test(line)) {
      violations.push({
        rule: "extension-visibility",
        line: lineNumber,
        detail:
          "public member inside an extension block of a non-public type; the type caps it - use internal when another file reads it, private when only the declaring file does",
      });
    }

    braceDepth +=
      (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
    if (extensionDepth !== null && braceDepth < extensionDepth) {
      extensionDepth = null;
    }

    if (COMMENT.test(line) && !(context.isTest && AAA_MARKER.test(line))) {
      violations.push({
        rule: "comment",
        line: lineNumber,
        detail:
          "comments and XML docs are forbidden; only the AAA markers in tests, each on its own line and in order - // Arrange, // Act, // Assert, or one line joining ADJACENT markers with & (// Arrange & Act, // Act & Assert, // Arrange & Act & Assert; // Arrange & Assert and reordered forms are violations)",
      });
    }

    if (WHILE_TRUE.test(line)) {
      violations.push({
        rule: "unbounded-loop",
        line: lineNumber,
        detail: "while (true) has no provable termination; use a bounded for loop",
      });
    }

    if (CLASSIC_EXTENSION.test(line)) {
      violations.push({
        rule: "classic-extension-method",
        line: lineNumber,
        detail:
          "classic `this` extension method; use a C# 14 extension block: extension(Type value) { ... }",
      });
    }

    const settingsInitializer = SETTINGS_PROPERTY.exec(line);
    if (
      settingsType &&
      settingsInitializer &&
      !SETTINGS_UNSET_VALUE.test(settingsInitializer[1].trim())
    ) {
      violations.push({
        rule: "settings-default-value",
        line: lineNumber,
        detail:
          "default value in a settings type; keep defaults in appsettings*.json and leave the property unset",
      });
    }

    if (!TYPE_DECL.test(line)) {
      continue;
    }

    if (declIndent !== expectedTypeIndent) {
      violations.push({
        rule: "nested-type",
        line: lineNumber,
        detail: "nested type declaration; one type per file, no exceptions",
      });
      continue;
    }

    typeCount++;
    if (typeCount === 1) {
      firstTypeLine = lineNumber;
      continue;
    }

    violations.push({
      rule: "multiple-types",
      line: lineNumber,
      detail: `second top-level type in ${context.file} (first at line ${firstTypeLine})`,
    });
  }

  const reportedLines = new Set(
    violations.filter((v) => v.rule === "classic-extension-method").map((v) => v.line),
  );
  const multiline = new RegExp(CLASSIC_EXTENSION.source, "g");
  for (const match of source.matchAll(multiline)) {
    const line = source.slice(0, match.index).split(/\r?\n/).length;
    if (reportedLines.has(line)) {
      continue;
    }
    violations.push({
      rule: "classic-extension-method",
      line: line,
      detail:
        "classic `this` extension method; use a C# 14 extension block: extension(Type value) { ... }",
    });
  }

  return violations;
}

const invokedDirectly =
  process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (invokedDirectly) {
  const { readFileSync } = await import("node:fs");
  const [file, ...flags] = process.argv.slice(2);
  if (!file) {
    console.error("usage: node dotnet-implementation-rules.mjs <source-file> [--test]");
    process.exit(2);
  }

  const violations = validateDotnetSource(readFileSync(file, "utf8"), {
    file,
    isTest: flags.includes("--test"),
  });

  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(`${file}:${violation.line}: ${violation.rule}: ${violation.detail}`);
    }
    process.exit(1);
  }

  console.log(`PASS ${file}`);
}
