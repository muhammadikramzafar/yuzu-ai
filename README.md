# Yuzu AI

**An AI chat assistant for websites, in English and Arabic, that runs on free AI tiers, with
optional paid AI under a monthly budget.**

Yuzu answers your visitors' questions from your own website and the facts you write. It replies
in English or Arabic (including Gulf dialect and Arabizi), hands interested visitors over to
WhatsApp or a short lead form, and doesn't make up prices or promises. Install it the normal way
for your platform, paste a free API key in its admin panel, and it's live.

> **Status: v0.3.0.** It works on WordPress (+ WooCommerce), Laravel, plain PHP, Node.js,
> Cloudflare Workers and Docker, and is being piloted on [muhammadikram.dev](https://muhammadikram.dev). Versions stay 0.x until the public
> launch (1.0). Expect rough edges; test it on your site before relying on it. See the
> [roadmap](docs/ROADMAP.md) and the [changelog](CHANGELOG.md).

## Documentation

- [Getting started](docs/getting-started.md): choose a platform, get keys, set up, go live
- [Free AI keys](docs/keys.md): Groq, OpenRouter, Cloudflare Workers AI, Gemini, SambaNova, with their free limits
- [AI providers](docs/providers.md): all 20 providers, free and paid, with prices, data use, the
  AI mode and the monthly budget
- [Configuration](docs/configuration.md): every setting, environment variables, core options
- [Privacy and data](docs/privacy.md): what is stored, what goes to AI providers, UAE PDPL notes
- [FAQ](docs/faq.md) and [troubleshooting](docs/troubleshooting.md)
- Install guides: [WordPress](docs/install/wordpress.md) · [Laravel](docs/install/laravel.md) ·
  [plain PHP / shared hosting](docs/install/php.md)

## What it does

- **Free to run.** Uses the free tiers of Groq, OpenRouter and Cloudflare Workers AI (and Gemini
  and SambaNova if you add them), one after another: when one is busy, the next answers.
- **Paid AI, only if you want it.** OpenAI, Anthropic Claude, Mistral, DeepSeek, xAI, Azure
  OpenAI, any OpenAI-compatible endpoint and more, with your own key. Off by default. A paid AI
  mode needs a monthly budget and your confirmation; Yuzu warns you at 80% and pauses paid AI at
  100%. Testing a key never costs anything.
- **Arabic and English.** Replies in the visitor's language and matches Arabic spelling variants.
  Arabic questions find English pages and the other way round. The widget switches to
  right-to-left for Arabic.
- **Answers only from your content.** Your pages (crawled from your sitemap), your facts and, on
  WooCommerce, your products. When it doesn't know, it says so and points to WhatsApp or your
  contact page.
- **Leads.** A short in-chat form (UAE phone numbers checked, consent recorded), email or webhook
  notification, WhatsApp hand-off with a summary and a reference. Knows your working hours.
- **Business packs.** The online-shop pack covers UAE delivery, cash on delivery, returns,
  Tabby/Tamara and VAT, and never claims to see orders; on WooCommerce it also reads your shop's
  delivery zones and payment methods. The real-estate pack adds lead fields, starter questions,
  UAE community names for search, and strict rules for prices, permits and returns.
- **Private by design.** Keys are encrypted on your server. Visitor IPs are stored only as keyed
  hashes and never sent to AI providers. The visitor's country (used only for Gemini's free tier)
  is never stored or sent. Chats are deleted after 30 days, leads after 365
  (configurable). Lead details are encrypted. Visitors can delete their chat; the admin can find,
  export or erase one person's data.
- **Runs where your site runs.** PHP 8.1+ with SQLite or MySQL. Shared hosting is fine.

## AI providers

| | Providers |
|---|---|
| Free plans | Groq, OpenRouter (`:free` models), Cloudflare Workers AI, Google Gemini (free tier only for visitors outside the EEA, the UK and Switzerland), SambaNova Cloud |
| Paid, your own key | OpenAI, Anthropic Claude, Mistral, DeepSeek, xAI Grok, Cerebras, Together AI, Fireworks AI, Perplexity, Cohere, Alibaba Cloud Qwen, Moonshot AI Kimi, Hugging Face Inference Providers, Azure OpenAI, a custom OpenAI-compatible endpoint (e.g. a self-hosted model) |

The AI mode decides what is used: *Free only* (default), *Free first*, *Paid first* or *Paid
only*. Prices are estimates checked on 8 Dec 2026. Details for each provider:
[docs/providers.md](docs/providers.md).

## Platforms

