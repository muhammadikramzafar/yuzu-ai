# Yuzu HTTP conformance suite

Black-box tests of the HTTP contract in `spec/api.md`, `spec/admin-api.md` (v2), `spec/week4.md`
and `spec/v0.2.md`. They talk to a running server over HTTP only, so the same suite checks every
Yuzu backend: the PHP core today, the Node.js core later.

Plain Node 20 ESM, no dependencies (`fetch`, `node:test`, `node:assert`).

The tests compare status codes, JSON shapes (keys and types), error codes and header rules, never
exact AI text. Where a value depends on the implementation (timestamps, ids, tokens), only its
format is checked.

## Run it against the PHP core

```bash
php -S 127.0.0.1:8799 tools/conformance-server.php
# in another terminal
YUZU_CONFORMANCE_URL=http://127.0.0.1:8799/yuzu/ node --test spec/conformance/
```

PowerShell: `$env:YUZU_CONFORMANCE_URL = 'http://127.0.0.1:8799/yuzu/'; node --test spec/conformance/`

The whole suite takes about 30 seconds. CI runs it in the `conformance-php` job of
`.github/workflows/php.yml`.

| Variable | Meaning |
|---|---|
| `YUZU_CONFORMANCE_URL` | Required. The public API base, e.g. `http://127.0.0.1:8799/yuzu/` |
| `YUZU_CONFORMANCE_ADMIN` | The admin base: a path on the same origin or a full URL. Default `/yuzu-admin/` |
| `YUZU_CONFORMANCE_CONTROL` | The test-only control base. Default `/__yuzu_test/` on the same origin |

`tools/conformance-server.php` boots the PHP core (`packages/php-core/autoload.php`) with a fixed
secret, no dev mode (so the real origin rules apply), a fresh SQLite file per test instance (in the
system temp folder, or `YUZU_CONFORMANCE_STATE`) and a fake transport, so nothing reaches the
network. The core has no clock option, so the server runs on the real clock; tests only check the
format of dates.

## Files

| File | Area |
|---|---|
| `helpers.mjs` | Instance reset, public client, admin client (cookie jar, `X-Yuzu-CSRF`), shape checks |
| `public-chat.test.mjs` | `/chat` (validation, rate limits, tokens, markers), `/feedback`, `/config`, `/health`, `/widget.js`, `/consent` |
| `origin.test.mjs` | Origin and CORS rules: www twin, `Origin: null`, no Origin, `Sec-Fetch-Site`, preflight, `Vary` |
| `leads.test.mjs` | `/lead` (validation, honeypot, consent, phone normalisation, limits, pack fields), `/handoff` |
| `privacy.test.mjs` | `/forget` and its limits, admin privacy find / export / erase (mentions), conversations |
| `admin-auth.test.mjs` | Session, setup code, login, cookie flags, CSRF, Origin on writes, rate limits, panel headers |
| `admin-ai.test.mjs` | Keys (masked), key tests (no completion for paid providers), model lists, AI mode, confirmation, chain |
| `admin-settings.test.mjs` | Settings and locked paths, facts, packs, leads admin, CSV export, webhook key |
| `budget.test.mjs` | Paid calls only with a mode, a budget and a confirmation; costs reported; usage and overview |
| `geo.test.mjs` | Gemini free tier only for a known country outside the EEA, UK and CH |
| `knowledge.test.mjs` | Crawl of the fixture site, robots.txt, search, chat links |

A test marked `todo` documents a known gap between the PHP core and the spec: it runs, its failure
is reported, but it does not fail the suite. Remove the `todo` once the core is fixed.

## Plugging in a new implementation

Write a small test server for your backend, like `tools/conformance-server.php`. It must:

1. Serve the public API under a base path (`YUZU_CONFORMANCE_URL`) and the admin under another
   (`/yuzu-admin/` by default) on the **same origin**, with the built-in password login.
