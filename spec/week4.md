# Leads, hand-off, working hours, packs and privacy (v1 contract)

Adds to `spec/api.md` (public) and `spec/admin-api.md` (admin). Same response and error shapes as
those files. New public error codes: `consent_required` (400), `lead_invalid` (422, with `fields`).

## 1. Settings (new groups, defaults)

```json
{
  "pack": "general",
  "leads": {
    "enabled": true,
    "fields": { "email": "optional", "message": "optional" },
    "offer_on_no_info": true,
    "notify_email": "",
    "webhook_url": ""
  },
  "hours": {
    "enabled": false,
    "timezone": "Asia/Dubai",
    "week": { "mon": [["09:00","18:00"]], "tue": [["09:00","18:00"]], "wed": [["09:00","18:00"]],
              "thu": [["09:00","18:00"]], "fri": [["09:00","18:00"]], "sat": [], "sun": [] },
    "closed_dates": [],
    "closed_note": { "en": "", "ar": "" }
  },
  "privacy": {
    "require_consent": false,
    "notice": { "en": "", "ar": "" },
    "policy_url": ""
  },
  "retention": { "chat_days": 30, "usage_days": 180, "lead_days": 365 }
}
```

- `pack`: `general` or `real_estate` (more later). A pack is a JSON file in `spec/packs/`.
- `leads.fields`: name and phone are always required. `email`/`message` are `optional`,
  `required` or `off`. Pack fields (below) come on top.
- `hours.week`: up to 2 ranges a day, `HH:MM` 24 h, start < end. Empty = closed.
  `closed_dates`: `YYYY-MM-DD`, at most 60. `hours.enabled: false` means "always open".
- Empty `privacy.notice` uses the built-in text (section 6).

Admin validation (added to the `PUT api/settings` rules): `pack` known pack id;
`leads.notify_email` empty or a valid email; `leads.webhook_url` empty or `https://` URL;
`hours.timezone` a valid PHP/IANA zone; `closed_note.*` and `privacy.notice.*` ≤ 400 chars;
`privacy.policy_url` empty or http(s) URL; `retention.lead_days` 1–1095.

## 2. Packs (`spec/packs/<id>.json`)

```json
{
  "id": "real_estate",
  "label": { "en": "Real estate", "ar": "العقارات" },
  "topics": "properties for sale and rent, off-plan projects, viewings, the buying and renting process and how to get in touch",
  "prompt": "Extra rules for this business type, appended to the system prompt.",
  "starters": { "en": ["..."], "ar": ["..."] },
  "lead_fields": [
    { "id": "interest", "type": "choice", "required": true,
      "label": { "en": "I want to", "ar": "أرغب في" },
      "options": [ { "value": "buy", "label": { "en": "Buy", "ar": "شراء" } } ] },
    { "id": "area", "type": "text", "required": false, "max": 80, "label": { "en": "Area or community", "ar": "المنطقة" } },
    { "id": "budget", "type": "text", "required": false, "max": 40, "label": { "en": "Budget (AED)", "ar": "الميزانية (درهم)" } }
  ],
  "synonyms": [ ["jvc", "jumeirah village circle", "قرية جميرا الدائرية"], ["marina", "dubai marina", "دبي مارينا"] ]
}
```

- The pack's `topics` and `starters` are used only where the owner left those settings empty.
- `prompt` is added under a `BUSINESS RULES` heading after `SAFETY`. Real-estate rules include:
  prices, availability, service charges, payment plans, permit/RERA/Trakheesi numbers and ROI only
  from the SITE FACTS; never promise returns, approvals or mortgage rates; general process answers
  are fine with "check with the agent"; offer a viewing/callback when the visitor shows intent.
- `synonyms`: groups of equivalent search terms (any language). A query term matching one entry
  also searches the others (search only, not shown to visitors).
- `lead_fields` types: `choice` (one of `options`), `text` (`max` chars). Ids are
  `[a-z_]{1,32}`. At most 6.

