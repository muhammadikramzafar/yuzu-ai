# Changelog

## 0.3.1

Released: 2026-12-12

Changes asked for in the WordPress.org review, a rate-limit fix in the PHP core and a clearer chat window.
No API or database changes.

- **WordPress plugin (review changes):** every request value (headers, method, IP address, query
  parameters and the JSON body) is unslashed and sanitized with WordPress functions before the core
  sees it. The admin panel's stylesheet and script are enqueued only on its own screen and printed
  through WordPress's registry; the panel's config is a `data-config` attribute, so the document has
  no inline script. Tables are created with the site's own charset and collation
  (`$wpdb->get_charset_collate()`). Database errors are read from `$wpdb`'s message instead of the
  `mysqli` handle. Uninstall and the privacy tools were tidied up. The readme gains a FAQ on rate
  limits behind Cloudflare or another proxy and lists every filter.
- **PHP core:** `Request::fromGlobals()` checks every value before use (`cleanServer()`,
  `cleanQuery()`, a fixed list of methods, `FILTER_VALIDATE_IP`, no body read for GET/HEAD/OPTIONS).
- **Fixed (PHP core):** the rate-limit counter was read, then written, so requests arriving
  together could all pass a limit. It is now raised in one database statement, as the Node core
  already did.
- **Chat widget:** the Yuzu logo replaces the spark icon on the header and the launcher; the page
  dims behind the open chat (a click outside closes it), and the panel has a clearer edge. On
  phones the chat opens as a full-screen sheet that slides up, clear of the notch and the home bar,
  and the page behind it doesn't scroll.
- **Docs:** results of a test of the Cloudflare template on a free Workers account.

## 0.3.0

Released: 2026-12-10

Node.js, Cloudflare Workers and Docker. The full contract is in [spec/v0.3.md](spec/v0.3.md).
No HTTP behaviour changes: the widget, the admin panel and the database work the same with either core.

- **Node.js core** `@yuzu-ai/core` (Node 22.13 or newer), with the PHP core's behaviour: chat,
  admin panel, leads, privacy tools, crawler, Arabic-aware search, paid providers, budget and geo
  routing. Adapters for `node:http`, Express, Fastify and Next.js (App Router), and a CLI
  (`npx yuzu serve | install | cron | secret | setup-code`). Not on npm yet (it stays private until
  1.0): use it from this repository. See [docs/install/node.md](docs/install/node.md).
- **Databases on Node:** SQLite (`node:sqlite` or `better-sqlite3`), MySQL and MariaDB (`mysql2`),
  Postgres (`pg`, Node only) and Cloudflare D1. A site can move between the PHP and Node cores on
  the same SQLite or MySQL database.
- **Cloudflare Workers template** (`templates/cloudflare`): a Worker with D1 and Cron Triggers.
  Needs Workers Paid for admin login and crawling. See [docs/install/cloudflare.md](docs/install/cloudflare.md).
- **Docker image** of the Node server with SQLite on a volume, and a compose example. Build it
  yourself; nothing is pushed to a registry. See [docs/install/docker.md](docs/install/docker.md).
- **Both cores proven equal:** shared fixtures, a 136-test HTTP conformance suite (PHP, Node and the
  Worker), and interop tests where one core writes and the other reads.
- **PHP core:** search results with exactly equal scores now come in a fixed order; IPv4 addresses
  written as `::ffff:a.b.c.d` are rate-limited as IPv4; crawler user agent `YuzuBot/0.3`.
- **Fixed:** finding a conversation by a code that itself starts with `YZ` (e.g. `YZZF` for
  `YZ-YZZF`) without its prefix; on Postgres, two reservations racing to create the month's budget
  row could stop the budget early.
- **Known limits:** before Node 24, `node:sqlite` cuts text at a NUL character (use Node 24 or
  `better-sqlite3`); the PHP core has no Postgres driver.

## 0.2.0

Released: 2026-12-10

Optional paid AI with a budget, more providers, geo routing, e-commerce pack.
The full contract is in [spec/v0.2.md](spec/v0.2.md).

- **Packages on Packagist:** `yuzu-ai/core` and `yuzu-ai/laravel`, split from `packages/php-core` and
  `packages/laravel` into read-only repositories. `composer require yuzu-ai/laravel` no longer needs
  a path repository. Monorepo development of the Laravel package uses `composer.dev.json`.
- **WordPress.org-ready plugin** (Plugin Check: no errors or warnings): uses WordPress's own
  database (`$wpdb`) and HTTP API, "Powered by" off by default, every external service listed in
  the readme, GPLv2 or later, WordPress 6.5+ (tested up to 7.2).

- **20 AI providers:** Groq, OpenRouter, Cloudflare, Gemini and SambaNova (free plans), plus
  OpenAI, Anthropic Claude, Mistral, DeepSeek, xAI, Azure OpenAI, Cerebras, Together AI,
  Fireworks, Perplexity, Cohere, Qwen, Kimi, Hugging Face and any OpenAI-compatible endpoint
  (e.g. self-hosted Ollama or vLLM). Keys are the owner's own; prices are estimates with sources.