| Platform | Package | v0.3.0 |
|---|---|---|
| WordPress + WooCommerce | `yuzu-ai-wordpress-0.3.0.zip` | ✅ [install](docs/install/wordpress.md) |
| Laravel 10–12 | `yuzu-ai/laravel` (Composer) | ✅ [install](docs/install/laravel.md) |
| Any PHP site, shared hosting | `yuzu-ai-standalone-0.3.0.zip` | ✅ [install](docs/install/php.md) |
| Your own PHP app | `yuzu-ai/core` (`packages/php-core`) | ✅ [core options](docs/configuration.md#core-options-new-yuzuyuzu) |
| Node.js (node:http, Express, Fastify, Next.js) | `@yuzu-ai/core` (`packages/node-core`, not on npm before 1.0) | ✅ [install](docs/install/node.md) |
| Cloudflare Workers + D1 | `templates/cloudflare` (Workers Paid for a live site) | ✅ [install](docs/install/cloudflare.md) |
| Docker | `docker/Dockerfile` (build it yourself) | ✅ [install](docs/install/docker.md) |

Requirements: PHP 8.1+ with `curl`, `mbstring`, `openssl`, `json`, `dom`, and `pdo_sqlite` or
`pdo_mysql`. MySQL 5.7.9+ or MariaDB 10.2.2+ when using MySQL. Node.js 22.13+ for the Node core
(SQLite, MySQL/MariaDB, Postgres or D1).

## Try it locally

From a copy of this repository, with PHP 8.1+ (`curl`, `mbstring`, `openssl`, `pdo_sqlite`):

```bash
php -S localhost:8787 examples/php-dev/server.php
```

Open <http://localhost:8787>. Without a key it answers in test mode. For real answers, get a free
key ([keys.md](docs/keys.md)), copy `examples/php-dev/config.example.php` to `config.local.php`
and paste it there (or set `YUZU_GROQ_KEY`). Crawl a site so it has something to answer from:

```bash
php examples/php-dev/crawl.php https://your-site.com 200
```

The admin panel is at <http://localhost:8787/yuzu-admin/> (the setup code is on the dev test page).

## Use the core in your own PHP app

```php
require 'packages/php-core/autoload.php'; // or Composer: yuzu-ai/core

$yuzu = new Yuzu\Yuzu([
    'secret'   => getenv('YUZU_SECRET'),               // 64 random hex chars, outside the web root
    'database' => ['sqlite' => '/path/outside/webroot/yuzu.sqlite'],
    'config'   => [
        'site'      => ['name' => 'Palm Homes', 'url' => 'https://palmhomes.ae'],
        'assistant' => ['whatsapp' => 'https://wa.me/9715XXXXXXXX', 'contact_url' => 'https://palmhomes.ae/contact'],
    ],
]);
$yuzu->install(); // creates the tables; safe to run again

// Route https://palmhomes.ae/yuzu/* to:
$yuzu->api()->handle(Yuzu\Http\Request::fromGlobals('/yuzu'))->send();

// The admin panel at https://palmhomes.ae/yuzu-admin/ (built-in password login):
$yuzu->admin(['path' => '/yuzu-admin/', 'public_api' => '/yuzu/'])
    ->handle(Yuzu\Http\Request::fromGlobals('/yuzu-admin'))->send();

// From cron or CLI: build the search index from the site, in short steps
$crawler = $yuzu->crawler(['max_pages' => 300]);
$crawler->start();
while (!$crawler->step(20.0)['done']) {}

// Daily: delete chats, usage rows and leads past their retention
$yuzu->cleanup();
```

Then add the widget before `</body>`:

```html
<script src="https://palmhomes.ae/yuzu/widget.js" defer></script>
```

All options: [configuration.md](docs/configuration.md). HTTP APIs: [spec/api.md](spec/api.md) and
[spec/admin-api.md](spec/admin-api.md). Widget options: [packages/widget/README.md](packages/widget/README.md).

## Project layout

```
spec/                API contract, provider list, prompt template, packs, shared test fixtures
packages/php-core    the PHP engine (providers, fallback, storage, limits, chat API, crawler, search)
packages/widget      the chat widget (one dependency-free script)
packages/admin       the admin panel (one script + stylesheet, self-hosted fonts)
packages/wordpress   the WordPress plugin
packages/laravel     the Laravel package
packages/standalone  the plain-PHP folder for shared hosting
examples/php-dev     local development server
docs/                guides
tools/               build, version check, translation template, spec sync
```

## Development

```bash
php tools/sync-spec.php                 # after editing anything in spec/
cd packages/php-core && php tests/run.php
node --test packages/widget/test/ packages/admin/test/   # widget + panel tests (Node 18+)
php tools/check-versions.php            # all version strings agree with Yuzu::VERSION
php tools/make-pot.php                  # refresh the WordPress translation template
php tools/build.php all                 # release zips in dist/
```

**Releasing:** set the version in `packages/php-core/src/Yuzu.php`, the WordPress plugin header,
`YUZU_AI_VERSION` and `readme.txt`; date the `CHANGELOG.md` section (`Released: YYYY-MM-DD`);
run `php tools/check-versions.php`; then push a tag `vX.Y.Z`. The release workflow tests, builds
both zips and publishes a GitHub Release with the changelog section as notes.

## Help

Yuzu is built by [Muhammad Ikram Zafar](https://muhammadikram.dev). Get in touch through the
website for help setting it up on your site. Security issues: see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
