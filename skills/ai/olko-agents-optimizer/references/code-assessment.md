# Code Assessment Checklist

Systematic process for assessing code optimization, extension, and error prediction opportunities. Findings that are non-obvious and operationally significant become gotcha candidates for the context file. Use alongside [`gotcha-mining.md`](gotcha-mining.md) during Step 2b. Categories 4 to 7 also name the boundary cases that Step 2d runs. The Grep patterns cover .NET, JavaScript/Node, shell and agent instruction files; run every category on every source type.

## Assessment Process

1. Identify the mechanism's core modules (entry points, data access, external calls)
2. For each module, scan using the category checklists below
3. For each finding, ask: "Would an agent get this wrong without being told?" and "Is this already documented?"
4. Only non-obvious findings that change agent behavior belong in the context file — the rest are code improvement opportunities, not documentation

## Category 1: Optimization Opportunities

Code patterns that waste resources or miss performance opportunities.

**Grep patterns:**
```
\.Result|\.Wait\(\)|\.GetAwaiter\(\)\.GetResult\(\)   → sync over async (blocking)
async\s+void                                          → async void (exception swallowing)
\.ToList\(\)|\.ToArray\(\)|\.ToListAsync\(\)           → materialization points (check for N+1)
foreach.*DbContext|foreach.*\.Query|foreach.*Select    → N+1 query suspicion
SELECT\s+\*|FromSqlRaw                                 → over-fetching
new\s+List<|new\s+Dictionary<|new\s+HashSet<           → allocations in hot paths
\.Add\(|\.AddRange\(|\.SaveChanges\(\)                  → individual saves (batch candidates)
\.FirstOrDefault\(|\.SingleOrDefault\(|\.Find\(\)       → repeated lookups (caching candidates)
```

**What to look for:**
- Redundant queries or round-trips — same data fetched multiple times in one flow
- Missing caching opportunities — repeated expensive lookups that don't change within a request
- Over-fetching or N+1 problems — queries inside loops, `.Include()` vs explicit load
- Unnecessary allocations or serialization — new collections created but not needed
- Opportunities to batch operations — individual `SaveChanges` calls that could be one transaction
- Async/await patterns that could be improved — `.Result`, `.Wait()`, `async void`, missing `ConfigureAwait`

**What to document vs fix:**
- Document in context file: non-obvious performance constraint (e.g., "batch size must be ≤500 due to pg parameter limit")
- Fix in code: obvious N+1, missing cache, sync-over-async

## Category 2: Extension Opportunities

Places where the mechanism could be generalized or is artificially constrained.

**Grep patterns:**
```
const\s+\d+|static\s+readonly\s+\w+\s+=\s+"[^"]*"     → hardcoded values (config candidates)
if\s+\(.*==\s*"[^"]*"\)|switch\s*\(\w+\.\w+\)          → hardcoded branching (strategy candidates)
new\s+\w+Handler\(|new\s+\w+Service\(|new\s+\w+Client\(  → direct instantiation (DI candidates)
//\s*TODO|//\s*FIXME|//\s*HACK|//\s*DEPRECATED         → flagged extension points
```

**What to look for:**
- Places where the mechanism could be generalized to support new use cases
- Hardcoded values that could become configuration-driven (limits, thresholds, URLs, intervals)
- Single-class responsibilities that could be extracted into plugins/strategies
- Missing telemetry or observability hooks (no metrics, no tracing, no structured logging)

**What to document vs fix:**
- Document in context file: non-obvious extension contract (e.g., "new commodity types must register in `CommoditySmartEnum` AND `proto` enum")
- Fix in code: extract hardcoded constant to config, add missing telemetry

## Category 3: Error Prediction

Potential failure points that are not obvious from reading the code in isolation.

**Grep patterns:**
```
catch\s*\(\s*\)|catch\s*\(\s*Exception\s*\)             → broad catch (swallowed errors)
try\s*\{.*\}\s*catch.*\{.*\}                             → error handling scope
timeout|Timeout|TIMEOUT                                  → timeout values (check for exhaustion)
retry|Retry|Polly|AddRetry                               → retry policies (check for exhaustion)
\.SendAsync|\.PostAsync|\.GetAsync                       → external HTTP calls
\.Publish\(|\.Send\(|\.Produce\(                         → message publishing (idempotency check)
Guid\.NewGuid|Guid\.CreateVersion7|Random\.              → ID generation (collision/dedup check)
```

**What to look for:**
- External dependency unavailability — HTTP, gRPC, message broker, database; what happens when they're down?
- Timeouts and retry exhaustion — outer timeout vs inner retry, does the caller handle exhaustion?
- Data inconsistency across bounded contexts — saga timeouts, orphaned state, partial writes
- Race conditions or concurrency issues — shared state, missing locks, optimistic concurrency
- Missing input validation — assumptions about external input not enforced at boundary
- Saga timeout or orphaned state risks — what happens when a saga times out mid-flow?
- Configuration misconfiguration — missing keys, wrong environment, silent defaults
- Resource exhaustion — connection pool limits, memory for large payloads, file handle limits
- Poison message handling gaps — what happens when a message can't be deserialized?
- Idempotency gaps for duplicate messages — does the handler dedupe?

