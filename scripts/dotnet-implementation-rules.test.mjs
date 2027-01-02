import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { validateDotnetSource } from "./dotnet-implementation-rules.mjs";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptsDir, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function countOccurrences(markdown, phrase) {
  return markdown.split(phrase).length - 1;
}

function assertContainsExactlyOnce(markdown, phrase, file) {
  assert.equal(
    countOccurrences(markdown, phrase),
    1,
    `${file} must contain exactly one occurrence of: ${phrase}`,
  );
}

const implementer = read("agents/opencode/olko-dotnet-implementer.md");
const auditor = read("agents/opencode/olko-dotnet-auditor.md");
const testRunner = read("agents/opencode/olko-dotnet-test-runner.md");
const planOrchestrator = read("agents/opencode/olko-plan-documentation-orchestrator.md");
const implementationOrchestrator = read(
  "agents/opencode/olko-implementation-orchestrator.md",
);
const styleWorkflow = read("skills/dotnet/olko-dotnet-style/workflow.md");
const testingWorkflow = read("skills/dotnet/olko-dotnet-testing/workflow.md");

test("flags XML doc comments in a production file", () => {
  const source = [
    "/// <summary>Aggregates.</summary>",
    "public sealed class Service",
    "{",
    "}",
  ].join("\n");
  assert.deepEqual(
    validateDotnetSource(source, { file: "Service.cs" }).map((v) => v.rule),
    ["comment"],
  );
});

test("flags inline line comments in a production file", () => {
  const source = ["// rationale", "public sealed class Service", "{", "}"].join("\n");
  const violations = validateDotnetSource(source, { file: "Service.cs" });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "comment");
});

test("allows only the three AAA markers in a test file", () => {
  const source = [
    "public sealed class ServiceTests",
    "{",
    "    [Fact]",
    "    public void Run_case_passes()",
    "    {",
    "        // Arrange",
    "        // Act",
    "        // Assert",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(
    validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true }),
    [],
  );
});

const acceptedMarkers = [
  "// Arrange",
  "// Act",
  "// Assert",
  "// Arrange & Act",
  "// Act & Assert",
  "// Arrange & Act & Assert",
];

for (const marker of acceptedMarkers) {
  test(`accepts the AAA marker form "${marker}"`, () => {
    const source = [
      "public sealed class ServiceTests",
      "{",
      "    [Fact]",
      "    public void All_exists_hasThreeStates()",
      "    {",
      `        ${marker}`,
      "        Service.All.Count.ShouldBe(3);",
      "    }",
      "}",
    ].join("\n");
    assert.deepEqual(
      validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true }),
      [],
    );
  });
}

const rejectedMarkers = [
  "// Arrange & Assert",
  "// Assert & Arrange",
  "// Act & Arrange & Assert",
  "// Arrange & Act & Arrange",
  "// Assert & Act",
  "// Arrange &",
  "// & Act",
  "// Arrange and Act",
  "// arrange & act & assert",
];

for (const marker of rejectedMarkers) {
  test(`flags the AAA marker form "${marker}"`, () => {
    const source = [
      "public sealed class ServiceTests",
      "{",
      "    [Fact]",
      "    public void All_exists_hasThreeStates()",
      "    {",
      `        ${marker}`,
      "        Service.All.Count.ShouldBe(3);",
      "    }",
      "}",
    ].join("\n");
    const violations = validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true });
    assert.equal(violations.length, 1);
    assert.equal(violations[0].rule, "comment");
  });
}

const combinedBodyShapes = {
  "arrange-merged-with-act": ["// Arrange & Act", "var result = Service.Create(3);", "// Assert", "result.IsError.ShouldBeFalse();"],
  "act-merged-with-assert": ["// Arrange", "var input = Service.Create(3);", "// Act & Assert", "input.Value.ShouldBe(3);"],
  "all-three-merged": ["// Arrange & Act & Assert", "Service.All.Count.ShouldBe(3);"],
};

for (const [shape, lines] of Object.entries(combinedBodyShapes)) {
  test(`accepts a test body shaped ${shape}`, () => {
    const source = [
      "public sealed class ServiceTests",
      "{",
      "    [Fact]",
      "    public void Create_validInput_returnsValue()",
      "    {",
      ...lines.map((line) => `        ${line}`),
      "    }",
      "}",
    ].join("\n");
    assert.deepEqual(
      validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true }),
      [],
    );
  });
}

test("names the adjacent-merge rule in the comment violation detail", () => {
  const source = [
    "public sealed class ServiceTests",
    "{",
    "    [Fact]",
    "    public void All_exists_hasThreeStates()",
    "    {",
    "        // Arrange & Assert",
    "        Service.All.Count.ShouldBe(3);",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true });
  assert.equal(violations.length, 1);
  assert.match(violations[0].detail, /ADJACENT/);
});

test("flags any other comment in a test file", () => {
  const source = ["public sealed class ServiceTests", "{", "    // helper", "}"].join(
    "\n",
  );
  const violations = validateDotnetSource(source, {
    file: "ServiceTests.cs",
    isTest: true,
  });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "comment");
});

test("flags a second top-level type in one file", () => {
  const source = [
    "public sealed record First(int Value);",
    "public sealed record Second(int Value);",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "Types.cs" });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "multiple-types");
  assert.equal(violations[0].line, 2);
});

test("flags a nested private helper type", () => {
  const source = [
    "public sealed class Service",
    "{",
    "    private sealed class Helper",
    "    {",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "Service.cs" });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "nested-type");
});

test("flags a nested record used as an interface result", () => {
  const source = [
    "public interface IService",
    "{",
    "    public sealed record RunResult(int Count);",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "IService.cs" });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "nested-type");
});

