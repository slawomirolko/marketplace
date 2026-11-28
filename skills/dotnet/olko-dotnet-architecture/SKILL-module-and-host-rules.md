# Olko Dotnet Architecture — Module and Host Rules
Part of [SKILL.md](./SKILL.md).

## Default .NET architecture rules

Apply these defaults unless config, adapter, or project docs override them.

### Configuration
- Keep setting defaults in the base `appsettings*.json` file for the host.
- Add values to `appsettings.Development.json` or `appsettings.Test.json` only when intentionally overriding the base value for that environment.
- Do not put default values into settings record types.
- If a config key does not resolve to a value, fail fast with an `InvalidOperationException` that names the missing key.
- Do not silently ignore mismatched key formats or missing config sections.

### Identity and boundaries
- Use `Guid` for IDs except enums.
- Generate new IDs with `Guid.CreateVersion7()`.
- Organize code by feature slice and sub-slice folders, not generic layer blobs.
- Keep feature namespaces aligned with the feature folder tree.
- Treat each domain application project as a bounded module inside a modular monolith.
- Keep domain application modules isolated from each other.
- Runtime modules should communicate through contracts, application service interfaces, Unit of Work orchestration, or messaging.
- Host projects are composition roots. They wire modules together and delegate behavior instead of holding business rules.
- Keep hosts thin and use them only as composition roots for dependency injection, configuration, endpoint wiring, hosted services, and transport setup.
- Keep shared abstractions small, business-neutral, and stable.
- Do not add direct runtime references from one domain application module to another.
- Do not use `Shared` as a hidden dependency bucket for module-specific behavior.
- Do not cross module boundaries by reaching into another module's internals, repositories, or EF configuration.
- Do not bypass module boundaries through repositories, EF configuration, or another module's internals.
- Use integration messages for workflows that cross module or host boundaries.
- Use contracts and application services for in-process orchestration when the workflow must stay synchronous.
- Keep module-specific DTOs, validators, domain methods, and repositories inside the owning module.
- When a workflow touches multiple tables or modules, orchestrate it from an application service, Unit of Work, saga, or host-level workflow.
- Do not let a single repository coordinate cross-module behavior.
- Do not move domain rules into host startup, controllers, or message transport setup.
- Do not expose persistence entities directly in API responses; map to DTOs.
- Do not use SignalR by default; prefer the project's documented realtime/messaging transports.

### Layer defaults
- Application projects should be divided into vertical slices.
- Prefer feature slices and sub-slices in folder structure.
- Shared behavior used by multiple apps/APIs should live in a documented shared area, not duplicated across slices.
- Keep one contracts area for shared message contracts and integration message types when the project uses shared contracts.
- Application layer should define service interfaces, service implementations, repository interfaces, application DTOs, and domain logic unless project docs split these differently.
- Application layer should expose one explicit application DI extension, such as `AddApplication(this IServiceCollection services)`.
- Keep DI extension registration granular per vertical slice so settings stay isolated.
- Call application registration explicitly in host startup.
- Every service class should have its own interface.
- Register services in DI by interface and consume interfaces in constructors where practical.
- Do not introduce concrete-only service classes without an interface.
- Persistence layer should contain DbContext, EF Core configuration, migrations, and repository implementations that depend on DbContext.
- Persistence layer should expose one explicit persistence DI extension, such as `AddPersistence(this IServiceCollection services, IConfiguration configuration)`.
- Infrastructure layer should contain external clients, infrastructure DTOs/mappers, settings classes, messaging setup, and external-system wiring.
- Infrastructure setup should be exposed through explicit extension methods.
- API/host layer should contain endpoints, background services, startup configuration, and minimal business logic.

### Dependency direction
- API/host layers may reference Application and Infrastructure.
- Application defines interfaces.
- Application must not reference API/host or Infrastructure.
- Application must stay free of API, Infrastructure, and Persistence dependencies.
- Infrastructure may implement Application abstractions when project docs use that pattern.

### Reliability
- Never return `null`, empty collections, default values, or silently skip processing when a required file/resource/config is missing.
- Never swallow exceptions and return an empty/default result without logging or throwing.
- If an expected file is missing, throw `FileNotFoundException` with the path in the message.
- If a key format convention is required, make the result immediately verifiable with a test.

### EF Core architecture
- Configure models using `IEntityTypeConfiguration<T>` where `T` is the application model.
- Keep one configuration class per entity in `Persistence/Configurations/` unless project docs use another convention.
- Database entity/application models should be plain C# classes without artificial `Entity` suffixes unless docs require suffixes.
- Persistence models should mirror the documented application model structure when the project uses shared application models.
- Register configurations with `modelBuilder.ApplyConfigurationsFromAssembly(typeof(DbContext).Assembly)` in `OnModelCreating`.
- Apply global query filters for soft-delete when the model supports soft-delete.
- Generate EF migrations with `dotnet ef migrations add`; do not hand-write migration files.
- Review generated migrations before applying and confirm no unintended table/column drops.
- Roll back incorrect unapplied migrations with `dotnet ef migrations remove`.
- Use `Database.Migrate()` only to apply existing migrations at startup, not as a migration-generation workflow.
- Keep a design-time `DbContext` factory available so `dotnet ef` can discover the context.
- Do not use synchronous EF Core I/O such as `.ToList()` or `.First()` in async-capable paths.
- Do not use deprecated Entity Framework patterns from legacy EF.

### ASP.NET Core API
- Prefer `WebApplicationBuilder` and `WebApplication`; avoid new `Startup`/`WebHost` patterns.
- Use Minimal API route groups for endpoint organization.
- Use typed HTTP clients or wrapper client classes instead of injecting raw `HttpClient` directly.
- Use the Options pattern with `IOptions<T>` / validated options for configuration.
- Use `AddProblemDetails()`, `AddExceptionHandler<T>()`, and `UseExceptionHandler()` in the API layer.
- Map known exceptions to RFC 7807 problem details.
- Use FluentValidation with endpoint filters or pipeline behaviors when validation is needed.
- Use health checks with `AddHealthChecks()` and `MapHealthChecks("/health")`.
- Use database health probes such as `AddDbContextCheck<T>()` when a database is part of the service.
- Do not use synchronous I/O in API endpoints.
- For pipeline order, dependency-injection lifetimes, API results, background work, gRPC contracts, operations, and upgrades, apply `references/aspnet-core.md`.

### Messaging
- Keep shared transport and bus defaults centralized in Infrastructure.
- Use one shared messaging extension method for all .NET hosts when registration is reusable.
- Pass host-specific transport settings, consumers, handlers, and schedules from each host startup when needed.
- Keep common messaging resource settings consistent across services, including broker URI, durable transport defaults, and serialization conventions.
- Document every cross-service saga path using `service -> message -> queue -> consumer`.
- Do not duplicate full messaging setup in each host unless a host has a genuinely unique requirement.
- Do not place transport orchestration or broker wiring in Application layer code.
- Prefer thin host startup calls that delegate to shared Infrastructure messaging extensions.

### OpenTelemetry
- Keep OpenTelemetry setup centralized in Infrastructure.
- Use one shared extension method for all .NET hosts when setup is reusable.
- Pass `serviceName` from each host startup and add only host-specific options there if needed.
- Include messaging instrumentation in the shared extension when the host uses message routing.
- Keep common resource tags consistent across services, including service name, environment, and version.
- Do not duplicate full telemetry setup in each host unless a host has a genuinely unique requirement.
- Do not place telemetry orchestration or exporter wiring in Application layer code.
- Every service should have instrumentation attached.
