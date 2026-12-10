# Install on Cloudflare Workers

Template: `templates/cloudflare/`. The Worker is `createWorker()` from `@yuzu-ai/core/worker`; the
database is D1, the widget and admin panel files are served from the Worker's `ASSETS` binding, and
Cron Triggers do the crawling and clean-up. Everything is configured with `wrangler.toml` and secrets.

> **Workers Free to try, Workers Paid for a live site.** Tested on a free account on 10 Dec 2026:
> admin setup, login, a 30-page crawl and 20 chats (English and Arabic) all worked. But every
> request used more CPU than the 10 ms the free plan documents: chat about 70 ms (up to 185 ms),
> login about 130 ms, a crawl step up to 400 ms. Cloudflare let them run in that test, but it may
> stop such requests (error 1102) at any time. Nothing is published to npm yet, so deploy from the
> monorepo (see the template's README).
>
> Add a second AI provider: with only a free Groq key, a burst of chats can reach Groq's per-minute
> token limit and visitors briefly see "the AI service is busy".

| Setting | Where |
|---|---|
| `YUZU_SECRET` (required, 64 hex) | `npx wrangler secret put YUZU_SECRET` |
| `YUZU_SITE_URL`, `YUZU_SITE_NAME` | `[vars]` (read-only in the panel when set) |
| `YUZU_PUBLIC_PATH`, `YUZU_ADMIN_PATH` | `[vars]` (`/yuzu/`, `/yuzu-admin/`) |
| `YUZU_TABLE_PREFIX` | `[vars]` (default `yuzu_`) |
| `YUZU_CONFIG` | JSON string merged into the host config |
| AI keys `YUZU_GROQ_KEY`... | secrets, or save them in the panel |
| Email | `[[send_email]] name = "MAIL"` and `YUZU_MAIL_FROM` |

Cron Triggers: `*/5 * * * *` runs crawl steps only while a crawl is running or a refresh is due;
`17 3 * * *` runs the daily clean-up, then the crawl.

First admin login: `npx yuzu setup-code --secret <YUZU_SECRET>` prints the code locally (it depends
only on the secret), then open `/yuzu-admin/`.

Known limits: 100 bound parameters per D1 statement, no interactive transactions, no private-network
egress and no address pinning (see `spec/v0.3.md` 5.4), bundle under 1 MB gzipped (checked in CI).