- **AI mode:** free only (default, unchanged behaviour), free first, paid first, or paid only.
- **Spending protection:** a paid model is called only with a monthly budget, the owner's
  confirmation and a reservation that fits the budget (atomic, so parallel chats can't overshoot).
  Warning email at 80%; paid AI pauses at 100% until the 1st (UTC) or a higher budget.
  Testing a key never makes a paid call.
- **Gemini free tier:** used only for visitors known to be outside the EEA, UK and Switzerland,
  from a trusted country source (host or Cloudflare header). The country is never stored or sent
  to a provider.
- **E-commerce pack** for UAE shops (delivery, cash on delivery, returns, Tabby/Tamara, VAT), and
  WooCommerce store facts filled in from the shop's settings (never orders or customers).
- **Admin panel:** provider gallery, model picker with prices, AI mode and budget, AI order with
  drag or arrow buttons, budget bar, costs on Usage, visitor country setting.
- **Changed:** `allow_paid: true` in host config no longer turns paid models on by itself;
  `allow_paid: false` still locks Yuzu to free models.
- **Deploys that skip .md files:** the system prompt template is now `prompts/system.txt`
  (it was `system.md`, which some deploys leave out). An install that still has only the old
  `system.md` keeps working. If the template is missing, the error now says it was probably
  left out by the deploy.
- **Link chips:** the links under an answer now come from the latest question. Before, a short
  question could get the links of the question before it. A follow-up such as "tell me more"
  still keeps the links of its topic.
- **Crawler:** pages sent with an `X-Robots-Tag: noindex` (or `none`) header, also in the
  `yuzubot: noindex` form, are no longer indexed, just like the robots meta tag.
- **Docs:** the `assets_dir` option of `Yuzu::admin()` is now described in its docblock.

## 0.1.0

Released: YYYY-MM-DD

First release. Yuzu is an AI chat assistant for websites. It answers from the site's own pages
and facts, in English and Arabic, and runs on the free tiers of Groq, OpenRouter and Cloudflare
Workers AI. It is being piloted on muhammadikram.dev.

- **Platforms:** WordPress plugin (with WooCommerce products), Laravel package, plain-PHP folder
  for shared hosting, and the framework-free PHP core for other PHP apps.
- **Chat:** one-script widget (English/Arabic, right-to-left, phone and desktop). Answers only
  from the site's content and the owner's facts. WhatsApp and contact hand-off.
- **AI:** fallback across free providers with a free-only guard. Paid models are refused unless
  the owner turns them on in code.
- **Knowledge:** site crawler (sitemaps, robots.txt, noindex), Arabic-aware and cross-language search.
- **Admin panel:** keys with a Test button, settings with live preview, facts, crawl, chats,
  unanswered questions, usage, leads.
- **Leads and privacy:** in-chat lead form with UAE phone checks and consent, email/webhook
  notifications, working hours, real-estate pack, retention, visitor "Delete my chat",
  admin find/export/erase.
- **Docs:** [getting started](docs/getting-started.md), [free keys](docs/keys.md),
  [configuration](docs/configuration.md), [privacy](docs/privacy.md), [FAQ](docs/faq.md),
  [troubleshooting](docs/troubleshooting.md).
- **Release tooling:** `tools/check-versions.php`, `tools/make-pot.php` (WordPress translation
  template in `packages/wordpress/languages/`), and a release workflow that builds the zips when a
  `v*` tag is pushed.

Security review before release (all fixed, with tests):

- **Plain-PHP installer:** needs an unlock file uploaded to the Yuzu folder before it installs, so
  nobody else can claim a fresh upload. The MySQL check is locked until then and times out after 5 s.
- **Limits:** chat and lead limits use counters that "Delete my chat" does not reset. "Delete my
  chat" is itself limited to 20 an hour per visitor.
- **Privacy find/export/erase:** emails match whole addresses only, and phone numbers match in any
  format. Chats that only mention the person are listed for review, not exported or erased.
- **Crawler:** stays on the site's own scheme and port, refuses private addresses (allowed in dev
  mode or with `crawl.allow_private`), ignores sitemaps with a DOCTYPE, skips comments and reviews,
  and never takes over pages the host indexes itself. On WordPress multisite the site address is
  locked to `home_url()`.
- **Prompt injection:** page text goes into the prompt in marked, cleaned blocks. Reply links work
  only for the site, its allowed origins and the contact links; other links show as text with
  their domain.
- **Webhooks:** the address is checked once and pinned (no DNS rebinding). **Breaking for
  receivers:** each delivery now has `X-Yuzu-Timestamp` and `X-Yuzu-Delivery`, and
  `X-Yuzu-Signature: t=<ts>,v1=<hex>` signs `<ts>.<delivery>.<body>`
  (see [spec/week4.md](spec/week4.md)). The webhook key can be regenerated on its own.
