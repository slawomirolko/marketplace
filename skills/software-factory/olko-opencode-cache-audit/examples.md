# Examples

## Audit shape

```json
{
  "blocks": [
    { "id": "agents-md", "file": "/work/app/AGENTS.md", "chars": 9060, "tokens": 2265, "owner": "project-local" },
    { "id": "agent:olko-review", "file": "/work/app/.opencode/agents/olko-review.md", "chars": 18400, "tokens": 4600, "owner": "marketplace" },
    { "id": "skill:olko-design-rules", "file": "/work/app/.agents/skills/olko-design-rules/SKILL.md", "chars": 44000, "tokens": 11000, "owner": "marketplace" }
  ],
  "findings": [
    {
      "rule": "memory-not-last",
      "file": "/work/app/AGENTS.md",
      "detail": "The memory block is not the last section; every section after it is invalidated on a memory write (4000 characters).",
      "severity": "warn",
      "estTokens": 1000
    }
  ],
  "total": 41208,
  "unmeasured": ["The base system prompt of the model", "The tool schemas of the enabled tools"]
}
```

## Comparison shape

```json
{ "beforeTokens": 41208, "afterTokens": 12340, "savedTokens": 28868, "savedPercent": 70, "improved": true }
```

## Report shape

```json
{
  "summary": "The request prefix of olko-review fell from 41208 to 12340 estimated tokens, about 70 percent; the base system prompt and the tool schemas stay unmeasured.",
  "edits": ["AGENTS.md", ".opencode/agents/olko-review.md"],
  "revert": "git -C /work/app checkout -- AGENTS.md .opencode/agents/olko-review.md",
  "upstream": "Send .opencode/agents/olko-review.md to olko-marketplace-upstream; AGENTS.md stays project-local."
}
```

## Manual run

```bash
node factory/src/opencode-audit.ts --project /work/app --workflow olko-review > before.json
node factory/src/opencode-audit.ts --project /work/app --workflow olko-review > after.json
node factory/src/opencode-audit.ts --compare before.json after.json
```
