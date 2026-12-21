# Olko Kotlin Style — Style Rules
Part of [SKILL.md](./SKILL.md).

## Default Kotlin style rules

Apply these defaults unless config, adapter, or project docs override them.
Also apply the `olko-design-rules` catalogue to the changed lines: its design rules and code rules.

### Language and target
- Write all `.kt` files in Kotlin, not Java.
- Target the JVM bytecode version the docs prescribe (typically JVM 17).
- Write every identifier, comment, log message and tracing span/attribute name in English. Only documentation files may follow the project's documentation language; runtime text never does.
- Never hardcode user-visible copy in UI code: read labels, status texts, error messages and content descriptions from `res/values/strings.xml` through `stringResource(...)`, so a translation can replace them without touching Kotlin.
- A pure formatter that must stay `Context`-free may hold English label constants, but never non-English text; any new user-visible sentence belongs in `strings.xml`.
- Keep test names, fixtures and test data English-only.

### Naming
- Kotlin file names use PascalCase matching the main type (e.g. `HomeViewModel.kt`).
- Directory names use lowercase with underscores if multi-word.
- Class/object names: PascalCase. Function/property names: camelCase.
- Constants (top-level or companion-object `val`): UPPER_SNAKE_CASE.
- Android resource IDs: snake_case in XML, camelCase in Kotlin references.

### Formatting
- 4-space indentation (no tabs).
- 120-character line limit.
- Trailing commas in multi-line lists.
- Prefer single-expression functions when the body fits one line.

### Imports
- No wildcard imports.
- Group imports: Kotlin/Android first, then third-party, then project imports, with blank lines between groups.

### Classes and types
- One public type per file.
- Use `data class` for models/DTOs, sealed class/interface for UI state and result types, `object` for singletons.
- Prefer composition over inheritance.
- Use explicit constructors for classes with dependencies; follow the project's documented DI strategy and do not mix DI approaches.
- Use sealed class/interface for restricted type hierarchies:

```kotlin
sealed class Result<out T> {
    data class Success<T>(val data: T) : Result<T>()
    data class Failure(val error: ErrorCode) : Result<Nothing>()
}
```

### Mapping and request boundaries
- A mapper, converter, presenter or adapter translates fields only: never read the clock, call a service/resolver/repository, apply defaults or clamps, do math, or branch inside it; compute those values in the calling service/ViewModel and pass them in.
- Keep screen entry points, ViewModels' data loading and API handlers thin: delegate loading and business rules to a read service/use case returning a result; never access the repository/database directly, compose or filter collections in the boundary, apply defaults/clamps, branch with `if`/`else`/`when`/ternary, loop, or build response DTOs there.
- A request/response model or DTO with more than 10 top-level fields must nest related fields into sub-models of at most 10 fields each.

### Value classes
- Use `@JvmInline value class` for type-safe wrappers (IDs, amounts).
- Do not wrap nullable types in value classes without reason.

```kotlin
@JvmInline
value class SagaId(val value: Long)
```

### Extension functions
- Use extension functions for converting between layers (Entity -> DTO, model -> UI state) and for adding domain-specific utility to standard types.
- Do not access private/internal state of the receiver.
- Do not use extension functions to modify mutable shared state.

```kotlin
fun SagaResult.toUiState() = SagaUiState(id = id, status = status, name = name)
```

### Scope functions
| Function | Return | Use case |
|---|---|---|
| `let` | Lambda result | Null-check execution, mapping |
| `run` | Lambda result | Object config + compute result |
| `apply` | Object itself | Object initialization / builder |
| `also` | Object itself | Side effects (logging, validation) |
- Maximum 2 scope functions chained — beyond that, extract to local variables.
- Never nest scope functions more than 1 level deep.
- Do not use `let` on non-null values without reason.

### Collection operations
- Use `map`, `filter`, `associateBy`, `groupBy`, `sumOf` from the Kotlin stdlib.
- Use `firstOrNull`, `mapNotNull` for null-safe collection access.
- Use `asSequence()` for chains of 3+ operations on large collections.
- Use `buildList` / `buildMap` for constructing collections conditionally.
- Avoid `flatMap` inside loops — restructure.