- **Admin login:** a site-wide failure count adds a growing delay (up to 30 s) on top of the per-IP
  limit. Saved keys show only their last 4 characters.
- **Laravel:** soft-deleted records leave the index.
- A setting set in code now always wins over a value saved earlier in the panel.

Also new: `assistant.theme` (`auto`, `light` or `dark`) for sites that are always dark or always
light, and the page URL in the prompt is right for sites in a sub-folder.

Known limits: MySQL needs 5.7.9+ or MariaDB 10.2.2+ (see
[troubleshooting](docs/troubleshooting.md#mysql-specified-key-was-too-long)). Gemini is listed
but not used yet. The admin panel's own labels are in English.

The notes below are the weekly build log that led to this release.

Week 1, PHP core (see the [roadmap](docs/ROADMAP.md)):

- Provider catalogue in `spec/providers.json`: Groq (gpt-oss 20B and 120B), OpenRouter (free
  models with a free-only fallback list), Cloudflare Workers AI; Gemini listed but held back until
  geo routing.
- Free-only guard, fallback across providers, cooldowns on rate limits and bad keys, daily caps,
  usage log.
- SQLite (default) or MySQL storage with migrations and a table prefix.
- Chat API (`/chat`, `/feedback`, `/config`, `/health`) with origin checks, CORS, per-visitor
  limits, conversation limits and English/Arabic system messages.
- Settings in layers (defaults, host config, admin panel) and encrypted API keys with environment
  overrides.
- Facts knowledge source with Arabic normalisation, system prompt template with language rules.
- Hashed visitor IPs, 30-day chat retention.
- Test suite (no dependencies) and CI on PHP 8.1–8.4.

Week 2:

- Chat widget: one dependency-free script served at `/yuzu/widget.js`, Shadow DOM, floating or
  inline, English/Arabic with right-to-left, full screen on phones, saved history, starter
  questions, feedback, safe markdown (no HTML injection), WhatsApp/contact hand-off, dark mode,
  `Yuzu.*` API and events.
- Site crawler: sitemaps and robots.txt, same-site redirects only, canonical/noindex, main-content
  extraction, JSON-LD details, short steps for shared hosting; an empty run keeps the old index.
- Search index (BM25 on SQLite/MySQL) with Arabic normalisation and light stemming, and
  cross-language search: an Arabic question finds English pages and the other way round.
- A message no provider could answer is no longer stored, so retrying it is not counted twice.
- `Retry-After` tells apart the hourly and the daily limit.

Week 3:

- Admin panel at `/yuzu-admin/`: setup with a one-time setup code, password login (signed
  session cookie, CSRF token, login rate limit) or the host's own login.
- Screens: overview with a setup checklist and model status; AI keys (masked, encrypted, with a
  Test button); assistant settings with validation and a live preview; facts; website crawl with
  progress; test search; conversations; unanswered questions; usage.
- New look: dark theme with a yuzu-yellow accent; self-hosted Archivo, Space Grotesk and
  JetBrains Mono (OFL). The widget's default colour is now yuzu yellow `#FACC15`.

Week 4:

- Lead capture: in-chat form offered when the visitor asks to be contacted (`[[lead]]`) or the
  assistant can't answer; UAE phone normalisation; consent stored; honeypot and limits; personal
  data encrypted with blind indexes for search; email, signed webhook (SSRF-guarded) and host
  callback notifications; Leads screen with status, notes and CSV export.
- WhatsApp hand-off with an AI summary and a chat reference (`YZ-XXXX`).
- Working hours (time zone, two ranges a day, closed dates) in the widget, the prompt and lead
  replies.
- Business packs; the real-estate pack (UAE lead fields, starters, community synonyms in search,
  compliance rules).
- Privacy kit: consent gate and notice, visitor "Delete my chat", admin find/export/erase,
  lead retention, ready-made privacy-policy text in English and Arabic.
- Admin transcripts render the assistant's markdown safely.

Week 5:

- WordPress + WooCommerce plugin: tables in the WordPress database, panel in wp-admin with the
  WordPress login, widget added to the site, products kept in the search index (price in AED,
  stock, attributes), WordPress privacy exporter/eraser, WP-Cron cleanup and crawl, WP-CLI.
- Laravel package: `yuzu:install`, `yuzu:crawl`, `yuzu:cleanup`, `yuzu:status`; admin behind the
  `viewYuzu` gate; `@yuzu` / `<x-yuzu />`; `LeadCreated` event; `IndexesInYuzu` model trait.
- Plain-PHP folder for shared hosting: installer (SQLite or MySQL, data outside the web root),
  works with or without URL rewriting, `cron.php`.
- `tools/build.php`: deterministic release zips, minified assets for releases.
- Core: MySQL binary collation for search terms and URLs (migration 4), same-origin requests
  without an `Origin` header, the www / non-www twin of the site address, savepoints inside a
  host's transaction; MariaDB tests in CI.
