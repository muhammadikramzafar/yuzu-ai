# Yuzu AI admin panel

The owner's panel for a Yuzu backend: paste free (and, optionally, paid) AI keys, choose the AI mode
and monthly budget, set up the assistant, feed it knowledge and read the chats. Two dependency-free files, no build step, no CDN:

- `src/admin.js`: the whole panel (one IIFE, ES2019, hash routing).
- `src/admin.css`: dark theme, self-hosted fonts from `fonts/` (Archivo, Space Grotesk, JetBrains Mono, OFL).

It talks only to the admin JSON API in [`spec/admin-api.md`](../../spec/admin-api.md) and its week-4
additions in [`spec/week4.md`](../../spec/week4.md) (leads, packs, working hours, privacy tools); the
v0.2 screens follow [`spec/v0.2.md`](../../spec/v0.2.md) section 6.

## How it is served

The backend serves the HTML shell at `{admin}/`, plus `{admin}/admin.js`, `{admin}/admin.css`
and `{admin}/fonts/*.woff2`. The shell needs only:

```html
<link rel="stylesheet" href="admin.css">
<div id="yuzu-admin"></div>
<script type="application/json" id="yuzu-admin-config">{"api":"/yuzu-admin/api/","public_api":"/yuzu/"}</script>
<script src="admin.js" defer></script>
```

`api` defaults to `./api/` next to the page; `public_api` is used for the live widget preview
(`GET api/session` can override it). It works under a CSP of `script-src 'self'` (plus the
public API origin for the preview) and `style-src 'self' 'unsafe-inline'`: no inline scripts,
no inline handlers, no `eval`.

## Screens

| Route | What |
|---|---|
| (first visit) | Setup: setup code from the server console or install page, choose a password. Then Login. A 401 at any time returns to Login and back to the same screen after. |
| `#/overview` | Setup checklist (incl. lead form and notifications), **AI budget** bar when paid AI is on (green under 80 %, amber from 80 %, red when stopped; US$ and AED; reset time) with warning / paused banners and a separate banner when a paid mode is not confirmed, AI models in the order a chat tries them (Free / Paid badges; working / resting / daily limit / paused), last 7 days (incl. leads), knowledge stats, embed code with Copy. |
| `#/leads` | Leads: All / New / Contacted / Closed, search (name, phone, email or a reference like `YZ-4K7Q`), paging, phone as `tel:` + WhatsApp link, pack fields, **Export CSV**. The sidebar shows the number of new leads. `#/leads/{id}`: all fields, consent time, page, status switcher, notes, link to the chat, delete. |
| `#/keys` | **AI providers**: a mode summary with a link to AI mode, then a gallery of every provider in `providers.json`, free ones first. Each card: Free / Paid / Plan tags, "Billed to your account" for paid ones, limits and data notes with a Terms link, provider notes (Perplexity may cite outside sources; SambaNova's Preview models may go at short notice; Gemini free only outside the EEA, UK and Switzerland), "Get a key", a plan picker ("My account is on: Free plan / Paid plan") for groq, cloudflare, gemini and sambanova, masked key (address fields in full) and where it comes from, paste / Save / Remove, the custom endpoint's base URL, name and "Self-hosted, no cost", **Test** (paid keys are checked with the free model list, never a completion), then **Choose models**: a dialog with search, price in / out per 1M tokens, "≈ per answer" in US$ and AED, Recommended badge, and **Add to AI order**; Azure and custom get a deployment / model field with two price fields (Azure: "Based on" an OpenAI model). |
| `#/ai` | **AI mode**: four modes with one-line explanations; for a paid mode the monthly budget (AED shown live), the warning email, the confirmation checkbox (Save stays disabled until it is ticked when needed) and the advice; the budget bar. **AI order**: the chain in two groups (Free, Paid) in the order the mode uses, with drag handles plus Move up / Move down buttons (an `aria-live` region announces the new position), a Use switch, Remove, status badges and the price / per-answer estimate of paid entries; Save order / Restore default. **Visitor country**: trust Cloudflare's CF-IPCountry (with the warning) and the current country source. Host-locked values are read-only. |
| `#/settings` | Business, business type (pack), assistant, greeting and starter questions (EN / AR), hand-off (WhatsApp, contact page), leads (fields, email / webhook, **Send a test lead**), working hours (time zone, week grid with up to 2 ranges a day, closed dates, closed note EN / AR), look, limits, privacy (consent, notice EN / AR, policy link, retention). Only changed values are saved; groups the backend doesn't return are hidden. `#/settings/leads` jumps to the Leads group. Live preview of the real widget. |
| `#/knowledge` | Facts (search, add, edit, delete) and `#/knowledge/pages`: indexed pages, crawl with progress and Stop, plus "Test search". |
| `#/conversations` | All / unanswered / not helpful, search (also by reference), paging; `#/conversations/{id}` shows reference, consent time, links to its leads and the transcript (assistant replies as safe markdown, visitor text as plain text). |
| `#/unanswered` | Questions the assistant couldn't answer, with "Add a fact" pre-filled. |
| `#/usage` | 7 / 30 / 90 days: calls per day chart (tooltip with the day's cost), per-model table with Paid badge and Cost (US$) (`*` when token counts were estimated), totals with Cost (US$) and AED, this month against the budget, **Cost per conversation** (average, count, top 10 linking to the chat). The "AED 0, free models only" banner shows only with no cost in Free only mode. |
| `#/privacy` | Find one person's data by phone, email or reference; download it (JSON file) or erase it (type ERASE to confirm); the providers that receive visitor messages in the current AI mode; ready privacy-policy text in English and Arabic with Copy. |
| `#/password` | Change password (password mode only). |

## Security

Every string from the API (visitor messages, page titles, URLs, provider messages) is untrusted.
The DOM is built with `createElement` / `textContent` only through `h()`, which refuses
`innerHTML`-like properties and tags; links from data are kept only for `http(s)` URLs, otherwise
shown as text. Assistant replies are rendered from a small markdown subset (paragraphs, bold / italic,
inline and fenced code, lists, http(s) links) that is parsed to data first and then built with `h()`:
no HTML is ever parsed. Requests use `credentials: 'same-origin'` and send `X-Yuzu-CSRF` on every
non-GET call.

## Tests

```bash
node --test packages/admin/test/
```

Unit tests cover the pure helpers (validation rules from the spec, WhatsApp normalising,
formatting, chart layout, the text-only DOM builder) and, in `week4.test.mjs`, working-hours and
closed-date rules, phone display and WhatsApp links, the CSV link, the new settings groups and the
markdown renderer (including hostile and pathological input), and in `v02.test.mjs` the money helpers
(`formatUsd`, `aed`, `answerCost`), `budgetState`, `moveEntry` (moving within one group keeps the other
group's order) and `needsConfirm`. After changing `src/` or `fonts/`, run
`php tools/sync-spec.php` to copy them into `packages/php-core/resources/admin/`.
