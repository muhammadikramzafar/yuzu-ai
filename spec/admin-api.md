# Yuzu admin API (v2)

The admin panel is a single page (`admin.js` + `admin.css`) served by the backend, talking to a
JSON API. Every Yuzu backend (PHP now, Node later) serves the same panel and the same API, so the
panel is written once. Version 2 adds the AI mode, budget, paid providers and costs of
`spec/v0.2.md` section 6.

The host mounts the admin under a path it chooses, e.g. `https://example.com/yuzu-admin/`
(below: `{admin}`). It is separate from the public API (`spec/api.md`, e.g. `/yuzu/`).

| Path | What |
|---|---|
| `GET {admin}/` | The panel's HTML shell |
| `GET {admin}/admin.js`, `GET {admin}/admin.css` | The panel (cacheable, `ETag`) |
| `{admin}/api/...` | The JSON API below |

## Who may use it

Two kinds of authentication, chosen by the host:

- **Password (built in, used by the plain-PHP folder and the dev server).** The first visit shows
  a setup screen: the owner enters the **setup code** and chooses a password (min. 10 chars). The
  setup code is derived from the install secret (`Crypto::setupCode()`, 12 chars, shown as
  `XXXX-XXXX-XXXX`), so only someone with access to the server files or console can claim the
  panel. After setup, the panel asks for the password. Sessions last 12 hours.
- **Host (WordPress, Laravel).** The host's own login decides who is an admin and supplies the
  CSRF check; `session.auth` is `host` and there is no login, setup or password screen.

### Session and CSRF (password mode)

- Cookie `yuzu_admin`: `HttpOnly`, `SameSite=Strict`, `Path={admin}`, `Secure` on HTTPS. Its value is
  signed with the install secret and becomes invalid when the password changes.
- Every request other than `GET`/`HEAD` must send the header `X-Yuzu-CSRF: <csrf>` (from
  `GET api/session`). If an `Origin` header is present it must match the admin's own origin.
- Login: at most 5 failed attempts per 15 minutes per visitor (IP hash), then `rate_limited`.

## Responses

All JSON. Success: `{ "ok": true, ... }`. Failure:

```json
{ "ok": false, "error": "invalid", "message": "Check the highlighted fields.", "fields": { "site.url": "Enter a full address, like https://example.com" } }
```

| Code | HTTP | When |
|---|---|---|
| `unauthorized` | 401 | Not logged in (or session expired) |
| `forbidden` | 403 | Missing/wrong CSRF token or foreign Origin |
| `wrong_password` | 401 | Login or password change with a wrong password |
| `wrong_code` | 401 | Setup with a wrong setup code |
| `setup_done` | 409 | Setup called after a password exists |
| `invalid` | 422 | Validation failed; `fields` maps a setting path to a message |
| `not_found` | 404 | Unknown route or id |
| `method_not_allowed` | 405 | Wrong method |
| `rate_limited` | 429 | Too many login attempts (`Retry-After` set) |
| `busy` | 409 | A crawl is already running (crawl start) |
| `confirm_required` | 422 | Paid mode turned on, or budget raised, without `confirm: true` (`PUT api/ai`); `fields.confirm` has the message |
| `paid_off` | 409 | A paid test answer (`POST api/keys/test` with `answer: true`) while paid AI isn't allowed |
| `server_error` | 500 | Unexpected failure |

Headers on every API response: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
`X-Robots-Tag: noindex`. The HTML shell also sends `X-Frame-Options: DENY`,
`Referrer-Policy: same-origin` and a Content-Security-Policy without inline scripts
(`script-src 'self'` plus the public API origin for the widget preview).

Dates are `YYYY-MM-DD HH:MM:SS` UTC strings. Lists are paged with `?page=1&per_page=25`
(max 100) and answer `{ "items": [...], "total": 123, "page": 1, "per_page": 25 }`.

## Endpoints

### Session

`GET api/session` (no login needed)

```json
{ "ok": true, "auth": "password", "authenticated": false, "setup_needed": true, "user": null,
  "csrf": null, "version": "0.1.0", "public_api": "/yuzu/" }
```

`csrf` is set once authenticated. `public_api` is the public API base, used to load
`{public_api}widget.js` for the live preview.

- `POST api/setup` `{ "code": "XXXX-XXXX-XXXX", "password": "..." }` → logs in; answers like `session`.
  Dashes/case/spaces in the code are ignored.
