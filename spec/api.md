# Yuzu API contract (v1)

Every Yuzu backend (PHP core, WordPress, Laravel, Node) serves the same public API under a base
path chosen by the host, e.g. `https://example.com/yuzu/`. The widget only talks to this API.

All bodies are JSON (`Content-Type: application/json`, UTF-8). No cookies are used.

## Origin rules

- Requests from a browser must carry an `Origin` header that matches one of the site's allowed
  origins (the site URL and its `www.`/non-`www` twin are always allowed). Others get `403 forbidden_origin`.
- Allowed origins get CORS headers: `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`,
  `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type`,
  `Access-Control-Max-Age: 600`. `OPTIONS` preflight returns `204`.
- Requests without `Origin` are allowed when the browser marks them `Sec-Fetch-Site: same-origin`
  (browsers omit `Origin` on same-origin GETs), and for `GET /config` (public, no secrets).
- Other requests without `Origin` (server-to-server, curl) are allowed for `GET /health` only, unless the
  backend runs in development mode.
- Every response has `Cache-Control: no-store` and `X-Robots-Tag: noindex`.

## Error shape

```json
{ "ok": false, "error": "<code>", "message": "<text for the visitor, in their language>", "links": [] }
```

| Code | HTTP | When |
|---|---|---|
| `invalid` | 400 | Missing or malformed field |
| `too_long` | 400 | Message longer than the limit |
| `conversation_full` | 400 | Conversation reached its message limit |
| `forbidden_origin` | 403 | Origin not allowed |
| `not_found` | 404 | Unknown route |
| `method_not_allowed` | 405 | Wrong method |
| `rate_limited` | 429 | Visitor over the hourly/daily limit. `Retry-After` is `3600` for the hourly limit, `86400` for the daily one |
| `disabled` | 503 | Assistant switched off in the admin |
| `unavailable` | 503 | No AI provider could answer (all busy, resting or over quota). From `/chat` it also carries `conversation`; the unanswered message is not stored, so the client may retry it |
| `server_error` | 500 | Unexpected failure |

`links` is a list of `{ "title": "...", "url": "..." }`, possibly empty.

## `POST /chat`

Request:

```json
{
  "message": "Which villas do you have in Dubai Hills?",
  "conversation": "9f2c...32 hex chars, omitted on the first message",
  "page": "/projects/dubai-hills",
  "lang": "en"
}
```

- `message`: required, 1 to `max_input_chars` characters after removing control characters.
- `conversation`: optional token returned by a previous reply.
- `page`: optional path of the page the visitor is on (`/` + up to 250 chars, no spaces, `?` or `#`).
- `lang`: optional UI language hint (`en`, `ar`); the reply language follows the message itself.

Response `200`:

```json
{
  "ok": true,
  "conversation": "9f2c...",
  "message_id": 123,
  "reply": "Markdown text",
  "links": [{ "title": "Dubai Hills villas", "url": "https://example.com/..." }],
  "no_info": false
}
```

`no_info` is `true` when the assistant said it didn't have the information.

## `POST /feedback`

```json
{ "conversation": "9f2c...", "message_id": 123, "value": "up" }
```

`value` is `up` or `down`. Always answers `204` (no body), also for unknown ids, so the endpoint
can't be used to probe other conversations.

## `GET /config`

Public widget settings, no secrets:

```json
{
  "ok": true,
  "version": "0.1.0",
  "ready": true,
  "assistant": {
    "name": "Yuzu",
    "greeting": { "en": "Hi! How can I help?", "ar": "مرحباً! كيف أقدر أساعدك؟" },
    "color": "#FACC15",
    "position": "right",
    "theme": "auto",
    "branding": true,
    "starters": { "en": ["..."], "ar": ["..."] },
    "contact": { "whatsapp": "https://wa.me/971...", "url": "https://example.com/contact" }
  },
  "limits": { "max_input_chars": 2000 },
  "link_hosts": ["example.com", "www.example.com", "wa.me"]
}
```

`ready` is `false` when no AI provider is configured; the widget then stays hidden.

`link_hosts` lists the hosts a reply may link to: the site (`site.url` and its www / non-www twin),
the `allowed_origins`, and the hosts of the WhatsApp, contact and privacy policy links. The widget
shows any other http(s) link in a reply as plain text with its domain in brackets, e.g.
`book here (evil.example)`, so text planted on a crawled page can't turn into a clickable phishing
link. Same-site paths (`/contact`), `mailto:` and `tel:` links stay clickable. The page's own host
is always allowed. A server that leaves the field out keeps the old behaviour (any https link).

## `GET /widget.js`

The widget script. Any origin may load it (`Access-Control-Allow-Origin: *`), cached for 5 minutes
(`Cache-Control: public, max-age=300`) with an `ETag`; `If-None-Match` gets `304`.

## Client rules

- Send `fetch` calls with `credentials: 'omit'`: the API uses no cookies, and the conversation token
  travels in the body.
- Keep the `conversation` token from any reply that has one (also an `unavailable` error) and send it
  with the next message.

## `GET /health`

```json
{ "ok": true, "version": "0.1.0", "ready": true, "providers": 3 }
```

No provider names, keys or errors are exposed.
