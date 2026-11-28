# Olko Dotnet Architecture — Integration and Model Rules
Part of [SKILL.md](./SKILL.md).

### Prompt centralization
- When `dotnetPromptHelperPath` is configured, store prompt text used in `.cs` files in that helper.
- Reuse prompt constants/builders from the configured prompt helper instead of duplicating prompt strings in services/clients.
- Keep prompt normalization helpers centralized when project docs define one.
- Do not declare prompt literals outside the configured helper unless explicitly requested.

### HTTP clients
- Use typed HTTP clients or wrapper client classes instead of injecting raw `HttpClient` directly into services.
- Register typed clients with `AddHttpClient<Interface, Implementation>`.
- Each external client should have its own registration extension method.
- Keep client setup in Infrastructure.
- Call client extension methods explicitly from host startup unless project docs centralize them.
- Use Polly policies for retry logic.
- Do not implement retry behavior with manual loops, recursive retries, or custom delay logic when Polly can be used.
- Do not introduce adapter patterns for clients unless project docs require them.
- HTTP client methods must throw on failure, not return `null`.
- Do not swallow `HttpRequestException` or transient failures.
- Add diagnostic context to exceptions, such as model name, chunk count, prompt size, URL purpose, or operation name.

### Serialization and DTOs
- Application layer models should not have `System.Text.Json.Serialization` attributes.
- Put serialization attributes on Infrastructure/API DTOs.
- Use mapper extension methods to convert Infrastructure DTOs to Application models.
- Keep serialization concerns isolated outside Application.

### Package management
- When Central Package Management is enabled, keep NuGet versions in the root `Directory.Packages.props`.
- Do not put `Version=` on `PackageReference` entries in `.csproj` files when CPM is enabled.
- Add package versions with `<PackageVersion Include="..." Version="..." />` and versionless `PackageReference` entries.
- Keep `PackageVersion` entries alphabetically sorted within the `ItemGroup`.
- Bump packages by editing `Directory.Packages.props` only.
- When upgrading a framework family, update related package versions together.
- Do not introduce per-project `Directory.Packages.props` files when the repo standard is one root file.

### Aggregate and slice rules
- Each domain application module is a bounded slice and should organize internals by feature sub-slice.
- Cross-aggregate references should use identity references such as `Guid <Aggregate>Id`, not navigation properties.
- Cross-aggregate lookups should go through the owning module's repository.
- Child entities should be added only through root methods, not constructed standalone and attached.
- Aggregate root methods should enforce invariants.
- Repository interfaces for a slice should live inside that slice's module, not a global repositories bucket.
- Do not let child entities reference sibling children directly.

### Application models and errors
- Static factory methods in models should return `ErrorOr<TModel>` when validation/domain failure can occur.
- Use a single `Create(..., Guid? id = null)` factory pattern for Guid-based models.
- Do not add parallel `CreateFrom(...)` factories unless project docs require them.
- If a business model property changes, add/update a domain method on the model to perform that change.
- Persist model state changes through Unit of Work / `SaveChangesAsync`, not ad-hoc setters or direct external mutation.
- Do not throw exceptions for validation/domain errors from model factory methods; return `ErrorOr` errors.
- Use `ErrorOr<T>` for expected/domain/application errors in Application services and domain logic.
- Reserve exceptions for technical failures and unexpected runtime faults.
- Application models should set values through factory/domain methods, not public mutable setters.
- Prefer private constructors plus static factories that enforce invariants.
- Use FluentValidation for .NET application validation when validation rules are needed.
- Keep HTTP exception handling in the API layer, not Application.

### Security
- Security rules: see `olko-dotnet-security`.

### Startup validation and settings flow
- Startup validation for external prerequisites must fail fast.
- Use project-specific custom exceptions for missing prerequisites when docs require custom exception types.
- Custom exceptions should extend appropriate system exception types such as `InvalidOperationException`.
- Keep startup validation logic in the outer layer or Infrastructure, not Application.
- Do not use settings types directly inside Application services.
- Application logic should receive configurable values through explicit method arguments, request objects, or parameter objects.
- Settings binding should stay in the outer layer.
- Keep default values in base appsettings files.
- Use environment-specific appsettings files only for overrides.
- Do not add default values inside settings record types.

### Project naming
- If `dotnetProjectPrefix` is configured, every project in the solution and its root namespace must start with that prefix.
- Do not create .NET projects without the configured project prefix.

### Sagas
- Saga handlers should return messages wrapped in `ErrorOr<TMessage>` when the saga can fail.
- Do not return raw saga messages when a `ErrorOr<TMessage>` result is needed.
- Use `ILogger<TSaga>` in saga handlers so log categories align with the saga type.
- Every saga should emit instrumentation via `ActivitySource` and tag correlation values such as `workflow.saga_id`.
- Saga messages should inherit a shared workflow message base that carries correlation and saga ID when the project has that base type.
- Saga completion messages with payloads should expose a concrete saga-specific result type.
- `WorkflowSagaMessage<T>` type parameters should be dedicated record types, even when empty.
- Do not use catch-all message payload types when a specific saga payload record can be defined.
- Keep saga timeout values in configuration, not hardcoded in handlers or saga classes.
- Register saga listeners and publishers explicitly in host setup.
- When serializing `ErrorOr<T>`, keep an explicit wrapper shape with `isError`, `value`, and `errors`.
- Completed saga messages should use the project-standard completed result type when one is documented.
- Do not create saga-specific completed result records when the project standard requires one shared completed result.
- Do not attach domain payloads to completed message results when the project standard limits results to notification metadata.

### External references
- If repo docs reference dedicated gRPC, Docker, embedding/vector database, or secret-management docs, read those docs before checking related files.
- Apply those docs as higher-priority project rules.

### Smart enums
- Smart enum types should be records with private setters on instance properties.
- Smart enum types should expose hardcoded ID, hardcoded name, `FromId(int)`, `FromName(string)`, and public readonly `All`.
- Back `All` with readonly static instances only.
- Keep smart enum names short and domain-specific.