## 3. Lead intent marker

The system prompt gains a rule (with leads enabled): when the visitor asks for a viewing, a
callback, a quote, or to be contacted, the assistant says it can pass their details to the team
and ends with `[[lead]]` on its own line. Like `[[no-info]]`, the marker is removed from the reply.

`POST /chat` reply gains `"offer_lead": true|false` — true when the marker was present, or when
`no_info` is true and `leads.offer_on_no_info` is on (and leads are enabled and no lead was
saved in this conversation yet).

## 4. Public API additions

### `GET /config` additions

```json
{
  "leads": { "enabled": true, "fields": [
      { "id": "name", "type": "text", "required": true, "max": 80, "label": { "en": "Name", "ar": "الاسم" } },
      { "id": "phone", "type": "phone", "required": true, "label": { "en": "Mobile number", "ar": "رقم الجوال" } },
      { "id": "email", "type": "email", "required": false, "label": { "en": "Email", "ar": "البريد الإلكتروني" } },
      { "id": "message", "type": "textarea", "required": false, "max": 500, "label": { "en": "Anything else?", "ar": "تفاصيل إضافية" } },
      { "id": "interest", "type": "choice", "required": true, "label": {…}, "options": [ … ] }
  ] },
  "hours": { "enabled": true, "open_now": false, "today": "09:00–18:00", "next_open": "2026-12-08T09:00:00+04:00",
             "timezone": "Asia/Dubai", "closed_note": { "en": "…", "ar": "…" } },
  "privacy": { "require_consent": false, "notice": { "en": "…", "ar": "…" }, "policy_url": "", "chat_days": 30 },
  "pack": "real_estate"
}
```

The widget renders `leads.fields` in order. Field ids are the keys it sends.

### `POST /lead`

```json
{ "conversation": "9f2c…", "lang": "en", "page": "/listings/123",
  "fields": { "name": "Sara", "phone": "050 123 4567", "email": "", "interest": "buy", "area": "JVC" },
  "consent": true, "website": "" }
```

- `consent` must be `true` (`consent_required`). The consent text shown is the widget's
  `T.leadConsent` (section 6); the server stores `consent_at` and `consent_version` (`"v1"`).
- `website` is a honeypot: non-empty → answer `200 {ok:true}` but store nothing.
- Phone: strip spaces, dashes, brackets. `00` → `+`. A local UAE number (`05X XXX XXXX`,
  `5X XXX XXXX`, landline `0[2-9] XXX XXXX`) becomes `+971…`. Then it must be E.164 (`+` and 8–15
  digits). UAE mobiles must be `+9715[0-8]` + 7 digits. Stored as E.164.
- Email: optional unless required; ≤ 190 chars, `FILTER_VALIDATE_EMAIL`.
- Errors: `422 lead_invalid` with `fields` (ids → message in the request language).
- Limits: 3 leads per conversation, 5 per visitor per hour (`rate_limited`), origin rules as `/chat`.
  The hourly count is kept apart from the stored leads (a counter per IP hash), so `/forget`
  doesn't reset it; only valid forms (past the 422 check) count.
- Answer: `{ "ok": true, "lead_id": 12, "message": "Thanks Sara! The team will contact you soon." }`
  (outside working hours: "…will contact you when we open, Sun 9:00.").
- Then: notification email (if `notify_email`, plain text, no visitor HTML) and webhook (if
  `webhook_url`: POST JSON `{event:"lead.created", lead:{…}, site}`, 5 s timeout, failures
  logged, never shown to the visitor). A host callback option `on_lead` (PHP callable) is also
  called. Notification failures never fail the request.
