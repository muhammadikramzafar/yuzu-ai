# Yuzu AI on Cloudflare Workers

Runs the Yuzu core on a Worker with a D1 database and Cron Triggers. **Workers Free is fine to try,
use Workers Paid for a live site:** on a free account (tested 10 Dec 2026) setup, login, crawling and
chat all worked, but each request used more than the free plan's documented 10 ms of CPU (chat about
70 ms, login about 130 ms, a crawl step up to 400 ms), so Cloudflare may stop them at any time.

Details: `docs/install/cloudflare.md` in the repository.

## Deploy (from the monorepo, until 1.0)

```bash
npm install                                   # at the repository root (links @yuzu-ai/core)
cd templates/cloudflare
npx wrangler d1 create yuzu                   # put the printed database_id into wrangler.toml
npx wrangler secret put YUZU_SECRET           # 64 hex characters: npx yuzu secret
# set YUZU_SITE_URL and YUZU_SITE_NAME under [vars] in wrangler.toml
npx wrangler deploy --assets ../../packages/node-core/resources
npx yuzu setup-code --secret <the same secret>   # first admin login at /yuzu-admin/
```

A standalone copy of this folder (after 1.0, `npm install` brings `@yuzu-ai/core`) deploys with
`npx wrangler deploy`, because `wrangler.toml` already points `[assets]` at
`node_modules/@yuzu-ai/core/resources`.

The "Deploy to Cloudflare" button only works once the repository is public and `@yuzu-ai/core` is on npm.

Embed tag: `<script src="https://your-worker.example/yuzu/widget.js" defer></script>`
(or on your site's own domain, with a route for `your-site.example/yuzu/*` and `/yuzu-admin/*`).

## Local run

`cp .dev.vars.example .dev.vars`, fill `YUZU_SECRET`, then `npx wrangler dev --local` (local D1).