- `POST api/login` `{ "password": "..." }` → answers like `session`.
- `POST api/logout` → `{ "ok": true }`.
- `POST api/password` `{ "current": "...", "password": "..." }` → `{ "ok": true }` (other sessions end).

Setup and login need no CSRF header (there is no session yet) but do check `Origin`.

Failed setup codes and passwords are limited per visitor IP (5 per 15 minutes, then `429
rate_limited` until the window ends) and globally: after 50 failures from any address in 15
minutes, every attempt must wait a short delay after the last failure (1 s, doubling every 10
further failures, at most 30 s; `429 rate_limited` with `Retry-After`). The global limit slows a
distributed attack but never locks the owner out for longer than that delay.

### Overview

`GET api/overview`

```json
{
  "ok": true,
  "ready": true,
  "enabled": true,
  "checklist": [
    { "id": "site", "done": true, "label": "Site name and address" },
    { "id": "key", "done": true, "label": "At least one AI key" },
    { "id": "knowledge", "done": false, "label": "Site content indexed or facts added" },
    { "id": "contact", "done": true, "label": "WhatsApp or contact page for hand-off" },
    { "id": "widget", "done": false, "label": "Widget added to the site" },
    { "id": "leads", "done": true, "label": "Lead form and notifications" }
  ],
  "chain": [
    { "provider": "groq", "model": "openai/gpt-oss-20b", "label": "Groq · GPT-OSS 20B", "billing": "free", "price": null, "geo_only": false,
      "status": "ok", "resting_for": 0, "calls_today": 12, "cap_today": 900 },
    { "provider": "anthropic", "model": "claude-haiku-5-5", "label": "Anthropic Claude · Claude Haiku 5.5", "billing": "paid",
      "price": { "input": 0.1, "output": 0.5, "source": "catalog", "checked": "2026-12-08" }, "geo_only": false,
      "status": "paused", "resting_for": 0, "calls_today": 3, "cap_today": 0 }
  ],
  "skipped": ["gemini:gemini-3.5-flash-lite: no key"],
  "budget": { "mode": "free_first", "state": "warning", "monthly_usd": 5, "spent_usd": 4.1, "percent": 82,
              "resets_at": "2027-01-01 00:00:00", "resets_local": "2027-01-01 04:00 Asia/Dubai", "confirmed": true, "paid_allowed": true },
  "week": { "conversations": 41, "messages": 133, "unanswered": 6, "thumbs_up": 9, "thumbs_down": 2, "fallback_rate": 0.04, "leads": 3 },
  "knowledge": { "documents": 40, "chunks": 474, "facts": 3, "languages": { "en": 40 }, "last_crawl": "2026-12-07 14:05:00" },
  "embed": "<script src=\"https://example.com/yuzu/widget.js\" defer></script>"
}
```