test("accepts a top-level type after a file-scoped namespace", () => {
  const source = [
    "namespace Acme.Application;",
    "",
    "public sealed class Service",
    "{",
    "    private void Run()",
    "    {",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "Service.cs" }), []);
});

test("accepts a top-level type inside a braced namespace block", () => {
  const source = [
    "namespace Acme.Application",
    "{",
    "    public sealed class Service",
    "    {",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "Service.cs" }), []);
});

test("flags a second top-level type inside a braced namespace block", () => {
  const source = [
    "namespace Acme.Application",
    "{",
    "    public sealed class Service",
    "    {",
    "    }",
    "",
    "    public sealed class Other",
    "    {",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "Service.cs" });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "multiple-types");
  assert.equal(violations[0].line, 7);
});

test("flags while (true) in any file", () => {
  const source = ["while (true)", "{", "    break;", "}"].join("\n");
  const violations = validateDotnetSource(source, { file: "Loop.cs" });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "unbounded-loop");
});

test("accepts a bounded for loop with a named cap", () => {
  const source = [
    "public sealed class Service",
    "{",
    "    private const int MaxPageCount = 10_000;",
    "    public void Run()",
    "    {",
    "        for (var page = 0; page < MaxPageCount; page++)",
    "        {",
    "        }",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "Service.cs" }), []);
});

test("flags a classic this-extension method", () => {
  const source = [
    "internal static class FeedbackAggregateExtensions",
    "{",
    "    public static ErrorOr<WeatherMemoryFeedback> ToWeatherMemoryFeedback(this FeedbackAggregate aggregate, DateTime evaluatedAtUtc) =>",
    "        WeatherMemoryFeedback.Create(aggregate.Commodity);",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, {
    file: "FeedbackAggregateExtensions.cs",
  });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["classic-extension-method"],
  );
  assert.equal(violations[0].line, 3);
});

test("flags a classic this-extension method split across lines", () => {
  const source = [
    "internal static class FeedbackAggregateExtensions",
    "{",
    "    public static ErrorOr<WeatherMemoryFeedback> ToWeatherMemoryFeedback(",
    "        this FeedbackAggregate aggregate,",
    "        DateTime evaluatedAtUtc)",
    "    {",
    "        return WeatherMemoryFeedback.Create(aggregate.Commodity);",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, {
    file: "FeedbackAggregateExtensions.cs",
  });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["classic-extension-method"],
  );
});

test("accepts a C# 14 extension block", () => {
  const source = [
    "internal static class FeedbackAggregateExtensions",
    "{",
    "    extension(FeedbackAggregate aggregate)",
    "    {",
    "        internal ErrorOr<WeatherMemoryFeedback> ToWeatherMemoryFeedback(DateTime evaluatedAtUtc) =>",
    "            WeatherMemoryFeedback.Create(aggregate.Commodity);",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(
    validateDotnetSource(source, { file: "FeedbackAggregateExtensions.cs" }),
    [],
  );
});

test("flags a public member inside an extension block of a non-public type", () => {
  const source = [
    "internal static class SignalIngestMapper",
    "{",
    "    extension(IngestSignalRequest request)",
    "    {",
    "        public Result<WeatherSignalMetadata?> ToWeatherSignalMetadata()",
    "        {",
    "            return WeatherSignalMetadata.Create();",
    "        }",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "SignalIngestMapper.cs" });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["extension-visibility"],
  );
  assert.equal(violations[0].line, 5);
});

test("allows a private member inside an extension block of a non-public type", () => {
  const source = [
    "internal static class SignalIngestMapper",
    "{",
    "    extension(IngestSignalRequest request)",
    "    {",
    "        private Result<WeatherSignalMetadata?> ToWeatherSignalMetadata()",
    "        {",
    "            return WeatherSignalMetadata.Create();",
    "        }",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "SignalIngestMapper.cs" }), []);
});

test("allows a public member inside an extension block of a public type", () => {
  const source = [
    "public static class FinanceApplicationExtensions",
    "{",
    "    extension(IServiceCollection services)",
    "    {",
    "        public IServiceCollection AddFinanceApplication() => services;",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "FinanceApplicationExtensions.cs" }), []);
});

test("accepts a plain static helper that is not an extension", () => {
  const source = [
    "internal static class MathHelpers",
    "{",
    "    public static int Add(int left, int right) => left + right;",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "MathHelpers.cs" }), []);
});

test("flags an explicit default value on a settings property", () => {
  const source = [
    "public sealed class SomeSettings",
    "{",
    "    public int DivergenceWindowDays { get; init; } = 30;",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "SomeSettings.cs" }), [
    {
      rule: "settings-default-value",
      line: 3,
      detail:
        "default value in a settings type; keep defaults in appsettings*.json and leave the property unset",
    },
  ]);
});

test("accepts a settings property without an initializer", () => {
  const source = [
    "public sealed class SomeSettings",
    "{",
    "    public int DivergenceWindowDays { get; init; }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "SomeSettings.cs" }), []);
});

test("accepts the four unset settings values", () => {
  for (const value of ["string.Empty", "Array.Empty<string>()", "[]", "new()"]) {
    const source = [
      "public sealed class SomeSettings",
      "{",
      `    public string Value { get; init; } = ${value};`,
      "}",
    ].join("\n");
    assert.deepEqual(
      validateDotnetSource(source, { file: "SomeSettings.cs" }),
      [],
      `value ${value} must be accepted`,
    );
  }
});

test("does not flag a default value outside a settings type", () => {
  const source = [
    "public sealed class SomeService",
    "{",
    "    public int DivergenceWindowDays { get; init; } = 30;",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "SomeService.cs" }), []);
});