2. Run without dev mode, with host config `site.url = https://example.ae`,
   `site.name = Conformance Site` (merged with the reset's `config`, see below).
3. Implement the test-only control endpoints and instances below. They belong to the test server
   only: never ship them in a package.
4. Replace the outgoing HTTP client with a fake one:
   - **AI completions** (any POST): answer HTTP 200 in the provider's format (OpenAI-compatible
     `choices[0].message.content` with `usage.prompt_tokens: 1200, completion_tokens: 80`;
     Anthropic `content[0].text` with `usage.input_tokens: 1200, output_tokens: 80`). The reply
     depends only on the **last user message**:
     - contains `#noinfo` → the reply ends with `[[no-info]]` on its own line;
     - contains `#lead` → the reply ends with `[[lead]]` on its own line;
     - contains `#fail` → HTTP 500 instead.
   - **Model lists** (GET on a provider host): HTTP 200 with two models (`data: [{id}]`).
   - A credential (`Authorization`, `x-api-key` or `api-key` header) containing `invalid` → HTTP 401
     for both.
   - **The fixture website** for the crawler, at `https://example.ae`: `robots.txt` (disallows
     `/private`, names the sitemap), `sitemap.xml` (`/`, `/villas`, `/contact`, `/private/secret`)
     and those pages; `/villas` is about Dubai Hills villas. Every other URL on the site is 404.
     Host name checks resolve every host to a public address (`93.184.215.14`).
   - **Record every outgoing request** for `GET outbound` (below).
   - Email goes nowhere (a mailer that succeeds); no webhook is configured.

Then run the suite with `YUZU_CONFORMANCE_URL` pointing at it.

## The test-only reset contract

All control endpoints live under `YUZU_CONFORMANCE_CONTROL` (default `/__yuzu_test/`).

### Instances

Every request, public, admin or control, may carry `X-Yuzu-Test-Instance: <id>` (`[a-z0-9-]`,
1 to 40 characters, starting with a letter or digit). Each instance has its own database,
settings, keys, rate-limit counters, sessions and outbound log, so test files can run in parallel
against one server. Without the header the instance is `default`. A public or admin request to an
instance that was never reset answers `409 {"ok": false, "error": "not_reset"}`. The suite resets
a new instance for every test.

### `POST reset`

```json
{ "config": { "limits": { "per_ip_hour": 2 } }, "keys": { "anthropic": { "key": "sk-ant-..." } } }
```

Deletes everything of the instance and starts it again:

- a new, empty database (schema installed);
- **host config** = the default host config (`site.name`, `site.url`) merged recursively with
  `config` (objects are merged key by key; lists and scalars replace). Paths set here count as set by
  the host: they are `locked` in the admin API, exactly as a real host config;
- **keys**: each `provider → field → value` is saved as the owner would save it in the panel
  (credential `source: "panel"`). Without `keys`, one Groq key is saved
  (`gsk_conformance0000000000000000key1`); `"keys": {}` saves none;
- no admin password (setup needed), an empty outbound log.

Answer `200`:

```json
{ "ok": true, "instance": "t123-1-ab12cd", "setup_code": "ABCD-EFGH-JKLM", "public_api": "/yuzu/", "admin": "/yuzu-admin/" }
```

`setup_code` is the code `POST api/setup` accepts (`Crypto::setupCode()` of the fixed secret).

### `GET outbound`

`{ "ok": true, "requests": [ { "method": "POST", "url": "https://api.groq.com/openai/v1/chat/completions", "host": "api.groq.com", "model": "openai/gpt-oss-20b" } ] }`

Every outgoing request of the instance since the reset (or the last `DELETE outbound`), oldest
first: AI completions (`POST`, `model` from the request body), model lists and crawler fetches
(`GET`, `model: null`). Tests use it to prove that something was *not* called (a paid model in
`free_only`, Gemini for an unknown country, a completion during a paid key test).

### `DELETE outbound`

Empties the instance's outbound log → `{ "ok": true }`.
