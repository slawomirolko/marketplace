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
const DYNAMIC_PROXY_INTERNALS_VISIBLE = /DynamicProxyGenAssembly2/;
const TEST_FILE_NAME = /Tests?\.cs$/;
const TEST_FILE_PATH = /(?:^|\/)(?:Tests|[^/]*\.Tests)\//;
const TEST_ATTRIBUTE =
  /^\s*\[(?:Fact|Theory|Test|TestCase|DataTestMethod|TestMethod|SkippableFact)\b/;
const ATTRIBUTE_LINE = /^\s*\[/;
const TEST_METHOD_DECLARATION =
  /^\s*(?:(?:public|private|protected|internal|file|static|async|virtual|override|sealed|new|unsafe|extern|partial)\s+)*[^=;{]*?\b([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/;
const TEST_NAME_SEGMENT = /^[A-Za-z][A-Za-z0-9]*$/;
const RESERVED_TEST_SUBJECTS = new Set(["Test", "Should"]);

const USING_NAMESPACE = /^\s*using\s+(?!static\b)([\w.]+)\s*;/;
const NAMESPACE_DECLARATION = /^\s*namespace\s+([\w.]+)\s*(?:;|\{)/;
const USING_LINE = /^\s*using\s/;
const NAMESPACE_LINE = /^\s*namespace\s/;
const QUALIFIED_NAME = /\b([A-Z][A-Za-z0-9_]*(?:\.[A-Z][A-Za-z0-9_]*)+)\b/g;

const ENDPOINT_TYPE = /\bRequires(?:UnreferencedCode|DynamicCode)\b/;
const AUTHORIZE_ATTRIBUTE = /\[\s*Authorize\b/;
const ENDPOINT_DATA_ACCESS =
  /\bI[A-Za-z0-9_]*(?:UnitOfWork|Repository|DbContext)\b|\b\w*DbContext\b/;
const ENDPOINT_DEPENDENCY =
  /\b(I[A-Za-z0-9_]*(?:Service|Reader|Engine|Calculator|Resolver))\b/g;
const READ_SERVICE_INTERFACE = /^I\w+ReadService$/;
const ENDPOINT_DEFAULTING = /\?\?(?!\s*throw\b)/;
const ENDPOINT_CLAMP = /\bMath\.(?:Min|Max|Clamp)\s*\(/;
const ENDPOINT_LINQ =
  /\.(?:Where|Take|Skip|Select|OrderBy|OrderByDescending|GroupBy|ToList|ToArray|Any|Count)\s*\(/;
const ENDPOINT_CONDITION = /\bif\s*\(|\bswitch\s*[({]|(?:^|[}\s])else\b/;
const ENDPOINT_LOOP = /\b(?:for|foreach|while)\s*\(/;
const ENDPOINT_DTO_CONSTRUCTION = /\bnew\s+(?:\w*(?:Dto|Response)\b|\{)/;
const ENDPOINT_TERNARY = /\s\?\s[^?]/;

const SHORTCUT_NAMES = /\b(?:q|topK|topN|topk|topn)\b/;
const SHORTCUT_UPPER = /\b(?:TopK|TopN)\b/;
const SHORTCUT_DECLARATION =
  /\b(?:var|int|long|short|byte|double|float|decimal|bool|string|char|Guid|DateTime|DateTimeOffset|TimeSpan|CancellationToken|object)\??\s+([A-Za-z])\b/;
const SHORTCUT_LAMBDA = /(?:^|[^\w])([A-Za-z])\s*=>/;
const SHORTCUT_PAREN_LAMBDA = /\(([^)]*)\)\s*=>/;
const LOOP_COUNTERS = new Set(["i", "j"]);

const MAPPER_LOGIC = [
  /\bDateTime\.(?:UtcNow|Now)\b/,
  /\bDateTimeOffset\.(?:UtcNow|Now)\b/,
  /\bTimeProvider\b/,
  /\bMath\./,
  /\b\w+(?:Resolver|Service|Calculator|Engine|Provider)\.\w+/,
  /\?\?/,
  /\bif\s*\(/,
  /\belse\b/,
  /\bswitch\s*[({]/,
  /\b(?:for|foreach|while)\s*\(/,
  /\s\?\s[^?]/,
];
const MAPPER_HELPER =
  /^(?:private|internal|protected|public)\s+(?:static\s+)?[\w<>?,\[\]\s.]+\s+\w+\s*(?:<[^>]+>)?\s*\(/;
const ASYNC_DECLARATION =
  /^\s*((?:(?:public|private|protected|internal|static|async|virtual|override|sealed|new|partial|extern)\s+)*)([A-Za-z_][\w<>?,\[\]\s.]*?)\s+([A-Za-z_]\w*)\s*(?:<[^>]+>)?\s*\(/;
const ASYNC_RETURN_TYPE =
  /^(?:(?:System\.Threading\.Tasks\.)?(?:Task|ValueTask)(?:<[\s\S]*>)?|(?:System\.Collections\.Generic\.)?IAsync(?:Enumerable|Enumerator)(?:<[\s\S]*>)?)$/;
const CANCELLATION_PARAMETER = /\bCancellationToken\s+([A-Za-z_]\w*)/g;
const DTO_PROPERTY =
  /^\s*public\s+(?!static\b|const\b)(?:[\w<>?,\[\]\s.]+?)\s+\w+\s*\{\s*get\s*;/;

function isEndpointFile(normalized, fileName) {
  return /Endpoints?\.cs$/i.test(fileName) || /\/Endpoints\//i.test(normalized);
}

function isMapperFile(fileName) {
  return /Mapper\.cs$/i.test(fileName);
}

function isDtoFile(fileName) {
  return /(?:Dto|Response)\.cs$/i.test(fileName);
}

function isTestFile(normalizedPath, fileName, explicitTest) {
  return (
    explicitTest === true ||
    TEST_FILE_NAME.test(fileName) ||
    TEST_FILE_PATH.test(normalizedPath)
  );
}

function testNameProblem(name) {
  const parts = name.split("_");
  const shape =
    "MethodUnderTest_Scenario_ExpectedResult: exactly three non-empty underscore-separated segments with a PascalCase first segment (the real production member, never Test or Should)";
  if (parts.length !== 3 || parts.some((part) => !TEST_NAME_SEGMENT.test(part))) {
    return `test name ${name} is not ${shape}`;
  }
  if (!/^[A-Z]/.test(parts[0]) || RESERVED_TEST_SUBJECTS.has(parts[0])) {
    return `test name ${name} is not ${shape}`;
  }
  return null;
}

function collectNamespaceScope(lines) {
  const imported = new Set();
  let enclosing = null;
  for (const line of lines) {
    const usingMatch = USING_NAMESPACE.exec(line);
    if (usingMatch) {
      imported.add(usingMatch[1]);
      continue;
    }
    const namespaceMatch = NAMESPACE_DECLARATION.exec(line);
    if (namespaceMatch && enclosing === null) {
      enclosing = namespaceMatch[1];
    }
  }
  return { imported, enclosing };
}

function stripStringLiterals(line) {
  return line.replace(/"(?:[^"\\]|\\.)*"/g, "");
}

function shortenedQualifiedName(qualified, scope) {
  const segments = qualified.split(".");
  for (let length = segments.length - 1; length > 0; length--) {
    const prefix = segments.slice(0, length).join(".");
    const remainder = segments.slice(length);
    if (prefix === scope.enclosing) {
      return remainder.join(".");
    }
    if (!scope.imported.has(prefix)) {
      continue;
    }
    return remainder.length === 1 ? remainder[0] : null;
  }
  return null;
}

function collectMethodDeclarations(lines) {
  const methods = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (
      /^\s*(?:\/\/|#|using\s|namespace\s|return\b|throw\b|await\b|var\b|if\b|for\b|foreach\b|while\b|switch\b|catch\b)/.test(
        line,
      )
    ) {
      continue;
    }
    if (TYPE_DECL.test(line)) {
      continue;
    }
    const match = ASYNC_DECLARATION.exec(line);
    if (!match) {
      continue;
    }
    const signatureLines = [line];
    let cursor = index;
    while (
      cursor + 1 < lines.length &&
      !/\{|=>|;/.test(signatureLines.join("\n"))
    ) {
      cursor += 1;
      signatureLines.push(lines[cursor]);
    }
    const signature = signatureLines.join("\n");
    if (!/\{|=>/.test(signature)) {
      continue;
    }
    const bodyStart = cursor;
    const bodyLines = [];
    const signaturePart = signature;
    const braceIndex = signaturePart.search(/\{|=>/);
    const bodySeed = signaturePart.slice(braceIndex);
    if (bodySeed.startsWith("=>")) {
      bodyLines.push(bodySeed);
      let bodyCursor = bodyStart;
      while (
        !/;\s*$/.test(bodyLines[bodyLines.length - 1]) &&
        bodyCursor + 1 < lines.length
      ) {
        bodyCursor += 1;
        bodyLines.push(lines[bodyCursor]);
      }
    } else {
      bodyLines.push(bodySeed);
      let depth =
        (bodySeed.match(/\{/g)?.length ?? 0) -
        (bodySeed.match(/\}/g)?.length ?? 0);
      let bodyCursor = bodyStart;
      while (depth > 0 && bodyCursor + 1 < lines.length) {
        bodyCursor += 1;
        const next = lines[bodyCursor];
        bodyLines.push(next);
        depth +=
          (next.match(/\{/g)?.length ?? 0) - (next.match(/\}/g)?.length ?? 0);
      }
    }
    methods.push({
      line: index + 1,
      returnType: match[2].trim(),
      name: match[3],
      signature,
      body: bodyLines.join("\n"),
    });
  }
  return methods;
}

function hasSingleLetterIdentifier(line) {
  const declaration = SHORTCUT_DECLARATION.exec(line);
  if (declaration && !LOOP_COUNTERS.has(declaration[1]) && declaration[1] !== "_") {
    return declaration[1];
  }
  const lambda = SHORTCUT_LAMBDA.exec(line);
  if (lambda && !LOOP_COUNTERS.has(lambda[1]) && lambda[1] !== "_") {
    return lambda[1];
  }
  const parenLambda = SHORTCUT_PAREN_LAMBDA.exec(line);
  if (parenLambda) {
    for (const parameter of parenLambda[1].split(",")) {
      const name = parameter.trim().split(/\s+/).pop();
      if (/^[A-Za-z]$/.test(name) && !LOOP_COUNTERS.has(name) && name !== "_") {
        return name;
      }
    }
  }
  return null;
}

export function validateDotnetSource(source, context) {
  const violations = [];
  const lines = source.split(/\r?\n/);
  const normalizedPath = (context.file ?? "").replace(/\\/g, "/");
  const fileName = normalizedPath.split("/").pop() ?? "";
  const testFile = isTestFile(normalizedPath, fileName, context.isTest);
  const settingsType = SETTINGS_TYPE.test(fileName);
  const endpointFile = isEndpointFile(normalizedPath, fileName);
  const mapperFile = isMapperFile(fileName);
  const dtoFile = isDtoFile(fileName);
  const namespaceScope = collectNamespaceScope(lines);
  let typeCount = 0;
  let firstTypeLine = 0;
  let typeName = "";
  let dtoPropertyCount = 0;
  let braceDepth = 0;
  let typeAccess = null;
  let extensionDepth = null;
  let extensionOpening = false;
  let expectedTypeIndent = 0;
  let pendingTestAttribute = false;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const lineNumber = index + 1;
    const declIndent = (line.match(/^\s*/) ?? [""])[0].length;

    if (
      /^\s*namespace\s+[\w.]+\s*$/.test(line.trim()) ||
      /^\s*namespace\s+[\w.]+\s*\{/.test(line)
    ) {
      expectedTypeIndent = 4;
    }

    if (TYPE_DECL.test(line) && declIndent === expectedTypeIndent && typeAccess === null) {
      const access = TYPE_ACCESS.exec(line.trimStart());
      typeAccess = access ? access[1] : "internal";
      const nameMatch = /\b(?:class|record|interface|struct|enum)\s+(\w+)/.exec(line);
      typeName = nameMatch ? nameMatch[1] : "";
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

    if (COMMENT.test(line) && !(testFile && AAA_MARKER.test(line))) {
      violations.push({
        rule: "comment",
        line: lineNumber,
        detail:
          "comments and XML docs are forbidden; only the AAA markers in tests, each on its own line and in order - // Arrange, // Act, // Assert, or one line joining ADJACENT markers with & (// Arrange & Act, // Act & Assert, // Arrange & Act & Assert; // Arrange & Assert and reordered forms are violations)",
      });
    }

    if (DYNAMIC_PROXY_INTERNALS_VISIBLE.test(line)) {
      violations.push({
        rule: "dynamic-proxy-internals-visible-to",
        line: lineNumber,
        detail:
          "DynamicProxyGenAssembly2 in InternalsVisibleTo is forbidden; expose internals only to the real test project and use FakeLogger<T>/NullLogger<T> instead of Substitute.For<ILogger<InternalType>>()",
      });
    }

    if (testFile && TEST_ATTRIBUTE.test(line)) {
      pendingTestAttribute = true;
    } else if (testFile && pendingTestAttribute && !ATTRIBUTE_LINE.test(line)) {
      const methodMatch = TEST_METHOD_DECLARATION.exec(line);
      if (methodMatch) {
        pendingTestAttribute = false;
        const problem = testNameProblem(methodMatch[1]);
        if (problem) {
          violations.push({
            rule: "test-name-shape",
            line: lineNumber,
            detail: `${problem}; convert snake_case names such as Start_copies_revisions_onto_started_message to Start_revisionsPresent_copiesRevisionsOntoStartedMessage`,
          });
        }
      }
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

    if (ENDPOINT_TYPE.test(line)) {
      violations.push({
        rule: "trim-attribute",
        line: lineNumber,
        detail:
          "RequiresUnreferencedCode/RequiresDynamicCode attribute; remove it and use typed results with the Request Delegate Generator plus a source-generated JsonSerializerContext",
      });
    }

    if (endpointFile && AUTHORIZE_ATTRIBUTE.test(line)) {
      violations.push({
        rule: "endpoint-authorize-attribute",
        line: lineNumber,
        detail:
          "per-endpoint [Authorize] attribute; unify authorization once on the endpoint group with RequireAuthorization",
      });
    }

    if (endpointFile && ENDPOINT_DATA_ACCESS.test(line)) {
      violations.push({
        rule: "endpoint-data-access",
        line: lineNumber,
        detail:
          "repository or unit-of-work access in an endpoint; load data through an I<Thing>ReadService in the Application layer",
      });
    }

    if (endpointFile) {
      for (const dependency of line.matchAll(ENDPOINT_DEPENDENCY)) {
        if (!READ_SERVICE_INTERFACE.test(dependency[1])) {
          violations.push({
            rule: "endpoint-dependency",
            line: lineNumber,
            detail: `endpoint depends on ${dependency[1]}; endpoints call an I<Thing>ReadService that owns loading and business logic`,
          });
          break;
        }
      }
    }

    if (endpointFile && ENDPOINT_DEFAULTING.test(line)) {
      violations.push({
        rule: "endpoint-defaulting",
        line: lineNumber,
        detail:
          "default value in an endpoint; defaults belong in the Application read service",
      });
    }

    if (endpointFile && ENDPOINT_CLAMP.test(line)) {
      violations.push({
        rule: "endpoint-clamp",
        line: lineNumber,
        detail:
          "clamp in an endpoint; limits and bounds belong in the Application read service",
      });
    }

    if (endpointFile && ENDPOINT_LINQ.test(line)) {
      violations.push({
        rule: "endpoint-linq-composition",
        line: lineNumber,
        detail:
          "LINQ composition in an endpoint; filtering, ordering and projection belong in the Application read service or mapper",
      });
    }

    if (endpointFile && ENDPOINT_LOOP.test(line)) {
      violations.push({
        rule: "endpoint-loop",
        line: lineNumber,
        detail:
          "loop in an endpoint; loading and iteration belong in the Application read service",
      });
    }

    if (endpointFile && (ENDPOINT_CONDITION.test(line) || ENDPOINT_TERNARY.test(line))) {
      violations.push({
        rule: "endpoint-condition-ladder",
        line: lineNumber,
        detail:
          "conditional or branch in an endpoint; validation and selection belong in the Application read service and the Result returned to the endpoint",
      });
    }

    if (endpointFile && ENDPOINT_DTO_CONSTRUCTION.test(line)) {
      violations.push({
        rule: "endpoint-dto-construction",
        line: lineNumber,
        detail: "DTO construction in an endpoint; map through the domain mapper extension block",
      });
    }

    if (SHORTCUT_NAMES.test(line)) {
      violations.push({
        rule: "shortcut-identifier",
        line: lineNumber,
        detail:
          "shortcut identifier or query name (`q`, `topK`, `topN`); use full names such as `query` and `limit`",
      });
    } else if (SHORTCUT_UPPER.test(line)) {
      violations.push({
        rule: "shortcut-identifier",
        line: lineNumber,
        detail:
          "shortcut identifier (`TopK`, `TopN`); use a full name such as `Limit`",
      });
    } else {
      const singleLetter = hasSingleLetterIdentifier(line);
      if (singleLetter) {
        violations.push({
          rule: "shortcut-identifier",
          line: lineNumber,
          detail: `single-letter identifier \`${singleLetter}\`; use a descriptive name (only loop counters i and j are allowed)`,
        });
      }
    }

    if (!USING_LINE.test(line) && !NAMESPACE_LINE.test(line) && !COMMENT.test(line)) {
      for (const match of stripStringLiterals(line).matchAll(QUALIFIED_NAME)) {
        const shortened = shortenedQualifiedName(match[1], namespaceScope);
        if (!shortened) {
          continue;
        }
        violations.push({
          rule: "simplifiable-name",
          line: lineNumber,
          detail: `qualified name \`${match[1]}\` can be simplified to \`${shortened}\` (IDE0001 Simplify name); verify the short name resolves through the using/enclosing namespace and shorten it eagerly`,
        });
        break;
      }
    }

    if (mapperFile) {
      if (MAPPER_LOGIC.some((pattern) => pattern.test(line))) {
        violations.push({
          rule: "mapper-logic",
          line: lineNumber,
          detail:
            "logic inside a mapper; a mapper translates fields only - time, resolver/service calls, defaults, math and branching belong to the caller and arrive as mapped values",
        });
      }
      if (
        extensionDepth === null &&
        declIndent === expectedTypeIndent + 4 &&
        MAPPER_HELPER.test(line.trim())
      ) {
        violations.push({
          rule: "extension-helper-outside",
          line: lineNumber,
          detail:
            "private helper outside the extension block in a mapper; keep the conversion inside a C# 14 extension block or inline it into the extension method",
        });
      }
    }

    if (dtoFile && DTO_PROPERTY.test(line)) {
      dtoPropertyCount += 1;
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

    braceDepth +=
      (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
    if (extensionDepth !== null && braceDepth < extensionDepth) {
      extensionDepth = null;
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

  if (dtoFile && dtoPropertyCount > 10) {
    violations.push({
      rule: "dto-too-many-fields",
      line: firstTypeLine || 1,
      detail: `DTO ${typeName} declares ${dtoPropertyCount} public properties; keep at most 10 top-level fields and nest related groups into sub-DTOs`,
    });
  }

  for (const method of collectMethodDeclarations(lines)) {
    if (method.name.endsWith("Async") && !ASYNC_RETURN_TYPE.test(method.returnType)) {
      violations.push({
        rule: "async-suffix",
        line: method.line,
        detail: `method ${method.name} is not asynchronous (return type ${method.returnType}) but carries the Async suffix; remove the suffix (RCS1047 is an error)`,
      });
    }
    for (const parameter of method.signature.matchAll(CANCELLATION_PARAMETER)) {
      const parameterName = parameter[1];
      if (!new RegExp(`\\b${parameterName}\\b`).test(method.body)) {
        violations.push({
          rule: "unused-cancellation-token",
          line: method.line,
          detail: `CancellationToken parameter ${parameterName} is never used in ${method.name}; remove it from a synchronous method`,
        });
      }
    }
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