test("flags decimal, bool, string and set-accessor defaults in a settings type", () => {
  const source = [
    "public sealed class SomeSettings",
    "{",
    "    public decimal Threshold { get; init; } = 0.5m;",
    "    public bool Enabled { get; init; } = true;",
    '    public string Label { get; set; } = "signals";',
    "}",
  ].join("\n");
  assert.deepEqual(
    validateDotnetSource(source, { file: "SomeSettings.cs" }).map((v) => [v.rule, v.line]),
    [
      ["settings-default-value", 3],
      ["settings-default-value", 4],
      ["settings-default-value", 5],
    ],
  );
});

test("implementer carries all structural hard rules exactly once", () => {
  for (const heading of [
    "HARD RULE — ONE TYPE PER FILE, NO NESTED TYPES",
    "HARD RULE — ZERO COMMENTS, INCLUDING XML DOCS",
    "HARD RULE — NO UNBOUNDED LOOPS",
    "HARD RULE — MAPPING VIA C# 14 EXTENSION BLOCKS",
    "HARD RULE — SETTINGS TYPES CARRY NO DEFAULT VALUES",
    "HARD RULE — RUN THE MARKETPLACE SOURCE-RULE EVALUATOR BEFORE REPORTING",
    "HARD RULE — TESTS USE PRODUCTION TYPES AND SHARED BUILDERS",
  ]) {
    assertContainsExactlyOnce(implementer, heading, "olko-dotnet-implementer.md");
  }
  assert.match(implementer, /not a nested `private sealed` helper/);
  assert.match(implementer, /`WeatherMemoryFeedbackTestBuilder\.Create\(/);
  assert.match(implementer, /NEVER declare a `private static` factory\/helper/);
  assert.match(implementer, /C# 14 EXTENSION BLOCK/);
  assert.match(implementer, /NEVER use the classic `this` extension-method parameter form/);
  assert.match(implementer, /the value belongs in the host's base `appsettings\*\.json`/);
  assert.match(implementer, /evaluator rule `settings-default-value` fails the build/);
  assert.match(implementer, /A test that supplies an explicit value to the options object is correct/);
  assert.doesNotMatch(implementer, /scripts\/evals\/dotnet-implementation-rules/);
});

test("implementer no longer permits comments or tiny nested helpers", () => {
  assert.doesNotMatch(implementer, /XML docs only where the file type requires them/);
  assert.doesNotMatch(implementer, /truly unavoidable/);
  assert.doesNotMatch(implementer, /tiny helper type is tightly bound/);
});

test("auditor reports nested types, unbounded loops, private mappers and builders", () => {
  assertContainsExactlyOnce(
    auditor,
    "STRUCTURE FINDINGS — ALWAYS REPORT",
    "olko-dotnet-auditor.md",
  );
  assert.match(auditor, /Flag ANY second type declaration in one file/);
  assert.match(auditor, /Flag `while \(true\)`/);
  assert.match(auditor, /C# 14 extension block on a `<Thing>Extensions` static class/);
  assert.match(auditor, /`private static` helper in a test class/);
  assert.match(auditor, /Flag any added XML-doc\/parameter-doc block/);
  assert.match(auditor, /Flag the classic `this` extension-method parameter form/);
  assert.match(auditor, /Flag a property initializer in a `\*Settings\.cs` type/);
});

test("test runner reports builder, naming and comment violations read-only", () => {
  assertContainsExactlyOnce(
    testRunner,
    "TEST-SOURCE REVIEW (read-only findings, owner directive)",
    "olko-dotnet-test-runner.md",
  );
  assert.match(testRunner, /`<Type>TestBuilder`/);
  assert.match(testRunner, /MethodUnderTest_Scenario_ExpectedResult/);
  assert.doesNotMatch(testRunner, /MethodUnderTest__/);
  assert.match(testRunner, /missing `\/\/ Arrange`, `\/\/ Act`, or `\/\/ Assert`/);
});

test("planning orchestrator forbids plans that prescribe structural defects", () => {
  assertContainsExactlyOnce(
    planOrchestrator,
    "HARD RULE — PLANS NEVER PRESCRIBE STRUCTURAL DEFECTS",
    "olko-plan-documentation-orchestrator.md",
  );
  assert.match(planOrchestrator, /a second type in one file/);
  assert.match(planOrchestrator, /`while \(true\)` or any loop without a provable/);
  assert.match(planOrchestrator, /instead of a C# 14 extension block/);
  assert.match(planOrchestrator, /instead of a `<Type>TestBuilder`/);
  assert.match(planOrchestrator, /never plan to preserve it/);
});

test("implementation orchestrator runs the evaluator before every commit", () => {
  assertContainsExactlyOnce(
    implementationOrchestrator,
    "HARD RULE — SOURCE-RULE EVALUATOR BEFORE COMMIT",
    "olko-implementation-orchestrator.md",
  );
  assert.match(implementationOrchestrator, /dotnet-implementation-rules\.mjs <file> \[--test\]/);
  assert.match(implementationOrchestrator, /check_file_size\.py --all/);
  assert.match(implementationOrchestrator, /PASS <file>/);
  assert.match(implementationOrchestrator, /green CI is never evidence instead/);
});

test("style skill carries the one-type, bounded-loop, zero-comment and mapper rules", () => {
  assert.match(styleWorkflow, /One file = one type declaration/);
  assert.match(styleWorkflow, /no nested `private sealed` helper/);
  assert.match(styleWorkflow, /never `while \(true\)`/);
  assert.match(styleWorkflow, /a changed C# file carries ZERO comments/);
  assert.match(styleWorkflow, /A private `Build\*`\/`Create\*`\/`Map\*` method/);
  assert.doesNotMatch(styleWorkflow, /unless a tiny helper type is tightly bound/);
  assert.match(styleWorkflow, /C# 14 extension block/);
  assert.match(styleWorkflow, /extension blocks are required/);
  assert.match(styleWorkflow, /A settings\/options type \(`\*Settings\.cs`\) carries no property initializer/);
  assert.match(styleWorkflow, /evaluator rule `settings-default-value`/);
});

test("flags a double-underscore test name in a test file", () => {
  const source = [
    "public sealed class ServiceTests",
    "{",
    "    [Fact]",
    "    public void Create__case_passes()",
    "    {",
    "        // Arrange",
    "        // Act",
    "        // Assert",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["test-name-shape"],
  );
  assert.equal(violations[0].line, 4);
});

test("flags a double-underscore async test name in a test file", () => {
  const source = [
    "public sealed class ServiceTests",
    "{",
    "    [Fact]",
    "    public async Task GetByRunAsync__returns_rows()",
    "    {",
    "        // Arrange",
    "        // Act",
    "        // Assert",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["test-name-shape"],
  );
});

test("flags a snake_case test name with more than three segments", () => {
  const source = [
    "public sealed class ServiceTests",
    "{",
    "    [Fact]",
    "    public void Start_copies_revisions_onto_started_message()",
    "    {",
    "        // Arrange",
    "        // Act",
    "        // Assert",
    "    }",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["test-name-shape"],
  );
});

test("flags a test name without underscores and a reserved subject prefix", () => {
  for (const name of ["CreateWorks", "Create_only", "Test_case_passes", "Should_pass_whenReady"]) {
    const source = [
      "public sealed class ServiceTests",
      "{",
      "    [Fact]",
      `    public void ${name}()`,
      "    {",
      "        // Arrange",
      "        // Act",
      "        // Assert",
      "    }",
      "}",
    ].join("\n");
    assert.deepEqual(
      validateDotnetSource(source, { file: "ServiceTests.cs" }).map((v) => v.rule),
      ["test-name-shape"],
      name,
    );
  }
});

test("auto-detects a test file by name and allows exactly three segments", () => {
  const source = [
    "public sealed class ServiceTests",
    "{",
    "    [Fact]",
    "    public void Create_validInput_returnsValue()",
    "    {",
    "        // Arrange",
    "        // Act",
    "        // Assert",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "ServiceTests.cs" }), []);
});

test("does not apply the test-name rule to an unattributed helper in a test file", () => {
  const source = [
    "public sealed class ServiceTests",
    "{",
    "    private static void Build_value()",
    "    {",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "ServiceTests.cs", isTest: true }), []);
});

test("does not apply the test-name rule to a production file", () => {
  const source = [
    "public sealed class Service",
    "{",
    "    public void Create__helper()",
    "    {",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "Service.cs" }), []);
});

test("flags DynamicProxyGenAssembly2 in InternalsVisibleTo", () => {
  const source = [
    "<Project>",
    "  <ItemGroup>",
    '    <InternalsVisibleTo Include="DynamicProxyGenAssembly2, PublicKey=abc" />',
    '    <InternalsVisibleTo Include="PricePredictor.Tests.Weather" />',
    "  </ItemGroup>",
    "</Project>",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "PricePredictor.Application.Weather.csproj" });
  assert.deepEqual(
    violations.map((v) => [v.rule, v.line]),
    [["dynamic-proxy-internals-visible-to", 3]],
  );
});

test("accepts InternalsVisibleTo for a real test project", () => {
  const source = [
    "<Project>",
    "  <ItemGroup>",
    '    <InternalsVisibleTo Include="PricePredictor.Tests.Weather" />',
    "  </ItemGroup>",
    "</Project>",
  ].join("\n");
  assert.deepEqual(
    validateDotnetSource(source, { file: "PricePredictor.Application.Weather.csproj" }),
    [],
  );
});

test("test naming and visibility rules are documented across dotnet agents and the testing skill", () => {
  assert.match(implementer, /MethodUnderTest_Scenario_ExpectedResult/);
  assert.match(implementer, /test-name-shape/);
  assert.match(implementer, /dynamic-proxy-internals-visible-to/);
  assert.match(auditor, /MethodUnderTest_Scenario_ExpectedResult/);
  assert.match(auditor, /dynamic-proxy-internals-visible-to/);
  assert.match(testRunner, /MethodUnderTest_Scenario_ExpectedResult/);
  assert.match(testRunner, /dynamic-proxy-internals-visible-to/);
  assert.match(testingWorkflow, /MethodUnderTest_Scenario_ExpectedResult/);
  assert.match(testingWorkflow, /test-name-shape/);
  assert.match(testingWorkflow, /dynamic-proxy-internals-visible-to/);
  assert.doesNotMatch(implementer, /MethodUnderTest__/);
  assert.doesNotMatch(auditor, /MethodUnderTest__/);
  assert.doesNotMatch(testRunner, /MethodUnderTest__/);
  assert.doesNotMatch(testingWorkflow, /MethodUnderTest__/);
});

test("testing skill requires shared builders and bans private static factories", () => {
  assert.match(testingWorkflow, /`<Type>TestBuilder`/);
  assert.match(testingWorkflow, /even when only one test class uses it/);
  assert.match(testingWorkflow, /ONLY comments allowed in test code/);
  assert.doesNotMatch(testingWorkflow, /when a second test class needs the same data/);
});

function validateLines(lines, file = "Endpoints.cs", isTest = false) {
  return validateDotnetSource(lines.join("\n"), { file, isTest });
}

test("flags RequiresUnreferencedCode and RequiresDynamicCode attributes", () => {
  const violations = validateLines([
    "public static class WeatherEndpoints",
    "{",
    '    [RequiresUnreferencedCode("Uses JSON.")]',
    '    [RequiresDynamicCode("Uses JSON.")]',
    "    public static RouteGroupBuilder MapWeather(RouteGroupBuilder group) => group;",
    "}",
  ], "WeatherEndpoints.cs");
  assert.deepEqual(
    violations.filter((v) => v.rule === "trim-attribute").map((v) => v.line),
    [3, 4],
  );
});

test("accepts a typed-results endpoint with an IReadService and Match", () => {
  const source = [
    "public static class WeatherRegionEndpoints",
    "{",
    "    public static RouteGroupBuilder MapRegions(RouteGroupBuilder group)",
    "    {",
    '        group.MapGet("regions", GetRegionsAsync);',
    "        return group;",
    "    }",
    "",
    "    private static async Task<Results<Ok<WeatherRegionsResponseDto>, BadRequest<WeatherErrorResponseDto>>> GetRegionsAsync(",
    "        IWeatherRegionReadService readService,",
    "        CancellationToken cancellationToken)",
    "    {",
    "        var result = await readService.ReadRegionsAsync(cancellationToken);",
    "        return result.Match(",
    "            regions => TypedResults.Ok(regions.ToResponseDto()),",
    "            failure => TypedResults.BadRequest(failure.ToErrorDto()));",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "WeatherRegionEndpoints.cs" }), []);
});

test("flags per-endpoint Authorize attributes", () => {
  const violations = validateLines([
    '    [Authorize(AuthenticationSchemes = "Bearer")]',
    "    private static Task<IResult> GetRegionsAsync() => Task.FromResult(Results.Ok());",
  ]);
  assert.deepEqual(violations.map((v) => v.rule), ["endpoint-authorize-attribute"]);
});

test("flags repository, unit-of-work and non-read-service endpoint dependencies", () => {
  const violations = validateLines([
    "    private static async Task<IResult> GetMemoryAsync(",
    "        IWeatherUnitOfWork unitOfWork,",
    "        IWeatherMemoryEventRepository repository,",
    "        IWeatherLearningService learningService)",
    "    {",
    "        var events = await unitOfWork.WeatherMemoryEvents.ListAsync();",
    "        return Results.Ok(events);",
    "    }",
  ]);
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["endpoint-data-access", "endpoint-data-access", "endpoint-dependency"],
  );
});

test("flags endpoint defaults, clamps, LINQ, loops, branches and DTO construction", () => {
  const violations = validateLines([
    "    private static IResult GetRegions(int? topN, int topK, IEnumerable<WeatherRegion> regions)",
    "    {",
    "        var limit = Math.Min(topK, 20);",
    "        var ordered = regions.Where(region => region.IsActive).OrderBy(region => region.Id).ToList();",
    "        foreach (var region in ordered)",
    "        {",
    "            if (region.Role is null) { continue; }",
    "            var dto = new WeatherRegionDto();",
    "            return Results.Ok(dto);",
    "        }",
    "        return Results.Ok(topN ?? 10);",
    "    }",
  ]);
  const rules = violations.map((v) => v.rule);
  assert.ok(rules.includes("endpoint-clamp"));
  assert.ok(rules.includes("endpoint-linq-composition"));
  assert.ok(rules.includes("endpoint-loop"));
  assert.ok(rules.includes("endpoint-condition-ladder"));
  assert.ok(rules.includes("endpoint-dto-construction"));
  assert.ok(rules.includes("endpoint-defaulting"));
  assert.ok(rules.includes("shortcut-identifier"));
});

test("flags shortcut identifiers, single-letter lambdas and TopK property names", () => {
  const violations = validateLines([
    "public sealed record FindSimilarEventsRequest",
    "{",
    "    public required string Query { get; init; }",
    "    public int TopK { get; init; } = 10;",
    "}",
    "public sealed class Search",
    "{",
    "    public void Run(string q, int topK, int topN)",
    "    {",
    "        var x = 1;",
    "        var items = new[] { 1 }.Select(item => item + 1);",
    "        var pair = (a, b) => a + b;",
    "        Func<int, int> single = x => x;",
    "    }",
    "}",
  ], "FindSimilarEventsRequest.cs");
  const shortcutLines = violations
    .filter((v) => v.rule === "shortcut-identifier")
    .map((v) => v.line);
  assert.ok(shortcutLines.includes(4));
  assert.ok(shortcutLines.includes(8));
  assert.ok(shortcutLines.includes(10));
  assert.ok(shortcutLines.includes(12));
  assert.ok(shortcutLines.includes(13));
});

test("allows loop counters i and j and the discard identifier", () => {
  const violations = validateLines([
    "public sealed class Service",
    "{",
    "    public void Run()",
    "    {",
    "        for (var i = 0; i < 3; i++)",
    "        {",
    "            _ = i;",
    "        }",
    "        for (var j = 0; j < 3; j++)",
    "        {",
    "            _ = j;",
    "        }",
    "    }",
    "}",
  ], "Service.cs");
  assert.deepEqual(violations, []);
});

test("flags a non-async method carrying an Async suffix and an unused CancellationToken", () => {
  const violations = validateLines([
    "public sealed class RegionEndpoint",
    "{",
    "    public static List<WeatherRegionDto> GetRegionsAsync(CancellationToken cancellationToken)",
    "    {",
    "        return [];",
    "    }",
    "}",
  ], "RegionEndpoint.cs");
  assert.deepEqual(
    violations.map((v) => v.rule).sort(),
    ["async-suffix", "unused-cancellation-token"],
  );
});

test("accepts a real async method with an Async suffix and forwarded token", () => {
  const violations = validateLines([
    "public sealed class RegionEndpoint",
    "{",
    "    public static async Task<List<WeatherRegionDto>> GetRegionsAsync(",
    "        IWeatherRegionReadService readService,",
    "        CancellationToken cancellationToken)",
    "    {",
    "        return await readService.ReadRegionsAsync(cancellationToken);",
    "    }",
    "}",
  ], "RegionEndpoint.cs");
  assert.deepEqual(violations, []);
});

test("flags a DTO above ten public properties and accepts exactly ten", () => {
  const tooMany = [
    "public sealed record BigDto",
    "{",
    ...Array.from({ length: 11 }, (_, index) => `    public string Field${index} { get; init; } = string.Empty;`),
    "}",
  ];
  assert.deepEqual(
    validateLines(tooMany, "BigDto.cs").map((v) => v.rule),
    ["dto-too-many-fields"],
  );
  const tenFields = [
    "public sealed record TenDto",
    "{",
    ...Array.from({ length: 10 }, (_, index) => `    public string Field${index} { get; init; } = string.Empty;`),
    "}",
  ];
  assert.deepEqual(validateLines(tenFields, "TenDto.cs"), []);
});

test("flags mapper logic and a helper outside the extension block", () => {
  const violations = validateLines([
    "internal static class WeatherMapper",
    "{",
    "    extension(WeatherRegion region)",
    "    {",
    "        internal WeatherRegionDto ToRegionDto()",
    "        {",
    "            var phase = SeasonPhaseResolver.Resolve(region.Role, DateTime.UtcNow.Month);",
    "            var clamped = Math.Min(region.Weight, 1);",
    "            return new WeatherRegionDto { CurrentPhase = phase is null ? null : phase.Phase.Name };",
    "        }",
    "    }",
    "",
    "    private static string ToMemoryEventCore(WeatherMemoryEvent item) =>",
    "        item.Reason ?? string.Empty;",
    "}",
  ], "WeatherMapper.cs");
  const rules = violations.map((v) => v.rule);
  assert.ok(rules.filter((rule) => rule === "mapper-logic").length >= 4);
  assert.ok(rules.includes("extension-helper-outside"));
});

test("accepts a pure mapper with helpers inside the extension block", () => {
  const source = [
    "internal static class WeatherMapper",
    "{",
    "    extension(WeatherRegion region)",
    "    {",
    "        internal WeatherRegionDto ToRegionDto(string currentPhase) =>",
    "            new WeatherRegionDto",
    "            {",
    "                Id = region.Id,",
    "                Name = region.Name,",
    "                CurrentPhase = currentPhase,",
    "            };",
    "",
    "        private string Describe(WeatherRegion value) => value.Name;",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "WeatherMapper.cs" }), []);
});

test("implementer and auditor carry the new endpoint, naming, DTO and mapper hard rules", () => {
  for (const heading of [
    "HARD RULE — TYPED RESULTS, REQUEST DELEGATE GENERATOR AND SOURCE-GENERATED JSON",
    "HARD RULE — ENDPOINTS ARE THIN, READ SERVICES OWN THE LOGIC",
    "HARD RULE — FULL NAMES AND HONEST ASYNC",
    "HARD RULE — DTO SIZE, NESTING AND MAPPER PURITY",
  ]) {
    assertContainsExactlyOnce(implementer, heading, "olko-dotnet-implementer.md");
  }
  assert.match(implementer, /EnableRequestDelegateGenerator/);
  assert.match(implementer, /RequireAuthorization/);
  assert.match(implementer, /only `I<Thing>ReadService`/);
  assert.match(implementer, /endpoint-condition-ladder/);
  assert.match(implementer, /`q`, `topK`, `topN`, `TopK`, `TopN`/);
  assert.match(implementer, /RCS1047/);
  assert.match(implementer, /dto-too-many-fields/);
  assert.match(implementer, /extension-helper-outside/);
  assert.match(auditor, /trim-attribute/);
  assert.match(auditor, /endpoint-authorize-attribute/);
  assert.match(auditor, /dto-too-many-fields/);
  assert.match(auditor, /ShouldBeGreaterThan\(0\)/);
});

test("planning, implementation and style docs carry the new structural rules", () => {
  assert.match(planOrchestrator, /RequiresUnreferencedCode/);
  assert.match(planOrchestrator, /ShouldBeGreaterThan\(0\)/);
  assert.match(planOrchestrator, /RCS1047/);
  assert.match(planOrchestrator, /pure field translation/);
  assert.match(implementationOrchestrator, /typed results with RDG/);
  assert.match(implementationOrchestrator, /pure field-mapping mappers/);
  assert.match(styleWorkflow, /endpoint-data-access/);
  assert.match(styleWorkflow, /endpoint-condition-ladder/);
  assert.match(styleWorkflow, /RequiresUnreferencedCode/);
  assert.match(styleWorkflow, /RCS1047/);
  assert.match(styleWorkflow, /dto-too-many-fields/);
  assert.match(styleWorkflow, /mapper-logic/);
  assert.match(styleWorkflow, /extension-helper-outside/);
  assert.match(testingWorkflow, /Do not hardcode seeded or catalog counts/);
  assert.match(testingWorkflow, /ShouldBeGreaterThan\(0\)/);
});

test("review lenses scope changed files in full and remove the pre-existing-code waiver", () => {
  const lenses = [
    read("agents/opencode/olko-review-dotnet-lens.md"),
    read("agents/opencode/olko-review-python-lens.md"),
    read("agents/opencode/olko-review-react-lens.md"),
    read("agents/opencode/olko-review-mobile-lens.md"),
    read("agents/opencode/olko-review-bugs-lens.md"),
  ];
  for (const lens of lenses) {
    assert.doesNotMatch(lens, /Do not flag pre-existing code/i);
    assert.doesNotMatch(lens, /Do NOT flag: pre-existing code/i);
    assert.match(lens, /moved\s+or\s+copied code counts as new/i);
    assert.match(lens, /IN FULL/i);
  }
  for (const lens of lenses.slice(0, 4)) {
    assert.match(lens, /mapper translates fields only/i);
    assert.match(lens, /predates the diff/i);
  }
  const verifierDoc = read("agents/opencode/olko-review-verifier.md");
  assert.doesNotMatch(verifierDoc, /points at pre-existing code/);
  assert.match(verifierDoc, /untouched file outside the supplied changed/);
  assert.match(verifierDoc, /predates the diff/);
  assert.match(read("agents/opencode/olko-review-orchestrator.md"), /changed, new, moved, and renamed files are review scope IN FULL/);
});

test("design rules and every stack style skill carry mapper purity and thin boundary rules", () => {
  const codeRules = read("skills/workflow/olko-design-rules/references/code-rules.md");
  assert.match(codeRules, /### C9 - Mapper with logic \(all stacks\)/);
  assert.match(codeRules, /### C10 - Request handler or endpoint with business logic \(all stacks\)/);
  assert.match(codeRules, /`q`, `topK`, `topN`, `TopK`, `TopN`/);
  assert.match(codeRules, /more than 10 top-level fields/);
  assert.match(read("skills/python/olko-python-style/SKILL-style-rules.md"), /A mapper, converter, serializer or presenter translates fields only/);
  assert.match(read("skills/kotlin/olko-kotlin-style/SKILL-style-rules.md"), /A mapper, converter, presenter or adapter translates fields only/);
  assert.match(read("skills/react/olko-react-style/workflow.md"), /A mapper, adapter, presenter or API response transformer translates fields only/);
  assert.match(read("skills/react-native/olko-react-native-style/SKILL.md"), /A mapper, adapter or presenter translates fields only/);
  assert.match(read("skills/python/olko-python-style/SKILL-style-rules.md"), /more than 10 top-level fields/);
  assert.match(read("skills/kotlin/olko-kotlin-style/SKILL-style-rules.md"), /more than 10 top-level fields/);
  assert.match(read("skills/react/olko-react-style/workflow.md"), /more than 10 top-level fields/);
  assert.match(read("skills/react-native/olko-react-native-style/SKILL.md"), /more than 10 top-level fields/);
});

test("flags a qualified type name imported through a using", () => {
  const source = [
    "using System.Text.Json.Serialization;",
    "using PricePredictor.Api.Weather.Models.Regions;",
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "[JsonSerializable(typeof(PricePredictor.Api.Weather.Models.Regions.WeatherRegionDto))]",
    "public sealed class WeatherJsonContext",
    "{",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "WeatherJsonContext.cs" });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["simplifiable-name"],
  );
  assert.match(violations[0].detail, /WeatherRegionDto/);
  assert.match(violations[0].detail, /IDE0001/);
});

test("flags a repeated enclosing-namespace prefix without a using", () => {
  const source = [
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "public sealed class RegionDtoFactory",
    "{",
    "    public Type Create() => typeof(PricePredictor.Api.Weather.Models.Regions.WeatherRegionDto);",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "RegionDtoFactory.cs" });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["simplifiable-name"],
  );
  assert.match(violations[0].detail, /Regions\.WeatherRegionDto/);
});

test("accepts a name imported through a using and the list forms", () => {
  const source = [
    "using PricePredictor.Api.Weather.Models.Regions;",
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "[JsonSerializable(typeof(WeatherRegionDto))]",
    "[JsonSerializable(typeof(IReadOnlyList<WeatherRegionDto>))]",
    "[JsonSerializable(typeof(List<WeatherRegionDto>))]",
    "public sealed class WeatherJsonContext",
    "{",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "WeatherJsonContext.cs" }), []);
});

test("accepts a qualified name whose namespace is neither imported nor enclosing", () => {
  const source = [
    "using System.Text.Json.Serialization;",
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "public sealed class SerializerOptionsFactory",
    "{",
    "    public System.Text.Json.JsonSerializerOptions Create() => new();",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "SerializerOptionsFactory.cs" }), []);
});

test("accepts a nested-namespace chain left by a shorter imported prefix", () => {
  const source = [
    "using System.Net;",
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "public sealed class HeaderFactory",
    "{",
    '    public object Create() => new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", "x");',
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "HeaderFactory.cs" }), []);
});

test("flags an imported type whose namespace is the whole qualification", () => {
  const source = [
    "using System.Net;",
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "public sealed class StatusFactory",
    "{",
    "    public System.Type Status() => typeof(System.Net.HttpStatusCode);",
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "StatusFactory.cs" });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["simplifiable-name"],
  );
  assert.match(violations[0].detail, /HttpStatusCode/);
});

test("accepts a type whose imported prefix leaves a nested namespace", () => {
  const source = [
    "using System.Net;",
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "public sealed class ClientFactory",
    "{",
    "    public object Create() => new System.Net.Http.HttpClient();",
    "}",
  ].join("\n");
  assert.deepEqual(validateDotnetSource(source, { file: "ClientFactory.cs" }), []);
});

test("flags a type imported by its own nested-namespace using", () => {
  const source = [
    "using System.Net.Http.Headers;",
    "namespace PricePredictor.Api.Weather.Models;",
    "",
    "public sealed class HeaderFactory",
    "{",
    '    public object Create() => new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", "x");',
    "}",
  ].join("\n");
  const violations = validateDotnetSource(source, { file: "HeaderFactory.cs" });
  assert.deepEqual(
    violations.map((v) => v.rule),
    ["simplifiable-name"],
  );
  assert.match(violations[0].detail, /AuthenticationHeaderValue/);
});

test("implementer, auditor and style docs carry the simplifiable-name rule", () => {
  for (const [doc, file] of [
    [implementer, "olko-dotnet-implementer.md"],
    [auditor, "olko-dotnet-auditor.md"],
    [styleWorkflow, "olko-dotnet-style/workflow.md"],
  ]) {
    assert.match(doc, /IDE0001/, `${file} must name IDE0001`);
    assert.match(doc, /simplifiable-name/, `${file} must name the evaluator rule`);
  }
});

function skillGuardViolations(markdown) {
  const violations = [];
  if (!markdown.includes("Never add `DynamicProxyGenAssembly2` to `InternalsVisibleTo`")) {
    violations.push("dynamic-proxy-internals-visible-to");
  }
  if (
    !markdown.includes(
      "These three markers are the ONLY comments allowed in test code; no XML docs, no `#region`, no other narration",
    )
  ) {
    violations.push("aaa-markers-only-comments");
  }
  if (
    !markdown.includes(
      "The evaluator rule `test-name-shape` rejects any test method name that is not exactly three non-empty underscore-separated segments with a PascalCase first segment",
    )
  ) {
    violations.push("test-name-shape");
  }
  return violations;
}

