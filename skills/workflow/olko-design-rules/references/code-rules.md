# Code rules (all stacks; code time only)

Apply these rules only to changed lines. Do not apply them to a plan.

### C1 - Nesting (arrow anti-pattern)
Flag a staircase of nested conditions where the main path is inside the deepest level and the guards are on the outer levels.
Also flag an `if`/`else` where each branch is one statement and the pair can be its own function that returns early instead of using `else`.
Fix: invert the guards and return, continue, or break early, so that the main path is at the top level.
Do not flag: when the change would alter behavior (for example, both branches have side effects that depend on order).

### C2 - Cryptic identifiers and abbreviations
Flag two kinds of names:
- Short names that do not tell what they hold (`a`, `tmp`, `x2`, `rel`). Do not flag short names that are clear (`sum`, `count`, `key`). If it is borderline, do not flag it.
- Abbreviated word segments (`Emp`, `Org`, `Ref`, `Src`, `Dst`, `Msg`, `Req`, `Res`, `Mgr`, `Cfg`, `Ctx`, `Svc`, `Evt`, `Attr`). Flag each segment, also when the meaning is easy to guess.
Also flag shortcut names (`q`, `topK`, `topN`, `TopK`, `TopN`) and single-letter local/lambda identifiers except loop counters `i` and `j` and `_`.
Fix: use the full words (`query`, `limit`, descriptive names).
Do not flag: abbreviations in `designRulesAllowedAbbreviations`, loop counters `i` and `j` in a conventional index loop, or the name of a caught exception. Do not judge `CancellationToken` parameter names (see "Not adopted" in `overview.md`).

### C3 - Accessor visibility
Flag a public type or member that has no use outside its module, package, or file.
Fix: make it as narrow as the language allows (internal, file-private, private, or not exported).
Do not flag: when a search cannot confirm that there is no external use (reflection, dependency injection registration, public API surface, partial repository). Do not flag exception types; external callers can need to catch them.

### C4 - Magic strings and numbers
Flag a literal that has no clear meaning when it occurs at least `designRulesMagicValueMinRepeats` times in scope. Count across all changed files together, not per file.
Fix: extract a named constant that tells what the value means.
Do not flag: `0`, `1`, or `-1` used as a trivial index, increment, or comparison; empty-string checks; values that already have a name (constant, config, or enum); a single test literal that only has to be different from a real value.

### C5 - Nested try/catch
Flag a `try` inside another `try`, or a `catch` that contains its own `try`. Two levels are sufficient to flag.
Fix: move the inner block into its own function.

### C6 - Standalone collection-population block
Flag a loop that only fills a list, map, or set before the main logic of the function starts. Flag it also when the function is short.
Fix: extract the loop into a named function (for example, `buildOrderIdMap`).

### C7 - Linear scan that a lookup can replace
Flag a repeated search (`find`, `contains`, `any`, `FirstOrDefault`) on a list or array inside a loop or per-row mapping. Also flag a distinct list that is built only for membership checks.
Fix: build a map or set one time, then look up by key.

### C8 - Repeated mapping block
Flag a block or local function that maps one type to another (for example, row to domain model, or entity to DTO) when it occurs in two or more functions, or when a mapper for the same types already exists.
Fix: extract one mapper and reuse it. Follow the existing mapper convention of the project when there is one.

### C9 - Mapper with logic (all stacks)
Flag any mapper, converter, serializer, presenter or adapter function that does more than translate fields: it reads the clock (`DateTime.Now`/`UtcNow`), calls a service/resolver/calculator/provider/repository, applies defaults or clamps, performs math or branching (`if`/`else`/`switch`/ternary/loops), or holds helper logic outside its translation block.
Fix: compute those values in the calling service/domain and pass them into the mapper as fields; the mapper only copies and renames fields.
Do not flag: pure field-to-field translation, nested value construction, or collection projection that calls a pure mapper.

### C10 - Request handler or endpoint with business logic (all stacks)
Flag any endpoint, controller, route handler or loader that loads data directly (repository, unit of work, ORM), composes or filters collections, applies defaults or clamps, branches with `if`/`else`/`switch`/ternary, loops, constructs response DTOs, or depends on an application service instead of an `I*ReadService`-style read boundary. Also flag a request/response DTO type with more than 10 top-level fields instead of nested groups.
Fix: move the logic into an Application-layer read service/use case that returns a result; the endpoint binds parameters, delegates once, and maps the result to the transport response. Nest related DTO fields into sub-DTOs of at most 10 fields each.
Do not flag: pure routing, authorization declaration, parameter binding, result-to-HTTP mapping, or delegation to the read service.

