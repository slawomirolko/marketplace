# Olko Project Architecture — Project Architecture Rules
Part of [SKILL.md](./SKILL.md).

## Default project architecture rules

Apply these defaults unless config, adapter, or project docs override them.

### Top-level separation
- `apps/` holds runnable applications (e.g. api, web, mobile). Each entry is an independently buildable unit.
- `services/` holds standalone deployable services. A service may use a different stack from the apps; keep one deployable per top-level entry.
- `platform/` holds shared, cross-cutting platform assets consumed by apps and services: contracts (DTOs/events/OpenAPI/proto), workflows (cross-module/cross-service processes), messaging (queues/events/topics), auth, and shared utilities.
- `docs/`, `infrastructure/`, `tests/`, `tools/`, `playground/`, `examples/` are supporting tops; do not put application/service business logic in them.
- Do not mix concerns across tops: runnables in `apps/`, deployables in `services/`, shared contracts in `platform/`.
- A React Native app is a runnable application surface, whether its JavaScript workspace package is colocated with other apps/packages or its Android/iOS projects live inside the app directory. Do not classify each native platform directory as a separate deployable service.

### Package-manager workspaces and React Native apps
- Resolve the repository root, package-manager workspace root, app roots, and shared package roots separately. Read the active package manager's workspace manifest and each relevant `package.json`; do not assume a fixed `apps/` or `packages/` layout.
- Each app/shared package must declare its direct dependencies and own scripts. Do not rely on accidental dependency hoisting or run app-specific build/release commands from the wrong root.
- Shared packages expose intentional public APIs and must not import app internals. Keep platform-neutral packages free of browser/Node-only APIs unless their contract explicitly supports those runtimes.
- For React Native, check one compatible `react`/`react-native` instance per app, duplicate native modules, package-manager resolution, codegen/autolinking, and Metro configuration together. Preserve the installed framework's default Metro config; apply workspace overrides only when required by that version/toolchain.
- Check that shared packages consumed by a mobile app are visible to Metro and native build/autolinking, and that each app remains independently buildable. Workspace package sharing must not create app-to-app source imports or dependency cycles.
- Expo/EAS commands and app config belong to each app root unless project docs establish another arrangement. Bare React Native Gradle/CocoaPods scripts must resolve workspace dependencies from the documented roots.

### DDD module layering
- Inside a modular app (e.g. `apps/api/modules/<module>/`), keep one directory per layer: `api`, `application`, `domain`, `infrastructure`, `contracts`.
- `domain` and `contracts` have no outbound dependencies on other layers. They depend only on themselves and on `platform/` shared primitives.
- `application` depends on `domain` and `contracts`. It orchestrates use cases but does not know transport details.
- `api` (transport/HTTP/gRPC) and `infrastructure` (persistence, external clients) depend on `application` and `domain`; they implement interfaces declared in `application` or `domain`.
- `contracts` is the single source for the module's DTOs/events consumed by other modules or services.
- Do not put infrastructure concerns (DB, HTTP, third-party clients) in `domain`. Do not put domain/business logic in `api` transport or CLI adapters.
- Do not skip layers — `api` must not call `infrastructure` directly bypassing `application` unless the project explicitly adopts a thinner model and docs say so.

### Dependency direction
- `apps/*` and `services/*` depend on `platform/*`. `platform/*` never depends on a specific app or service.
- Modules within an app do not depend on each other directly except through `contracts` or a shared module. Cross-module communication goes through `platform/contracts` + `platform/messaging` (or the documented workflow path), not through direct internal imports.
- A service must not depend on another service's internals; services integrate through `platform/contracts` and `platform/messaging`.
- Do not introduce cycles between modules, services, or layers.

### Cross-surface communication
- Cross-module and cross-service communication flows through `platform/contracts` (DTOs/events) and `platform/messaging` (queues/topics), coordinated by `platform/workflows` for multi-step processes.
- Do not duplicate contract definitions across surfaces; `platform/contracts` is the single source.
- Do not reimplement platform transport inside a module or service.

### Shared code and duplication
- Put genuinely shared code in `platform/shared` (cross-app/service) or the app's own `shared/` (app-wide). Do not duplicate shared logic across modules/services.
- Do not copy-paste a contract or utility into a second surface; reference the single source.

### Independent buildability
- Each app and service is independently buildable and testable from its own root using the documented tooling.
- Do not couple two apps/services such that one cannot build without the other's sources, except through published `platform/contracts`.

### The ai/ subtree
- Keep AI context under `ai/` split into `context/`, `skills/`, `prompts/`, `templates/`.
- `ai/context/` holds `global.md` (cross-cutting) plus one file per major surface; `ai/skills/` holds one skill directory per surface plus cross-cutting design skills.
- Keep the `ai/` tree in sync with the codebase surfaces (one context file + skill per real app/service surface; no stale artifacts for removed surfaces).
- Delegate the detailed `ai/` checks to `olko-ai-architecture` when declared in `uses`.

### Tests placement
- Cross-cutting integration, contract, and e2e tests live under `tests/` (integration, contract, e2e).
- Module/app-local unit tests live with the module or app, not under the top-level `tests/`.

### Docs placement
- Keep architecture records, ADRs, and comparisons under `docs/` (architecture, adr, comparisons, business).
- Do not put architecture rules in ad-hoc README files scattered across the tree; keep a discoverable `docs/architecture` home.