### Nullability
- Avoid `!!` (non-null assertion) in production code.
- Use `?.`, `?:`, `let`, `also` for safe null handling.
- `lateinit` allowed only where docs permit (e.g. ViewBinding/Compose-backed properties); do not use it as a general null workaround.

### Coroutines and Flow
- Use `viewModelScope` for `ViewModel` coroutines.
- `Dispatchers.IO` for network/disk; `Dispatchers.Main` for UI updates.
- Do not use `GlobalScope`.
- Mark a function `suspend` only if it calls other suspend functions.
- Keep suspend functions main-safe — dispatcher switching is the callee's responsibility.
- `supervisorScope` for independent children; `coroutineScope` for all-or-nothing parallelism.
- Never wrap blocking I/O in a `suspend` function without `withContext(Dispatchers.IO)`.

```kotlin
suspend fun fetchDashboard(id: Long): Dashboard = coroutineScope {
    val profile = async { repository.getProfile(id) }
    val sagas = async { repository.getSagas(id) }
    Dashboard(profile.await(), sagas.await())
}
```

- `StateFlow` for UI state (current value, skips duplicates). `SharedFlow` for one-shot events/commands (no initial value).
- `flowOn(Dispatchers.IO)` to set the upstream dispatcher. `catch { }` for upstream errors. `distinctUntilChanged()` to skip consecutive duplicates.
- Do not collect cold flows (`flow { }`) directly for UI; expose `StateFlow` / `SharedFlow`.

### Compose
- `@Composable` functions start with an uppercase letter.
- Each composable does one thing — extract sub-composables for reuse.
- State hoisting: state flows down, events flow up.
- Use `@Preview` on stateless composables where useful.

### Networking style
- Retrofit interface methods return `Response<T>` or `Result<T>` — never raw `T` without error handling.
- Keep one networking singleton (e.g. an `ApiClient` `object`); do not construct OkHttp/Retrofit instances per call.
- Do not catch network errors silently; propagate to the `ViewModel` for a UI error state.

### Functions and types
- Keep functions short and focused on one responsibility.
- Prefer explicit types on public APIs where they aid readability; avoid redundant types where inference is obvious.
- Keep log output structured and consistent with the surrounding codebase.

### Generated code
- Do not edit generated code (e.g. generated protobuf/Route sources, `build/` outputs) by hand.
- Keep generated sources excluded from manual formatting and lint cleanup.
- Regenerate through the documented generator task, not by hand.

### File creation
- Use `java.nio.file.Path` (or `kotlin.io.path` extensions) rather than legacy `java.io.File` where practical.
- Always close/flush streams (use `.use { }` for `Closeable` resources).
- Always specify text encoding explicitly (e.g. `Charsets.UTF_8`).
- Create parent directories before writing (`File(...).parentFile?.mkdirs()` / `Files.createDirectories`).
- Handle `IOException` gracefully — do not let a failed write silently corrupt state.

### When to create a new class
- Encapsulate state and behavior together.
- Multiple independent instances are needed.
- Customizing via inheritance or composition.
- Lifecycle management is required (setup/cleanup).

### When to split to a new file
- File exceeds ~400-500 lines.
- Different abstraction layers (I/O vs business logic vs presentation).
- Public vs private separation.
- One public class or cohesive function group per file.

### Single responsibility
- Class: one reason to change.
- Function: do one thing at one abstraction level.
- Module: one domain concept per file.
- Keep parsing, storage, business logic, and presentation separate.

### Silent failures — zero tolerance
- Never return `null`, empty collections, or silently skip processing when a required file/resource/config is missing.
- Never swallow exceptions and return an empty/default result without logging or propagating.
- Never silently ignore mismatched key formats or missing config values; fail fast with a clear error.
- If a file is expected but missing, surface a clear error including the path.
- If a config key does not resolve, surface a clear error naming the expected key.

### Comments
- Do not write comments. Code should be self-documenting through clear naming.
- A comment that explains what a method does signals a weak name: rename the method so the comment becomes redundant, then remove the comment.

### Violations to report
- language of runtime text and user-visible copy (English-only; UI strings read from resources, never inlined)