test("testing skill bans DynamicProxyGenAssembly2 and its guard flags text that permits it", () => {
  assert.deepEqual(skillGuardViolations(testingWorkflow), []);
  assert.match(testingWorkflow, /Declare `InternalsVisibleTo` for the real test project only/);
  const mutated = testingWorkflow.replace(
    "Never add `DynamicProxyGenAssembly2` to `InternalsVisibleTo`",
    "You may add `DynamicProxyGenAssembly2` to `InternalsVisibleTo`",
  );
  assert.notEqual(mutated, testingWorkflow);
  assert.deepEqual(skillGuardViolations(mutated), ["dynamic-proxy-internals-visible-to"]);
});

test("testing skill allows only AAA marker comments and its guard flags text that permits others", () => {
  assert.deepEqual(skillGuardViolations(testingWorkflow), []);
  assert.match(testingWorkflow, /These three markers are the ONLY comments allowed in test code/);
  const mutated = testingWorkflow.replace(
    "These three markers are the ONLY comments allowed in test code; no XML docs, no `#region`, no other narration",
    "Explanatory comments in a test body are optional",
  );
  assert.notEqual(mutated, testingWorkflow);
  assert.deepEqual(skillGuardViolations(mutated), ["aaa-markers-only-comments"]);
});

test("testing skill requires three-segment test names and its guard flags text that drops the rule", () => {
  assert.deepEqual(skillGuardViolations(testingWorkflow), []);
  assert.doesNotMatch(testingWorkflow, /MethodUnderTest__/);
  const mutated = testingWorkflow.replace(
    "The evaluator rule `test-name-shape` rejects any test method name that is not exactly three non-empty underscore-separated segments with a PascalCase first segment",
    "Test method names are free-form",
  );
  assert.notEqual(mutated, testingWorkflow);
  assert.deepEqual(skillGuardViolations(mutated), ["test-name-shape"]);
});

