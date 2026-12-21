# Olko Python Style — Style Rules
Part of [SKILL.md](./SKILL.md).

## Default Python style rules

Apply these defaults unless config, adapter, or project docs override them.
Also apply the `olko-design-rules` catalogue to the changed lines: its design rules and code rules.

### Functions and type hints
- Keep functions short and focused on one responsibility.
- Prefer explicit type hints on public functions and methods.
- Prefer explicit `async` methods for gRPC and network I/O.
- Do not mutate shared input dictionaries unless the contract says mutation is expected.
- Keep log output structured and consistent with the surrounding codebase.
- Write identifiers, comments, docstrings, log messages, exception messages and tracing span/attribute names in English. Documentation files may follow the project's documentation language; runtime text never does.
- Raise exceptions with an English message that names the missing resource, key or value; never emit a non-English log line or span attribute.
- Keep test names, fixtures and test data English-only.

### Generated code
- Do not edit generated gRPC stubs by hand (e.g. `*_pb2.py`, `*_pb2_grpc.py`).
- Keep generated stubs excluded from manual formatting and lint cleanup.
- Regenerate stubs through the documented generator script, not by hand.

### File creation
- Use `pathlib.Path` instead of `os.path`.
- Always use a `with` statement for file operations.
- Always specify `encoding="utf-8"` explicitly.
- Create parent directories with `mkdir(parents=True, exist_ok=True)`.
- Use atomic writes (temp file + rename) for critical data.
- Handle `OSError` exceptions gracefully.

### When to create a new class
- Encapsulate state and behavior together.
- Multiple independent instances are needed.
- Customizing via inheritance or composition.
- Lifecycle management is required (setup/cleanup).

### When to split to a new file
- File exceeds 300-500 lines.
- Different abstraction layers (I/O vs business logic vs presentation).
- Public vs private separation.
- Avoiding circular imports.
- One public class or cohesive function group per file.

### Mapping and request boundaries
- A mapper, converter, serializer or presenter translates fields only: never read the clock, call a service/resolver/repository, apply defaults or clamps, do math, or branch inside it; compute those values in the calling service and pass them in.
- Keep endpoints, route handlers and gRPC methods thin: bind parameters, call an `I*ReadService`-style read service/use case once, and map its result. Never load directly (repository/unit of work/ORM), compose or filter collections, apply defaults/clamps, branch with `if`/`else`/`switch`/ternary, loop, or construct response DTOs in the handler.
- A request/response model or DTO with more than 10 top-level fields must nest related fields into sub-models of at most 10 fields each.

### Single responsibility
- Class: one reason to change.
- Function: do one thing at one abstraction level.
- A comment that explains what a method does signals a weak name: rename the method so the comment becomes redundant, then remove the comment.
- Module: one domain concept per file.
- Split when there are multiple answers to "what would make me edit this code?".
- Keep parsing, storage, business logic, and presentation separate.

### Resource lifecycle
- Give each long-lived resource (DB connection/pool, checkpointer/saver, HTTP client, background task) one lifecycle owner: build it once per process or per documented unit of work and close it in the same module (context manager, lifespan shutdown, or `finally`) — an owner with no close path is a finding.
- Never build a long-lived resource inside a request/handler/read path — including through an injected builder/factory invoked there; the injectable seam yields an instance, not a builder. A resource confined to the request/scope (opened and discarded there) is not long-lived. "Long-lived" is decided by the resource's documented/retained lifetime, never by how long the object happens to survive; for a resource documented as scoped to one unit of work — a request, a call, or a run — that unit of work IS the scope.

### Silent failures — zero tolerance
- Never return `None`, empty dicts, empty lists, or silently skip processing when a required file/resource/config is missing.
- Never swallow exceptions and return an empty/default result without logging or raising.
- Never silently ignore mismatched key formats or missing env vars; fail fast with a clear error message.
- If a file is expected but missing, raise `FileNotFoundError` with the path in the message.
- If an env var or config key does not resolve, raise `ValueError` explaining which key was expected.
- If a key format convention (e.g. `__` to `:` mapping) is required, the result must be immediately verifiable; write a test that breaks when the mapping is missing.

### Violations to report
- exception/logging conventions and the language of runtime text (English-only logs, spans, docstrings, comments)