- Webhook address: https only, no credentials in the URL. The host is resolved once; every
  address must be public (`Yuzu\Support\IpGuard`: no loopback, private, link-local, CGNAT,
  multicast, reserved or documentation ranges, and no IPv6 form that carries such an IPv4
  address or tunnels one: IPv4-compatible, SIIT, NAT64, 6to4, Teredo). The request is then
  pinned to the checked addresses (`CURLOPT_RESOLVE`, no second DNS lookup, so DNS rebinding
  can't redirect it) and refused if the connection went anywhere else (`CURLINFO_PRIMARY_IP`).
- Webhook signature (replay-safe):
  ```
  X-Yuzu-Event: lead.created
  X-Yuzu-Timestamp: 1765190400                         (unix seconds when sent)
  X-Yuzu-Delivery: 6f1c…(32 hex)                       (random, unique per delivery)
  X-Yuzu-Signature: t=1765190400,v1=<hex>
  ```
  `v1` = hex HMAC-SHA256 of `<timestamp>.<delivery>.<raw body>` with the webhook key (shown in
  the admin settings; `POST api/leads/webhook-key` replaces it, see spec/admin-api.md). The
  receiver recomputes it over the raw body, compares in constant time, rejects a timestamp
  more than **5 minutes** from its own clock, and remembers delivery ids for that window to drop
  repeats. Example (PHP):
  ```php
  $body = file_get_contents('php://input');
  $ts = $_SERVER['HTTP_X_YUZU_TIMESTAMP'] ?? '';
  $id = $_SERVER['HTTP_X_YUZU_DELIVERY'] ?? '';
  preg_match('/^t=(\d+),v1=([a-f0-9]{64})$/', $_SERVER['HTTP_X_YUZU_SIGNATURE'] ?? '', $m);
  $ok = $m && $m[1] === $ts && abs(time() - (int) $ts) <= 300
      && hash_equals(hash_hmac('sha256', "$ts.$id.$body", $webhookKey), $m[2]);
  ```
  (Before this change the header was `sha256=<hmac of the body>`; receivers must switch.)

### `POST /handoff`

`{ "conversation": "9f2c…", "lang": "en" }` → `{ "ok": true, "url": "https://wa.me/9715…?text=…", "ref": "YZ-4K7Q" }`

- Needs `assistant.whatsapp`; otherwise `404 not_found`.
- `ref`: short code for the conversation (`YZ-` + 4 chars, stored), so the owner can find the
  transcript in the admin (search by ref).
- `text` (URL-encoded, ≤ 600 chars before encoding): greeting + a 1–2 sentence summary of what the
  visitor wants + `Ref: YZ-4K7Q`, in the conversation's language. The summary comes from the AI
  router (purpose `summary`, ≤ 120 tokens, from the visitor's messages only); if that fails, the
  visitor's last question (cut to 200 chars). No conversation or a conversation with no visitor
  message → greeting only.
- Limit 10 per visitor per hour. Origin rules as `/chat`.

### `POST /forget`

`{ "conversation": "9f2c…" }` → `204`. Deletes that conversation, its messages and its leads.
(Possession of the token proves ownership; unknown tokens also answer 204.)
- Limit 20 per visitor per hour (`429 rate_limited`, `Retry-After: 3600`). Forgetting never resets
  the `/chat` or `/lead` limits: those are counted per IP hash apart from the stored rows.

### `POST /consent`

`{ "conversation": "9f2c…"|null, "lang": "en" }` → `{ "ok": true, "conversation": "…" }`.
Creates the conversation if needed and stores `consent_at`. When `privacy.require_consent` is on,
`/chat` without a consented conversation answers `400 consent_required`.

## 5. Admin API additions

- `GET api/leads?page=&q=&status=` (`status`: `all`, `new`, `contacted`, `closed`; `q` matches a ref, an exact phone/email
  (blind index), or part of the name — names are decrypted and filtered in PHP over the newest 5000 leads) → items
  `{ "id", "created_at", "name", "phone", "email", "fields": {…pack fields}, "status", "page", "lang", "conversation_id", "ref", "notified": true }`
- `GET api/leads/{id}` → `{ "ok": true, "lead": {…, "message", "note", "consent_at"}, "conversation": {…}|null }`
- `PUT api/leads/{id}` `{ "status"?: "...", "note"?: "≤ 1000 chars" }` → `{ "ok": true, "lead": {…} }`
- `DELETE api/leads/{id}` → `{ "ok": true }`
- `GET api/leads/export.csv?status=` → CSV (UTF-8 with BOM, `Content-Disposition: attachment`).
  Cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` (CSV injection).
- `GET api/packs` → `{ "ok": true, "items": [ { "id", "label", "topics", "starters", "lead_fields" } ] }`
- `POST api/leads/test-notify` → sends a test email/webhook with fake data →
  `{ "ok": true, "email": "sent"|"off"|"failed", "webhook": "sent"|"off"|"failed" }` (no failure
  reason: it is logged, not returned, so the test is no network probe)
- `POST api/leads/webhook-key` → `{ "ok": true, "webhook_key": "<64 hex>" }`: a new random signing key
- Privacy tools:
  - `POST api/privacy/find` `{ "phone"?: "...", "email"?: "...", "ref"?: "YZ-…" }` →
    `{ "ok": true, "leads": [ … ], "conversations": [ … ], "mentions": [ … ] }`.
    `leads`: exact phone/email match (blind index) or the ref's conversation. `conversations`: the
    person's own chats, linked through those leads or the ref. `mentions`: other chats whose messages
    contain the email as a whole address (case-insensitive; `mad@x.com` never matches
    `ahmad@x.com`) or the phone however it was typed (`050 123 4567`, `971501234567`, Arabic
    digits; compared in E.164), but that aren't linked: they may be someone else's, so the admin
    reviews them (same row shape as `conversations`).
  - `POST api/privacy/export` (same body) → JSON file download of the leads and `conversations`
    (with messages). `mentions` are never exported.
  - `POST api/privacy/erase` (same body + `"confirm": true`) →
    `{ "ok": true, "leads": 2, "conversations": 3, "mentions": [ … ] }`: deletes the leads and
    `conversations`; `mentions` are listed, not deleted (the admin deletes them one by one).
    The WordPress eraser reports them as retained, with a message.
  - `GET api/privacy/policy-text` → `{ "ok": true, "en": "…", "ar": "…" }`: a ready paragraph for
    the site's privacy policy listing what is stored, which AI providers are in the chain (their
    labels), retention days, and how to ask for deletion.
- `GET api/conversations?q=` also matches `ref`. Conversation detail gains `ref`, `consent_at`, `leads: [ids]`.
- Overview `week` gains `leads`; checklist gains `{ "id": "leads", "label": "Lead form and notifications" }`
  (done when leads are enabled and an email or webhook is set).

## 6. Visitor-facing texts (widget defaults, EN/AR)

- Consent line under the lead form: "I agree that {site} may contact me about my request and store
  these details as described in the privacy policy." / Arabic equivalent; "privacy policy" links
  `privacy.policy_url` when set.
- Built-in chat notice (when `privacy.notice` is empty): "Chats are stored for {chat_days} days to
  improve answers. Don't share sensitive personal data." / Arabic equivalent.
- Menu items: "Request a callback", "Talk on WhatsApp", "Delete my chat", "New chat".

## 7. Storage (migration 3)

- `{leads}`: id, conversation_id NULL (FK SET NULL), name_enc, phone_enc, email_enc NULL,
  message_enc NULL, fields_json_enc NULL, phone_hash, email_hash NULL (HMAC blind indexes for
  exact search), status, note NULL,
  page, lang, consent_at, consent_version, notified SMALLINT, ip_hash, created_at, updated_at.
  Personal fields are encrypted with `Crypto::encrypt` using the AAD `lead:<field>`.
- `{conversations}` gains `ref` (VARCHAR(12) NULL UNIQUE) and `consent_at` NULL.
- Cleanup deletes leads older than `retention.lead_days`.
