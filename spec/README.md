# spec/

The single source of truth that every Yuzu backend follows, so the PHP and Node versions behave
the same.

| File | What it is |
|---|---|
| `api.md` | The public HTTP API the widget talks to |
| `providers.json` | AI providers: URLs, free models, request options, free-only rules, limits notes |
| `prompts/system.txt` | The system prompt template (`{{placeholders}}` are filled by each backend) |
| `fixtures/*.json` | Behaviour tests every backend must pass |

Backends ship their own copy of `providers.json` and `prompts/` (packages can't read outside
their folder once published). After editing anything here, run:

```bash
php tools/sync-spec.php
```

CI fails if a copy is out of date.
