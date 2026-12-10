# Yuzu AI on Cloudflare Workers

Runs the Yuzu core on a Worker with a D1 database and Cron Triggers. **Needs Workers Paid**: the
admin login (bcrypt) and crawling need more than the 10 ms of CPU the free plan gives per request.
Chat requests are mostly waiting for D1 and the AI provider and fit either plan.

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