`chain` is `Router::plan('chat')`: the entries a chat would try, in the order the AI mode gives.
`chain[].status`: `ok`, `resting` (cool-down after errors; `resting_for` seconds), `capped` (daily
cap reached; free entries only, `cap_today` is 0 for paid ones), `paused` (paid entry while paid AI
isn't allowed or the budget is stopped). `widget` is done once a chat came from a page of the site
in the last 30 days.

`budget.state` is `off` (free only, or budget 0), `ok`, `warning` (≥ 80 % spent) or `stopped`. It
ignores the confirmation (`Budget::status()`), so `confirmed` and `paid_allowed` are given apart:
a paid mode with `confirmed: false` calls no paid model. `resets_local` is the reset time in
`hours.timezone` (the budget month itself is the UTC calendar month).

### AI providers (keys)

`GET api/keys`

```json
{
  "ok": true,
  "mode": "free_only",
  "paid_allowed": false,
  "allow_paid": false,
  "providers": [
    {
      "provider": "anthropic", "label": "Anthropic Claude",
      "billing": "paid", "plan": null, "tags": ["paid"], "free": false,
      "billed_note": "Billed to your Anthropic account.",
      "data_note": "…", "terms_url": "https://www.anthropic.com/legal/commercial-terms",
      "signup_url": "…", "limits_note": "",
      "key_prefix": "sk-ant-", "account_pattern": null, "endpoint_pattern": null,
      "credentials": [ { "field": "key", "set": true, "masked": "…9fQa", "source": "panel", "optional": false } ],
      "set_up": true, "in_chain": false,
      "recommended": { "paid": "claude-haiku-5-5" },
      "models_loadable": true,
      "geo_restricted": []
    }
  ]
}
```

Every provider in `providers.json` is listed (20 today), in file order; the panel shows free ones
first. `billing`: `free`, `paid`, `plan` (free and paid plan on the same key: `groq`, `cloudflare`,
`gemini`, `sambanova`) or `mixed` (`openrouter`). `plan` is `free`/`paid` for `plan` providers
(`ai.plans.<provider>`), else null. `tags`: `["free"]`, `["paid"]` or `["free","paid"]` (plan and
mixed; `custom` is `["free"]` while `ai.custom.self_hosted` is on). `geo_restricted` holds the
catalog's region groups (`["EEA","UK","CH"]`) for Gemini while its plan is free. `paid_allowed` is
`BudgetGate::paidAllowed()`; `allow_paid` is an alias kept for v0.1 panels.

`source`: `env` (environment variable, wins), `host` (host config), `panel` (saved here) or
`none`. Values from `env`/`host` can't be changed here. Keys and account ids are never returned
raw: `masked` is `…` plus the last 4 characters (`•…` for values of 12 characters or less). The
two address fields, `endpoint` (Azure) and `base_url` (custom), are shown in full; they are still
stored encrypted. A provider is `set_up` when every field not in `optional_credentials` has a
value.

- `PUT api/keys` `{ "provider": "groq", "field": "key", "value": "gsk_..." }` → `{ "ok": true, "credential": {…as above} }`.
  An empty `value` removes the saved value. Checks: known provider and field, no whitespace inside,
  printable ASCII, ≤ 400 chars; `account` must match `account_pattern`; `endpoint` must match the
  catalog's `endpoint_pattern` (stored without a trailing slash; message "Use your Azure endpoint,
  like https://my-resource.openai.azure.com"); `base_url` is normalised with
  `EndpointGuard::normalise()` (trailing `/`) and must pass `EndpointGuard::check()`: "Use an
  https:// address", "That address is on a private network. Allow it in the site configuration
  (ai.custom.allow_private) to use a server on your own network.", "That address can't be reached
  from this server.", or "Use the plain base address, without a user name, password, ? or # part."
  A wrong `key_prefix` is allowed but answered with `"warning": "Groq keys usually start with gsk_"`.
- `POST api/keys/test` `{ "provider": "openai", "answer": false }` →
  `{ "ok": true, "result": { "ok": true, "status": "ok", "checked_via": "models", "model": null, "models": 42, "latency_ms": 380, "message": "OpenAI accepted the key (42 models)." } }`.
  The model tested is the provider's first chain entry, else its recommended model for the current
  plan. How the key is checked:
  - the model is **free** (free provider, plan provider on its free plan, OpenRouter `:free`, a
    self-hosted custom endpoint) and not region-limited: one tiny completion ("Reply with OK",
    ≤ 64 tokens), logged as purpose `test`; `checked_via: "answer"`. A success clears the cool-down.
  - anything that could be billed (paid provider, plan provider on its paid plan, OpenRouter paid
    model), and Gemini's region-limited free tier: **the models list only**, through
    `ModelLister::list(refresh: true)`, which costs nothing; `checked_via: "models"`. Azure uses
    its `key_check_endpoint` (`GET {endpoint}/openai/v1/models`). A key test never sends a paid
    completion, whatever `allow_paid` or the AI mode say.
  - a provider without any list (`qwen`): `ok: false`, `status: "no_list"`, `checked_via: null`
    and a message saying the key can't be checked without a paid call. No request is made.
  - a model not known to be free on the free plan: `status: "not_free"`, no request.
  - `"answer": true`: one completion (≤ 16 output tokens) through a Router holding only that
    chain entry, with the budget gate (a hold is reserved and settled, purpose `test`); only while
    `paid_allowed` is true, else `409 paid_off`. Without the model in the chain: `status: "unavailable"`.
  On failure `result.ok` is false and `message` explains (bad key, rate limited, timeout, billing…).
  Provider text is never returned: only the mapped status.
- `POST api/keys/models` `{ "provider": "openai", "refresh": false }` →

  ```json
  {
    "ok": true, "provider": "openai", "source": "provider", "status": "ok", "fetched_at": "2026-12-08 10:00:00",
    "prices_checked": "2026-12-08",
    "answer_assumption": { "input_tokens": 3500, "output_tokens": 500 },
    "plan": null,
    "items": [
      { "id": "gpt-5-nano", "label": "GPT-5 nano", "billing": "paid",
        "price": { "input": 0.05, "output": 0.4, "source": "catalog", "checked": "2026-12-08" },
        "est_answer_usd": 0.000375, "recommended": true, "in_chain": false, "note": null }
    ],
    "warning": null
  }
  ```

  The provider's list (cached 24 h; `refresh: true` reloads it) or Yuzu's built-in one. `billing`
  is `Catalog::classify()` (`free`, `paid` or `refused`); `price` is set for paid items only (owner
  price, then the provider list's live price, then the catalog); `est_answer_usd` =
  `price.micros(3500, 500) / 1e6`, `0` for free items, `null` without a price. SambaNova items
  carry the note that Preview models may be removed at short notice. A failed list answers `200`
  with `source: "catalog"`, the catalog items and `warning: "Couldn't load the list (bad key).
  Showing Yuzu's built-in list."`; a provider without a list says so. `azure` answers no items (the
  owner types the deployment name) plus `based_on`: OpenAI's catalog models with prices, to prefill
  a deployment's price. `custom` adds `self_hosted`. Unknown provider → `422 invalid {provider}`.

### AI mode, budget and chain

`GET api/ai` →

```json
{
  "ok": true,
  "mode": "free_first",
  "modes": ["free_only", "free_first", "paid_first", "paid_only"],
  "locked": [],
  "paid_allowed": true,
  "budget": { "monthly_usd": 5, "notify_email": "", "confirmed": true, "confirmed_budget_usd": 5, "host_confirmed": false },
  "status": { "month": "2026-12", "budget_usd": 5, "spent_usd": 1.204511, "reserved_usd": 0.0021, "percent": 24.1,
              "state": "ok", "warned_at": null, "stopped_at": null, "resets_at": "2027-01-01 00:00:00",
              "resets_local": "2027-01-01 04:00 Asia/Dubai" },
  "plans": { "groq": "free", "cloudflare": "free", "gemini": "free", "sambanova": "free" },
  "prices": { "azure:my-gpt-deploy": { "input": 0.05, "output": 0.4 } },
  "custom": { "label": "Custom endpoint", "self_hosted": false },
  "geo": { "trust_cloudflare": false, "source": "none" },
  "chain": [
    { "provider": "groq", "model": "openai/gpt-oss-20b", "label": "Groq · GPT-OSS 20B", "billing": "free",
      "enabled": true, "set_up": true, "price": null, "est_answer_usd": 0, "geo_only": false,
      "status": "ok", "skip_reason": null, "resting_for": 0, "note": null },
    { "provider": "anthropic", "model": "claude-haiku-5-5", "label": "Anthropic Claude · Claude Haiku 5.5", "billing": "paid",
      "enabled": true, "set_up": true, "price": { "input": 0.1, "output": 0.5, "source": "catalog", "checked": "2026-12-08" },
      "est_answer_usd": 0.0006, "geo_only": false, "status": "ok", "skip_reason": null, "resting_for": 0, "note": null }
  ],
  "providers_used": ["Groq", "Anthropic Claude"],
  "lead_email": "sales@example.ae",
  "prices_checked": "2026-12-08",
  "answer_assumption": { "input_tokens": 3500, "output_tokens": 500 },
  "aed_rate": 3.6725,
  "advice": "Yuzu's costs are estimates. Also set a monthly spending limit in each provider's dashboard: that is the real safety net."
}
```

`mode` is the effective mode (`free_only` while the host config sets `allow_paid` to anything but
`true`). `locked` lists the API paths set by the host config: `mode`, `budget.monthly_usd`,
`budget.notify_email`, `plans.<provider>`, `prices`, `custom.label`, `custom.self_hosted`,
`geo.trust_cloudflare`, `chain`. `chain` is the configured chain in stored order: every entry,
free and paid, with or without a key. `billing` may be `refused` (not known to be free on the free
plan). `status`: `ok`, `resting`, `capped`, `paused` (paid entry while paid AI isn't allowed or the
budget is stopped), `skipped` (`skip_reason`: `no key`, or `Catalog::entries()`' reason) or
`disabled`. `geo_only` entries (Gemini free) get a `note` while `geo.source` is `none`: "no country
source is configured in Yuzu (a host plugin may still provide one)"; on WordPress the
`yuzu_ai_visitor_country` filter is not visible to the core. `providers_used` is
`Yuzu::enabledProviderLabels()`. The answer is built from `Yuzu::chainEntries()` and `aiMode()`,
never from the cached router, so it is current right after a `PUT`.

`PUT api/ai`, any subset:

```json
{ "mode": "free_first", "budget": { "monthly_usd": 5, "notify_email": "owner@example.ae" }, "confirm": true,
  "plans": { "gemini": "paid" }, "prices": { "azure:my-gpt-deploy": { "input": 0.05, "output": 0.4 }, "custom:llama": null },
  "custom": { "label": "Our server", "self_hosted": true }, "geo": { "trust_cloudflare": true } }
```

Validates everything first, then saves, then answers like `GET api/ai`. Rules:

| Path | Rule |
|---|---|
| `mode` | `free_only`, `free_first`, `paid_first` or `paid_only` |
| `budget.monthly_usd` | number 0–10000, ≤ 2 decimals; above 0 for a paid mode ("Set a monthly budget above 0 to use paid AI.") |
| `budget.notify_email` | empty or one email address (empty = `leads.notify_email`) |
| `plans.<provider>` | `free` or `paid`; only providers with `billing: plan` |
| `prices` | map `"provider:model"` → `{input, output}` (USD per 1M tokens, 0–1000, ≤ 4 decimals) or `null` to remove; known provider, valid model id; ≤ 50 entries after merging |
| `custom.label` | 1–40 characters |
| `custom.self_hosted`, `geo.trust_cloudflare` | boolean |
| `confirm` | boolean |

Errors: `422 invalid` with `fields` keyed by path (`mode`, `budget.monthly_usd`, `plans.gemini`,
`prices.azure:my-gpt-deploy.input`, …); unknown paths (including `paid_confirmed`) are invalid;
locked paths → "Set in the site configuration; change it there.".

**Confirmation** (`422 confirm_required`, `fields.confirm` has the message). `"confirm": true` is
needed when the request turns a paid mode on (from `free_only`), or sets a budget above the
confirmed one (`ai.paid_confirmed_budget`) while a paid mode is or becomes active, or saves a paid
mode or budget while the current confirmation isn't valid. Switching between paid modes and lowering
the budget need none. A host-set `ai.paid_confirmed: true` covers every budget (only turning paid on
still needs the tick). With `confirm: true` in a paid mode the server stores
`ai.paid_confirmed = true`, `ai.paid_confirmed_budget = <budget>` and `{meta} ai_confirmed_at`.
Moving to `free_only` sets `ai.paid_confirmed = false`. A budget increase (or a confirmation)
calls `Budget::reopen()`, so a month stopped at the old budget resumes. `ai.paid_confirmed` and
`ai.paid_confirmed_budget` can't be set through any other route; `ai`, `chain`, `geo`, `allow_paid`
are refused by `PUT api/settings`.

`PUT api/ai/chain` `{ "chain": [ { "provider": "groq", "model": "openai/gpt-oss-20b", "enabled": true }, … ] }`
→ `{ "ok": true, "chain": [ …as in GET api/ai… ], "warnings": [] }`. At most 20 entries; known
provider; model matching `^[A-Za-z0-9._:/@\-]{1,120}$`; unique slots; `enabled` boolean (default
true). Errors are keyed `chain`, `chain.<i>.provider`, `chain.<i>.model`, `chain.<i>.enabled`. An
entry that classifies as `refused` is accepted with the warning
`"groq:some/model: Not known to be free on the free plan: it will be skipped"`. `[]` restores the
catalog's default chain. A host-set `chain` → `422 invalid {chain}`.

### Settings

`GET api/settings` → the editable settings and their current values:

```json
{
  "ok": true,
  "settings": {
    "enabled": true,
    "site": { "name": "", "url": "", "description": "" },
    "assistant": { "name": "Yuzu", "topics": "", "extra_scope": "", "contact_url": "", "whatsapp": "",
      "greeting": { "en": "", "ar": "" }, "starters": { "en": [], "ar": [] },
      "color": "#FACC15", "position": "right", "branding": true },
    "allowed_origins": [],
    "limits": { "per_ip_hour": 20, "per_ip_day": 60, "per_conversation": 30, "max_input_chars": 2000 },
    "retention": { "chat_days": 30 }
  },
  "locked": ["site.url"]
}
```

`locked` lists paths set by the host config, which the panel shows read-only.
It also carries `webhook_key`: the key that signs lead webhooks (see below).

`PUT api/settings` with any subset of the same shape → validates everything first, then saves each
changed leaf, and answers like `GET`. Rules:

| Path | Rule |
|---|---|
| `enabled`, `assistant.branding` | boolean |
| `site.name`, `assistant.name` | 1–80 chars |
| `site.url`, `assistant.contact_url` | `http(s)://` URL, ≤ 300 chars (contact may be empty); `site.url` may not be `localhost` or a private, loopback, link-local or unique-local IP unless the host config sets `crawl.allow_private` |
| `site.description`, `assistant.topics`, `assistant.extra_scope` | ≤ 500 chars |
| `assistant.whatsapp` | empty, a `https://wa.me/<digits>` link, or a phone number (`+971 50 123 4567`) which is stored as `https://wa.me/971501234567` |
| `assistant.greeting.en/.ar` | ≤ 300 chars |
| `assistant.starters.en/.ar` | ≤ 4 items, each 1–80 chars |
| `assistant.color` | `#rrggbb` |
| `assistant.position` | `right` or `left` |
| `allowed_origins` | ≤ 10 origins (`http(s)://host[:port]`, no path) |
| `limits.per_ip_hour` 1–500, `limits.per_ip_day` 1–5000, `limits.per_conversation` 2–200, `limits.max_input_chars` 100–8000 | integers |
| `retention.chat_days` | 1–365 |

Unknown paths and locked paths are `invalid`. `ai`, `chain`, `geo`, `allow_paid` (and `keys`, `secret`) are never settings here: they are refused with "Change this in AI mode, not here." and change only through `PUT api/ai` and `PUT api/ai/chain`.

### Knowledge: facts

Facts are short owner-written answers that are always correct (prices, hours, policies).

- `GET api/facts?page=&q=` → items `{ "id": 3, "topic": "Opening hours", "fact": "...", "lang": "en", "url": null, "always": false, "active": true, "updated_at": "..." }`
- `POST api/facts` `{ topic, fact, lang?, url?, always?, active? }` → `{ "ok": true, "fact": {…} }`
- `PUT api/facts/{id}` (same fields, partial) → `{ "ok": true, "fact": {…} }`
- `DELETE api/facts/{id}` → `{ "ok": true }`

Rules: `topic` 1–190 chars, `fact` 1–2000 chars, `lang` `en`/`ar`, `url` empty or `http(s)` URL.

### Knowledge: site index and crawl

- `GET api/knowledge?page=&q=` → `{ "ok": true, "stats": {…Index::stats()}, "crawl": {…Crawler::status()}, "items": [ { "url", "title", "lang", "chunks", "source", "status", "fetched_at" } ], "total", "page", "per_page" }`
- `POST api/knowledge/crawl` `{ "max_pages": 200 }` (1–2000) → starts a crawl of `site.url`
  (`busy` if one is running and was active in the last 2 minutes) → `{ "ok": true, "crawl": {…} }`
- `POST api/knowledge/crawl/step` → runs the crawler for about 8 seconds and answers
  `{ "ok": true, "step": { "done": false, "processed": 6, "indexed": 6, "queued": 31, "errors": 0, "skipped": 0 }, "crawl": {…} }`.
  The panel calls it again until `done`, showing progress; it can stop calling at any time.
  The crawler only fetches the site's own origin (its host and www twin, its scheme, its port;
  an http site may move to https) and refuses hosts that resolve to private, loopback,
  link-local or unique-local addresses unless dev mode or `crawl.allow_private` (host config
  only) is on. Sitemaps with a DOCTYPE are ignored.
- `DELETE api/knowledge/documents?url=...` → removes one page from the index → `{ "ok": true }`
- `POST api/knowledge/search` `{ "query": "..." }` → `{ "ok": true, "items": [ { "url", "title", "heading", "text" (≤ 300 chars), "score" } ] }`
  so the owner can see what the assistant would find.

### Conversations

- `GET api/conversations?page=&q=&filter=` (`filter`: `all`, `unanswered`, `down`) → items
  `{ "id", "started_at", "last_message_at", "lang", "start_page", "message_count", "first_question", "unanswered": 1, "down": 0 }`
- `GET api/conversations/{id}` → `{ "ok": true, "conversation": {…}, "messages": [ { "id", "role", "content", "created_at", "page", "provider", "model", "links": [...], "no_info": false, "feedback": 1|-1|null } ] }`
  (`links` as in the public API: `{ "title", "url" }` objects)
- `DELETE api/conversations/{id}` → `{ "ok": true }`

Visitor text is untrusted: the panel shows it as plain text, never as HTML.

### Unanswered questions

`GET api/unanswered?days=30` → questions the assistant couldn't answer (assistant message with
`no_info`, or thumbs down), newest first, most 200:
`{ "ok": true, "items": [ { "question", "answer", "created_at", "conversation_id", "page", "reason": "no_info"|"down" } ] }`.
The panel offers "Add a fact" pre-filled with the question as topic.

### Usage

`GET api/usage?days=30` (1–180) →

```json
{
  "ok": true,
  "currency": "USD", "aed_rate": 3.6725, "mode": "free_first",
  "days": [ { "date": "2026-12-07", "calls": 40, "ok": 38, "failed": 2, "tokens": 51200, "cost_usd": 0.0213 } ],
  "providers": [ { "provider": "anthropic", "model": "claude-haiku-5-5", "billing": "paid", "calls": 300, "ok": 290, "failed": 10,
                   "tokens": 400000, "avg_latency_ms": 900, "fallback_rate": 0.02, "cost_usd": 0.0213, "estimated": 0 } ],
  "totals": { "calls": 320, "ok": 305, "failed": 15, "tokens": 430000, "conversations": 120, "cost_usd": 0.0213 },
  "cost": 0.0213,
  "conversations_cost": { "conversations": 120, "chat_cost_usd": 0.0201, "avg_cost_usd": 0.000168,
    "top": [ { "id": 77, "started_at": "2026-12-07 10:00:00", "first_question": "…", "calls": 6, "cost_usd": 0.0019 } ] },
  "month": { "month": "2026-12", "spent_usd": 1.2045, "budget_usd": 5,
    "by_model": [ { "provider": "anthropic", "model": "claude-haiku-5-5", "calls": 300, "input_tokens": 900000, "output_tokens": 120000, "cost_usd": 0.15, "estimated_calls": 0 } ] }
}
```

Money is USD rounded to 6 decimals (stored as integer micro-dollars); the panel shows AED next to it
at the fixed peg. `cost` keeps its v1 name and is the period's total. `estimated` counts calls whose
token counts were missing and were estimated from the text length. `conversations_cost.top` is
the 10 most expensive conversations; `first_question` is visitor text (≤ 200 chars) and is shown
as plain text. `month` is the current UTC budget month from `{ai_costs}`.

### Privacy policy text

`GET api/privacy/policy-text` → `{ "ok": true, "en": "…", "ar": "…" }`: a ready paragraph for the
site's privacy policy. Its provider list is `Yuzu::enabledProviderLabels()`: every provider with
at least one entry that can be tried in the current mode with keys set (free entries; paid ones
too in a paid mode). Gemini on its free plan is listed as "Google Gemini (only for visitors
outside the EEA, the UK and Switzerland)". In a paid mode with DeepSeek in the list the text adds
"Some of these services process data outside the UAE (for example in the United States or
China)." Without any usable provider it says "an AI service".

### Lead webhook key

- `POST api/leads/webhook-key` → `{ "ok": true, "webhook_key": "<64 hex>" }`. Replaces the key that
  signs lead webhooks (`X-Yuzu-Signature`, spec/week4.md) with a new random one; the old key stops
  working at once, so update the receiver right after. The key is stored encrypted
  (`secret.webhook_key`, never part of the settings tree). Until it is first regenerated, an
  install uses a key derived from the install secret, so existing receivers keep working.
- `POST api/leads/test-notify` → `{ "ok": true, "email": "sent"|"off"|"failed", "webhook": "sent"|"off"|"failed", "webhook_key": "…" }`.
  Only the outcome: why a send failed (status code, blocked or unresolved address) is logged on
  the server, not returned, so the test can't be used to probe the network.