const rulesCli = path.join(scriptsDir, "dotnet-implementation-rules.mjs");

function runRulesCli(args) {
  return spawnSync(process.execPath, [rulesCli, ...args], { encoding: "utf8" });
}

function writeRulesFixture(t, name, lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dotnet-rules-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  fs.writeFileSync(file, lines.join("\n"));
  return file;
}

test("rules CLI prints PASS and exits 0 for a clean test file", (t) => {
  const file = writeRulesFixture(t, "SampleTests.cs", [
    "public sealed class SampleTests",
    "{",
    "    [Fact]",
    "    public void Create_validInput_returnsValue()",
    "    {",
    "        // Arrange",
    "        // Act",
    "        // Assert",
    "    }",
    "}",
  ]);
  const run = runRulesCli([file]);
  assert.equal(run.stdout, `PASS ${file}\n`);
  assert.equal(run.stderr, "");
  assert.equal(run.status, 0);
});

test("rules CLI reports file, line, rule and fix hint and exits 1 for a violation", (t) => {
  const file = writeRulesFixture(t, "SampleTests.cs", [
    "public sealed class SampleTests",
    "{",
    "    [Fact]",
    "    public void Create__case_passes()",
    "    {",
    "        // Arrange",
    "        // Act",
    "        // Assert",
    "    }",
    "}",
  ]);
  const run = runRulesCli([file]);
  const lines = run.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith(`${file}:4: test-name-shape: `), lines[0]);
  assert.match(lines[0], /MethodUnderTest_Scenario_ExpectedResult/);
  assert.equal(run.stdout, "");
  assert.equal(run.status, 1);
});

test("rules CLI exits 2 with a usage message when no file is given", () => {
  const run = runRulesCli([]);
  assert.equal(
    run.stderr,
    "usage: node dotnet-implementation-rules.mjs <source-file> [--test]\n",
  );
  assert.equal(run.stdout, "");
  assert.equal(run.status, 2);
});

test("rules CLI applies test naming rules to an arbitrary path only with --test", (t) => {
  const file = writeRulesFixture(t, "Sample.cs", [
    "public sealed class Sample",
    "{",
    "    [Fact]",
    "    public void Create__case_passes()",
    "    {",
    "    }",
    "}",
  ]);
  const withoutFlag = runRulesCli([file]);
  assert.equal(withoutFlag.stdout, `PASS ${file}\n`);
  assert.equal(withoutFlag.stderr, "");
  assert.equal(withoutFlag.status, 0);
  const withFlag = runRulesCli([file, "--test"]);
  assert.ok(withFlag.stderr.startsWith(`${file}:4: test-name-shape: `), withFlag.stderr);
  assert.equal(withFlag.stdout, "");
  assert.equal(withFlag.status, 1);
});