For each predicted error, describe:
- The scenario that triggers it
- The current handling (or lack thereof)
- The blast radius

**What to document vs fix:**
- Document in context file: non-obvious error contract (e.g., "saga timeout leaves `PendingDecision` rows stuck — `StuckDecisionCleanupService` must run")
- Fix in code: missing validation, missing retry, broad catch swallowing errors

## Category 4: Security

Command allowlists, hooks and scripts that take paths or commands from a caller. A regex that names a trusted script is not a trust check.

**Grep patterns:**
```
\^node|\^code|\^git|\^bash|\.test\(command\)|allow(ed|list)\s*=   → command allowlist (option injection, lookalike paths)
child_process|\bexec(Sync)?\(|\bspawn(Sync)?\(                     → process launch (argument and option injection)
eval\(|new Function\(|--eval|--require                             → code execution from input
process\.argv|tool_input                                           → caller-controlled input (paths, commands)
```

**What to look for:**
- An allowlist regex that accepts runtime options before the script (`node --eval=...`, `node -e`, `--require`) or any path that only contains the trusted folder name (`/tmp/x/<plugin>/scripts/<name>.js`)
- Script paths compared as text instead of resolved to the real trusted file
- Shell metacharacters (`;`, `&&`, `|`, `$()`, backticks) accepted inside quoted arguments
- Paths from arguments used without a check that they stay inside the expected folder

**Boundary cases to run (Step 2d):** option injection, lookalike path, chained command; each must be blocked.

## Category 5: Side Effects and Ordering

Writes that happen before the user approves, before the work succeeds, or in an order that a cancel or failure leaves half done.

**Grep patterns:**
```
AskUserQuestion|approv|confirm|cancel                              → approval or cancel gate: list every write before it
writeFileSync\(|appendFileSync\(|renameSync\(|\bINSERT\b|\bUPDATE\b → state writes (watermark, cursor, last-run marker)
last.?(check|run|seen)|watermark|cursor|checkpoint                 → progress markers
```

**What to look for:**
- A progress marker (last check, cursor, watermark, `processed` list) written before the approval gate or before the work it marks is done
- A cancel or failure path after a write: does the next run skip items that were never processed?
- Two writes that must change together but are not in one transaction or one file write

**Boundary cases to run (Step 2d):** run up to the gate, cancel; run, fail in the middle; then run again and check that no item is skipped.

## Category 6: Text Transformation Boundaries

Code that splits, filters or rewrites Markdown, logs or other text by anchors and line patterns.

**Grep patterns:**
```
\bsplit\(|splitAt\(|\.slice\(|\.substring\(                        → block splitting (first, last and partial block)
\.filter\(|\.splice\(|\bdelete |\.has\(                             → item removal (references left to removed ids)
\.replace\(.*\/g|matchAll\(                                        → global rewrite (unrelated matches)
```

**What to look for:**
- The last block also carries the trailing sections (the next heading level up); removing the block removes them too
- A parent that keeps some children: its own summary, links, counts and lists still name the removed children
- Lists in other sections (tables of contents, same-issue lists, indexes) that still name removed items
- Fixtures in the tests that only remove the first item, or only whole parents

**Boundary cases to run (Step 2d):** remove the first, the last and a partial item; then check that every anchor that a link names still exists and that the trailing sections survive.

## Category 7: Reruns and Idempotency

Agents and scripts that edit files or stores that an earlier run already wrote.

**Grep patterns:**
```
earlier run|re-?run|already (in|exists|there)|replace it           → rerun: stale output from an earlier run
write \*\*nothing\*\*|write nothing|no change                       → no-op branch: remove what an earlier run wrote
existsSync\(|INSERT OR IGNORE|ON CONFLICT                           → duplicate input on a second run
```

**What to look for:**
- A "write nothing" branch for the good case while an earlier run wrote a warning for the same item: the stale warning stays
- Replace-in-place rules that only cover "a new value exists", not "the value is gone"
- Counters and letters that change when the same input runs twice

**Boundary cases to run (Step 2d):** run twice; before the second run, change the input so that the earlier output no longer applies; the earlier output must be gone.

## Assessment Summary Template

After scanning, organize findings:

```markdown
## Code Assessment

### Optimization Opportunities
| # | Category | Description | Source | Document? |
|---|----------|-------------|--------|-----------|
| 1 | N+1 | foreach loop queries DbContext per item | FooService.cs:42 | No → Fix |
| 2 | Constraint | batch size ≤500 due to pg param limit | BarRepo.cs:18 | Yes → Add gotcha |

### Extension Opportunities
| # | Category | Description | Source | Document? |
|---|----------|-------------|--------|-----------|
| 1 | Config | hardcoded retry count=3 | BazClient.cs:12 | No → Fix |
| 2 | Contract | new commodities need enum + proto registration | CommoditySmartEnum.cs:1 | Yes → Add gotcha |

### Predicted Errors
| # | Scenario | Current handling | Blast radius | Document? |
|---|----------|-----------------|--------------|-----------|
| 1 | gRPC timeout mid-saga | Saga persists in Pending | Stuck rows | Yes → Add gotcha |
| 2 | Missing API key | ArgumentException | Crash | No → Fix validation |
```

Findings marked "Yes → Add gotcha" feed into Step 3 alongside gotcha mining results.
