# Olko Docker Style — Docker Conventions
Part of [SKILL.md](./SKILL.md).

## Marketplace defaults

Use these defaults only when config, adapter, or project docs do not override them.

### Dockerfile conventions
- Application Dockerfiles for .NET services must use multi-stage builds: SDK image for build/publish and ASP.NET runtime image for execution.
- Separate build dependencies from runtime dependencies.
- Do not leave the SDK image in the final runtime stage.
- Pin every base image to a specific tag. Do not use `latest`.
- .NET production runtime images should use `mcr.microsoft.com/dotnet/aspnet:<version>`, not SDK.
- Copy dependency metadata before source code for layer caching: `Directory.Packages.props`, project files, restore, then `COPY . .`, then publish.
- Do not run `COPY . .` before dependency restore when the project can restore from copied metadata.
- Runtime stage must run as a non-root user. Create or select a dedicated runtime user and set `USER` before `ENTRYPOINT`.
- Every production application Dockerfile must include `HEALTHCHECK`.
- HTTP apps should use the documented health endpoint, defaulting to `/health` when docs do not specify one.
- Use exec-form `ENTRYPOINT`, for example `["dotnet", "App.dll"]`.
- Do not use shell-form `ENTRYPOINT`.
- Install only runtime packages that are strictly needed.
- Chain package install cleanup: `apt-get update && apt-get install -y --no-install-recommends ... && rm -rf /var/lib/apt/lists/*`.
- Use `COPY` instead of `ADD` unless the side effects of `ADD` are explicitly required and documented.
- Do not hardcode secrets or environment-specific config values in Dockerfiles.
- Do not add explanatory or narration comments to Dockerfiles; keep the file comment-free unless an instruction is unsafe or non-obvious without one.

### .dockerignore conventions
- Root `.dockerignore` should exclude Git history and CI metadata: `.git/`, `.github/`.
- Exclude secret material: `.env`, `*.env`, `secrets.dev.yaml`.
- Exclude build artifacts and dependency caches: `bin/`, `obj/`, `node_modules/`, `testresults/`, `TestResults/`, `__pycache__/`, `.venv/`, `.pytest_cache/`.
- Exclude Compose and Dockerfile definitions from app build contexts unless docs require them.
- Exclude non-build documentation/config such as `README.md`, `LICENSE`, and `NuGet.Config` unless needed for restore/build.
- Exclude `.dockerignore` itself when the project docs require a minimal context.
- Do not allow secrets into any Docker build context.

### Docker Compose conventions
- Secrets must live in the root `.env` or documented secret store, not hardcoded in Compose `environment` blocks.
- Services that need secrets should reference `env_file: ./.env`.
- Non-secret defaults may remain in `environment`.
- HTTP services should have Compose-level `healthcheck`.
- Infrastructure services should use native health checks such as `pg_isready` or `rabbitmq-diagnostics`.
- `depends_on` should use `condition: service_healthy` when startup order depends on readiness.
- Slow-boot services should set `start_period`.
- Services should set `restart: unless-stopped` unless docs require another policy.
- Browser/scraping services should set `shm_size: 2gb` when docs identify them as browser workloads.
- Use named volumes for persistent data.
- Bind-mounted config files should be read-only with `:ro`.
- Use Compose service names for container-to-container communication.
- Use `host.docker.internal` only for container-to-host callbacks.
- Do not hardcode IP addresses in Compose or service configuration.
- Map only necessary ports to the host.
- Do not add explanatory or narration comments to Compose files; keep the file comment-free unless a service definition is unsafe or non-obvious without one.
