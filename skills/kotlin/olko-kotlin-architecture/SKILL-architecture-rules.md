# Olko Kotlin Architecture — Architecture Rules
Part of [SKILL.md](./SKILL.md).

## Default Kotlin architecture rules

Apply these defaults unless config, adapter, or project docs override them.

### Layout
- Keep Kotlin implementation code under a documented source root (e.g. `app/src/main/java/<package>/` or `app/src/main/kotlin/<package>/`).
- Keep unit tests under `app/src/test/` and instrumentation tests under `app/src/androidTest/`; mirror the main package structure in both.
- Keep generated code (generated protobuf, generated Compose previews artifacts, `build/` outputs) under generated directories; do not hand-edit it.
- Keep a single-activity Compose host; add new screens as `@Composable` functions in their own files under `ui/screens/`.
- Do not duplicate shared contract definitions across modules; keep one source of truth per type.

### Architecture pattern
- Follow MVVM: a `ViewModel` exposes immutable UI state (typically `StateFlow<UiState>`); Compose screens observe it.
- Keep business logic in `ViewModel`s (or a documented repository layer when the project adopts one); do not put business logic in composables.
- Do not make direct API/network calls from composables — route them through a `ViewModel` or repository.
- Keep UI state as sealed classes/interfaces for restricted states (e.g. `Loading` / `Success` / `Error`).
- Hoist state: state flows down, events flow up. Stateless composables for previews where useful.

### Networking and external-service client configuration
- Keep one networking singleton (e.g. an `ApiClient` `object`) that constructs the OkHttp + Retrofit instance once, lazily.
- Keep authentication centralized in a single interceptor (e.g. `AuthInterceptor`) attached at the client setup point; do not scatter auth headers across call sites.
- Retrofit interface methods should return `Response<T>` or `Result<T>` — never a raw `T` without error handling.
- Do not catch network errors silently; propagate them to the `ViewModel` so the UI can render an error state.
- Keep external-service client configuration (base URLs, headers, auth, timeouts) centralized in a settings/config object that reads documented sources; do not hardcode connection details in business logic.
- Keep a passing instrumentation test that exercises the real external-service path as confirmation the full auth/connection chain works. Do not modify external-service infrastructure (URLs, endpoints, auth, headers) when that test passes; only investigate when it fails.

### Gradle, build, and dependency management
- Use Gradle Kotlin DSL (`.kts`) and the committed Gradle wrapper (`./gradlew`); do not rely on system-installed Gradle.
- Keep dependency versions in a version catalog (`gradle/libs.versions.toml`) for multi-module projects; do not scatter hardcoded version strings across build files.
- Default to `implementation`; use `api` only when a dependency type appears in public signatures; `testImplementation` / `androidTestImplementation` / `debugImplementation` for the matching source sets; `runtimeOnly` / `compileOnly` where appropriate.
- Keep build optimization flags in `gradle.properties` (parallel, caching, daemon; daemon disabled in short-lived CI environments).
- Keep `local.properties` (e.g. `sdk.dir`) uncommitted and machine-local.

### API boundary
- Map entities to dedicated response DTOs at the API boundary; never return or surface internal entities directly.

### Security
- Security rules: see `olko-kotlin-security`.

### Observability and logging
- Route logging through a documented logger or a thin wrapper; do not scatter raw `println` or ad-hoc log calls in business logic.
- Give each long-running component a stable identity for logs/traces when the project adopts tracing.

### Module organization
- Keep API/transport code in a `data/api` (or documented data) layer.
- Keep authentication code in a dedicated `auth` (or documented) layer.
- Keep screen composables under `ui/screens`, navigation under `ui/navigation`, themes under `ui/theme`, and view models under `ui/viewmodel` (or the documented equivalents).
- Consume API inputs from the system boundary; do not reimplement boundary transport inside `ViewModel` business logic.

### Maintenance
- Regenerate generated code through the documented generator task, not by hand.
- Keep build markdown docs out of automated generation unless explicitly requested.
- See the project's architecture docs for connection and endpoint setup.
