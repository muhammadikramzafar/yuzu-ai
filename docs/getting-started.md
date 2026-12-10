# Getting started

Yuzu is a chat assistant for your website. It answers visitors from your own pages and the facts
you write, in English and Arabic, and runs on free AI tiers (paid providers are optional). This page takes you from nothing to
a live assistant in about 15 minutes.

## 1. Choose your platform

| Your site | Use | Guide |
|---|---|---|
| WordPress (with or without WooCommerce) | the plugin zip `yuzu-ai-wordpress-<version>.zip` | [install/wordpress.md](install/wordpress.md) |
| Laravel 10, 11 or 12 | the Composer package `yuzu-ai/laravel` | [install/laravel.md](install/laravel.md) |
| Any other PHP site on shared hosting (cPanel, Plesk…) | the folder `yuzu-ai-standalone-<version>.zip` | [install/php.md](install/php.md) |
| Your own PHP app or framework | the core library (`packages/php-core`) | [configuration.md](configuration.md#core-options-new-yuzuyuzu) |

All of them need **PHP 8.1 or newer** with `curl`, `mbstring`, `openssl`, `json` and `dom`, plus
`pdo_sqlite` or `pdo_mysql`. MySQL must be 5.7.9+ or MariaDB 10.2.2+ (SQLite has no such limit).

The zips are attached to each release of the Yuzu repository (or come from whoever gave you
Yuzu). You can also build them yourself from a copy of the repository: `php tools/build.php all`.

### Laravel before the package is on Packagist

`composer require yuzu-ai/laravel` works once the package is published to Packagist. Until then,
install it from a local copy of the Yuzu repository with Composer path repositories. In your
app's `composer.json`:

```json
"repositories": [
    { "type": "path", "url": "../yuzu-ai/packages/php-core", "options": { "versions": { "yuzu-ai/core": "0.2.0" } } },
    { "type": "path", "url": "../yuzu-ai/packages/laravel", "options": { "versions": { "yuzu-ai/laravel": "0.2.0" } } }
]
```

Then `composer require yuzu-ai/laravel:^0.2` and continue with `php artisan yuzu:install`.

## 2. Get a free AI key

You need at least one. **Groq** is the quickest (about two minutes):

1. Open <https://console.groq.com/keys>, sign up, and click **Create API Key**.
2. Copy the key (it starts with `gsk_`).

Add **OpenRouter** and **Cloudflare Workers AI** too if you can: when one provider is busy or
over its daily limit, the next one answers. Step-by-step for all of them, with their free limits:
[keys.md](keys.md).

You don't need a paid AI provider. If you want one later (OpenAI, Anthropic Claude and others,
billed to your own account with a monthly budget), see [AI providers](providers.md). Paid AI stays
off until you turn it on.

## 3. First setup in the panel

Open the admin panel:

| Platform | Panel |
|---|---|
| WordPress | **Yuzu AI** in the wp-admin menu (your WordPress login) |
| Laravel | `https://your-site.com/yuzu-admin/` (your app's login and the `viewYuzu` Gate) |
| Plain-PHP folder | `https://your-site.com/yuzu/admin/` (setup code from the installer, then your own password) |

Then:

1. **AI providers:** paste your key and press **Test**. It should say OK.
2. **Assistant → Your business:** check the business name and the **website address**. The address
   must be exactly what visitors see in the browser, with `https://` (the `www.` twin is allowed
   automatically).
3. **Assistant:** set the greeting (English and Arabic), your **WhatsApp number** and **contact
   page**. Pick the business type: *General*, *Online shop* or *Real estate*. On WordPress with
   WooCommerce, *Online shop* is chosen for you.
4. **Assistant → Leads:** enter the email that should receive new leads ("Email new leads to"),
   then press **Send a test lead**. New leads are listed on the **Leads** screen.
5. Optional: working hours, privacy notice, consent before chatting.
6. Optional: **AI mode**. Leave it on *Free only* unless you want paid AI. To use paid AI, choose
   a paid mode, set a monthly budget, tick the confirmation and save. Also set a spending limit in
   each paid provider's own dashboard. See [providers.md](providers.md#how-paid-ai-works).

The live preview on the right is the real assistant: try a few questions.

## 4. Add knowledge

Yuzu only answers about your business from what it knows. Give it two kinds of knowledge:

- **Your pages:** **Knowledge → Crawl website**. Yuzu reads your sitemap and pages (it follows
  `robots.txt` and skips `noindex` pages, carts, logins and the like). On WordPress, WooCommerce
  products are added from the database automatically. Re-reading happens weekly (WordPress,
  Laravel) or every 7 days through the plain-PHP cron.
- **Facts:** short notes that must always be right: opening hours, delivery fees, return policy,
  areas you serve, prices you want quoted. Write them under **Knowledge → Facts**. Tick "Always give this to
  the assistant" for the most important ones.

Then use **Test search** and the preview to check answers. When the assistant doesn't know
something, it says so and offers your WhatsApp or contact page. Those questions appear under
**Unanswered**: add a fact for each one that matters.

## 5. Add the chat to your site

- **WordPress:** nothing to do. The chat button shows on every page.
- **Laravel:** add `@yuzu` before `</body>` in your main layout.
- **Plain-PHP folder:** paste the line the installer showed before `</body>` in your site's footer:
  `<script src="/yuzu/widget.js" defer></script>` (or the longer line it gave you).
- **Your own app:** `<script src="https://your-site.com/yuzu/widget.js" defer></script>`.

The button appears only when the assistant is ready (at least one working key).

## 6. Go-live checklist

- [ ] At least one key passes **Test**; two providers are better.
- [ ] **AI mode** is what you meant: *Free only*, or a paid mode with a budget you are happy with,
      a warning email address, and a spending limit set in each paid provider's dashboard.
- [ ] Using Gemini's free tier? A trusted visitor country source is set up, or Gemini is never
      used (see [Visitor country](configuration.md#visitor-country-geo)).
- [ ] The website address in the panel matches the browser address (`https`, `www.`).
- [ ] The chat button shows on the live site, also on a phone, and on an Arabic page if you have one.
- [ ] The crawl finished and **Test search** finds your main pages. Key facts are written.
- [ ] Ask 5–10 real customer questions, in English and Arabic. Check prices and promises.
- [ ] WhatsApp hand-off opens the right number.
- [ ] A test lead arrives by email (and webhook, if you use one).
- [ ] The daily clean-up runs: WP-Cron (WordPress), `schedule:run` cron (Laravel) or `cron.php`
      (plain PHP). Without it, old chats are not deleted.
- [ ] Your privacy policy mentions the assistant, the AI providers and how long chats are kept.
      The panel's **Privacy** page has ready text in English and Arabic. It lists the providers
      used in the current AI mode, so look at it again after you change the mode or the AI order.
      See [privacy.md](privacy.md).
- [ ] Behind Cloudflare or another proxy: the real visitor IP is passed (see
      [troubleshooting](troubleshooting.md#everyone-shares-one-limit)).
- [ ] The install secret is backed up (and kept outside the web root).
- [ ] Development mode (`dev` / `YUZU_DEV`) is off.

Something not working? See [troubleshooting.md](troubleshooting.md) and the [FAQ](faq.md).
All settings: [configuration.md](configuration.md).
