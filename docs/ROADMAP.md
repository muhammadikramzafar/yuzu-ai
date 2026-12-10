# Roadmap

Yuzu aims to be the easiest way to add an AI assistant to an existing website: install it the
normal way for your platform, paste free API keys in the admin panel, done.

Versions stay 0.x until the public launch, which will be 1.0.

## Up to the public launch (1.0)

| Step | What | Status |
|---|---|---|
| 1 | PHP core: free provider chain with fallback, free-only guard, storage (SQLite/MySQL), chat API, rate limits, encrypted keys | ✅ done |
| 2 | Chat widget (English/Arabic, right-to-left, Shadow DOM, phone + desktop); site crawler; Arabic-aware and cross-language search | ✅ done |
| 3 | Admin panel: setup wizard, keys with a Test button, assistant settings with live preview, knowledge rebuild, conversations, unanswered questions, usage | ✅ done |
| 4 | Lead capture (+971 phone validation, consent), WhatsApp hand-off with a chat summary, working hours; real-estate pack; privacy kit (consent notice, retention, export/delete) | ✅ done |
| 5 | WordPress + WooCommerce plugin, Laravel package, plain-PHP folder | ✅ done |
| 6 | Pilot on real sites, documentation, first release (v0.1.0) | in progress: docs and release tooling done, pilot on muhammadikram.dev |
| 0.2 | Paid providers, budget, geo, e-commerce pack: 20 providers (free plans plus paid ones with your own key, Azure OpenAI and custom endpoints), AI mode, monthly budget with 80% warning and pause at 100%, costs on the Usage screen, Gemini's free tier with visitor-country routing, e-commerce pack and WooCommerce store facts ([providers](providers.md)) | ✅ done |
| 0.3 | Node.js core with the PHP core's behaviour (node:http, Express, Fastify, Next.js), SQLite, MySQL, Postgres and D1, Cloudflare Workers template, Docker image; proven equal by shared fixtures, a 136-test HTTP conformance suite and interop tests ([Node](install/node.md), [Cloudflare](install/cloudflare.md), [Docker](install/docker.md)) | ✅ done |

## After 1.0

- **Packagist:** ✅ done: `yuzu-ai/core` and `yuzu-ai/laravel` are published from read-only split repositories.
- **v1.2:** `@yuzu-ai/core` on npm, a published Docker image and a one-click Deploy to Cloudflare button (the code is in 0.3).
- **v1.3:** self-hosted Arabic models (Falcon / Jais) for data that must stay in the country;
  clinic and services packs; WordPress.org directory listing.

Ideas and requests are welcome: get in touch through [muhammadikram.dev](https://muhammadikram.dev).
