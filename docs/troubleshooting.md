# Troubleshooting

Start with the **health check**. It answers without a login and shows whether Yuzu runs and has
a working AI setup:

| Platform | Address |
|---|---|
| WordPress | `https://your-site.com/wp-json/yuzu/v1/health` (plain permalinks: `/?rest_route=/yuzu/v1/health`) |
| Laravel | `https://your-site.com/yuzu/health` |
| Plain-PHP folder | `https://your-site.com/yuzu/health` (no URL rewriting: `/yuzu/index.php/health`) |

```json
{ "ok": true, "version": "0.3.1", "ready": true, "providers": 3 }
```

`ready: false` means no AI provider is set up. `providers` is how many models can be used in the
current AI mode (in *Paid only*, paid models only).

To see an API error, open your browser's developer tools (F12) → **Network**, reload, and click
the red `config` or `chat` request. The answer looks like
`{"ok": false, "error": "forbidden_origin", ...}`.

## The chat button doesn't appear

The widget stays hidden when the assistant isn't ready, on purpose. Check in this order:

1. **No working key.** Health says `"ready": false`, or the panel's overview shows no model.
   Add a key under **AI providers** and press **Test** ([free keys](keys.md)). In *Paid only*
   mode, at least one paid model with a price must be in the AI order.
2. **The assistant is switched off.** "The assistant is on" is unticked in the panel
   (**Assistant → Status**). `/config` then says `ready: false`.
3. **`403 forbidden_origin`** on the `config` request: see the next section.
4. **The script tag is missing or changed.** View the page source and look for `widget.js`.
   - WordPress adds it by itself. If a theme or plugin uses the `yuzu_ai_show_widget` filter, it may hide it.
   - Plain PHP and Laravel: the tag (or `@yuzu`) must be in the layout that every page uses.
5. **An optimisation plugin changed the script.** Exclude `yuzu.js` from "combine", "defer"
   or "delay JavaScript" options and from Cloudflare Rocket Loader. The script reads its own
   `<script>` tag to find the API.
6. **A cached page from before the install.** Clear the page cache (and the CDN cache).

## 403 forbidden_origin

The chat API only answers pages of your own site, so others can't use your AI keys. The browser's
address must match the **site address** setting exactly in:

- **`https` or `http`**: `http://example.ae` and `https://example.ae` are different origins.
  Make the site address `https://…` and redirect `http` to `https`.
- **`www.` or not**: the twin is allowed automatically (`example.ae` ↔ `www.example.ae`), but
  other subdomains (`shop.example.ae`) are not.
- **The port**, on test servers (`localhost:8080`).

Fix it in the panel under **Assistant → Your business → Website address**, or add the other address
under **Other websites allowed** (`allowed_origins`, up to 10, no paths). On Laravel the site
address comes from `YUZU_SITE_URL` or `APP_URL` (run `php artisan config:clear` after changing it).
On WordPress it starts as **Settings → General → Site Address**.

A widget on a different domain from the Yuzu install needs that domain in **Other websites allowed**.

## 503 unavailable

No AI provider could answer this message. Visitors see a short "try again" message, and the
message isn't stored, so they can send it again.

- **All providers resting or over their limit.** Open the panel's **Overview**: each model shows
  `ok`, `resting` or `capped`. A free tier's daily limit resets at the provider's reset time
  (Cloudflare: 00:00 UTC). Add another provider so there is always a fallback.
- **A key was revoked or is wrong.** It shows as resting for an hour. Paste a new key and press
  **Test** (a good test ends the rest).
- **Only one provider, and it is slow.** Each provider has 25 seconds and all together 40
  (`limits.timeout`, `limits.total_timeout`).
- **The server can't reach the provider.** Some hosts block outgoing connections. Ask your host
  to allow HTTPS to `api.groq.com`, `openrouter.ai` and `api.cloudflare.com` (and the address of
  any other provider you use, from its `base_url` in `spec/providers.json`).
- **Paid AI is paused** and the mode is *Paid only*: see the next section.

`503 disabled` is different: the assistant is switched off (`enabled`).

## Paid AI is paused

The panel shows a red banner, and you got an email "paid AI paused until …". This month's budget
is used up (by Yuzu's estimate), so Yuzu stops calling paid models:

- In *Free first* and *Paid first*, free models keep answering. Visitors notice nothing, unless the
  free models are busy too.
- In *Paid only*, visitors see the busy message until paid AI starts again.

Paid AI starts again at 00:00 UTC on the 1st (04:00 in Dubai), or as soon as you raise the monthly
budget under **AI mode** (a higher budget needs the confirmation box ticked again). Before you
raise it, look at **Usage**: the cost per model and the cost per conversation show where the money
went. A few very long chats, or a model that costs more than you expected, are the usual causes.

The **Overview** can also show paid models as *paused* when paid AI isn't allowed at all: the mode
is *Free only*, the budget is 0, the confirmation is missing, or the site's code sets `allow_paid`
to `false`.

## Budget warnings

- **"80% of this month's AI budget used":** one email a month, and a banner in the panel. Nothing
  stops yet. Raise the budget, switch the order to free first, or let it pause at 100%.
- **No budget emails arrive:** they go to **Email for budget warnings**, else to the lead email.
  With both empty, warnings show in the panel only. They use the same mailer as lead emails, so
  the advice under [Leads](#leads) applies.
- **Yuzu's figure doesn't match the provider's bill:** Yuzu's costs are estimates (see
  [the FAQ](faq.md#why-are-yuzus-costs-different-from-my-providers-bill)). Always set a spending
  limit in each provider's own dashboard too.
- **The provider billed calls that Yuzu shows as free:** a provider with a free and a paid plan
  (Groq, Cloudflare, Gemini, SambaNova) is on its paid plan. Set **My account is on** to **Paid
  plan** on its card under **AI providers**.

## Gemini isn't used for some visitors (or at all)

That is on purpose. On the free plan, Gemini may only answer visitors whose country is **known**
and is outside the EEA, the UK and Switzerland (Google's terms). For everyone else Yuzu skips it
and asks the next model, without a usage row.

- **Never used:** Yuzu has no trusted country source, so every visitor counts as unknown. The AI
  order notes this. Set up a source under [Visitor country](configuration.md#visitor-country-geo):
  the WordPress filter, the Laravel `geo` setting, the plain-PHP `country_header`, or, if your site
  is reachable only through Cloudflare, **Trust Cloudflare's country header** under **AI mode →
  Visitor country**.
- **Not used for visitors from Europe, the UK or Switzerland:** correct. If you need Gemini for
  them, use Gemini's paid plan (set **Paid plan** on its card; it is then billed and counted
  against the budget).
- **Cloudflare toggle on but still unknown:** Cloudflare sends `XX` when it has no country and `T1`
  for Tor; both count as unknown. A country source set in your platform's code is used instead of
  the Cloudflare header, also when it says unknown.

## Key test: "can't check without a paid call"

Testing a key never makes a paid call. For paid providers Yuzu only reads the provider's model list.
**Alibaba Cloud Qwen** has no model list, so there is nothing free to check: the test says the key
can't be checked without a paid call, and makes none. That is not an error. The first real answer
checks the key: after you turn Qwen on, watch **Overview**. If Qwen shows as resting there, the key
or region is wrong (use a key from the Singapore region).

Other test results for paid providers:

- **The key works but answers fail:** the account may have no credit or billing off. The provider
  is then rested for an hour. Top it up and press **Test**.
- **"Couldn't load the list. Showing Yuzu's built-in list."** under **Choose models**: the list
  request failed (the reason is in brackets), so Yuzu shows the models it knows. You can still add
  one.
- **Azure: "Use your Azure endpoint, like https://my-resource.openai.azure.com"**: the endpoint
  must be your resource's address on `openai.azure.com`, `cognitiveservices.azure.com` or
  `services.ai.azure.com`, with no path.
- **Custom endpoint: "That address is on a private network"**: see
  [providers.md](providers.md#custom-endpoint).
- **A paid model shows "no price set" in the AI order:** Yuzu knows no price for it, so it is never
  called. Enter a price under **Choose models** (Azure and custom endpoints always need one).

## 429 rate_limited

One visitor sent more than `limits.per_ip_hour` (20) messages in an hour or `limits.per_ip_day`
(60) in a day. Raise them in the panel under limits if real visitors hit them.

### Everyone shares one limit

If many visitors get `429` at the same time, Yuzu sees your proxy's or CDN's IP for everyone.
Pass the real visitor IP:

- **WordPress** behind Cloudflare:
  `add_filter( 'yuzu_ai_client_ip', fn ( $ip ) => $_SERVER['HTTP_CF_CONNECTING_IP'] ?? $ip );`
  (only if your server can't be reached around the proxy).
- **Laravel:** set up `TrustProxies` for your load balancer or CDN.
- **Plain PHP:** `'ip_header' => 'HTTP_CF_CONNECTING_IP'` in `config.php`.

## The crawl finds nothing (or too little)

The crawler (user agent `YuzuBot`) starts from the site address, reads `robots.txt` and the
sitemaps, then follows links (up to 4 links deep, 200 pages by default).

- **Wrong site address.** It must be the public address, with the right `https` and `www.`.
  The crawler never leaves that host (and its `www.` twin).
- **robots.txt blocks it.** A `Disallow: /` for `*` (or for `YuzuBot`) stops it. Allow it:

  ```
  User-agent: YuzuBot
  Allow: /
  ```

- **No sitemap, and pages aren't linked from the home page.** Yuzu reads the sitemaps listed in
  `robots.txt`, else `/sitemap.xml`, `/sitemap_index.xml` or `/wp-sitemap.xml`. Add a sitemap
  (most SEO plugins make one).
- **Pages are `noindex`.** Pages with `<meta name="robots" content="noindex">` (or
  `<meta name="yuzubot" content="noindex">`) are skipped. Staging sites and WordPress with
  **"Discourage search engines"** ticked often add it to every page.
- **Skipped on purpose:** login, cart, checkout, account, search, feed, tag and author pages.
  On WordPress with WooCommerce, product pages are skipped because products are indexed from the
  database.
- **Pages built only with JavaScript.** The crawler reads the HTML the server sends; it doesn't
  run JavaScript. Add the key information as **Facts** in the panel.
- **A firewall or "bot protection" blocks it** (Cloudflare, Sucuri, Wordfence). Allow your own
  server's IP or the `YuzuBot` user agent.
- **Redirects to another domain** are not followed.

Look at the panel's **Knowledge** page: each page shows its status and why it was skipped.
An empty crawl keeps the old index.

## MySQL: "Specified key was too long"

Yuzu's MySQL tables use `utf8mb4` and indexed text columns of up to 500 characters (2,000 bytes).
That needs:

- **MySQL 5.7.9 or newer**, or **MariaDB 10.2.2 or newer** (with their default `DYNAMIC` row
  format and large index prefixes).

On MySQL 5.6, MariaDB 10.1 or older, or a server set to the `COMPACT` row format, creating the
tables fails with `Specified key was too long; max key length is 767 bytes`. What to do:

- Ask your host for a newer MySQL/MariaDB (most hosts offer one).
- Or use **SQLite** instead: the plain-PHP installer offers it; on Laravel set `YUZU_SQLITE` to a
  file path. (WordPress always uses the WordPress database.)
- If you run the server yourself, upgrading MySQL/MariaDB is the practical fix. Yuzu does not
  set a row format on its tables, so the server's default must allow long index keys.

## Caching plugins and CDNs

- The chat API sends `Cache-Control: no-store`. A CDN rule that "caches everything" must exclude
  it: `/yuzu/*` (Laravel, plain PHP), or `/wp-json/yuzu/*` and `?rest_route=/yuzu/*` (WordPress).
- On WordPress the plugin tells WP Super Cache, W3 Total Cache, WP Rocket and LiteSpeed Cache not
  to cache the API, and keeps `yuzu.js` out of JavaScript combining/delaying in WP Rocket,
  LiteSpeed, Autoptimize and Cloudflare Rocket Loader. Other optimisers: exclude `yuzu.js` by hand.
- The widget reads its texts and colour from the API each time, so panel changes show at once.
  If they don't, a CDN is caching the API: add the exclusion above.

## Cron on shared hosting

Cron deletes old chats and leads and re-reads your pages. Without it, nothing old is deleted.

- **Plain-PHP folder:** cPanel → **Cron Jobs** → **Once Per Hour**:
  `php -q /home/ACCOUNT/public_html/yuzu/cron.php`. If `php` isn't found, use the full path your
  host gives (e.g. `/usr/local/bin/php` or `/usr/local/bin/ea-php82`). If only web addresses are
  allowed: `wget -q -O /dev/null "https://your-site.com/yuzu/cron.php?token=YOUR_TOKEN"` (the
  token is `cron_token` in `config.php`; a wrong token gets `403`).
- **WordPress:** WP-Cron runs when someone visits the site. On quiet sites, or with
  `DISABLE_WP_CRON`, add a real cron that calls `wp-cron.php` (most hosts document this), or run
  `wp cron event run --due-now` from cron. `wp yuzu cleanup` runs the clean-up by hand.
- **Laravel:** you need Laravel's usual entry, `* * * * * php /path/to/artisan schedule:run`.
  `php artisan yuzu:status` shows the setup.

## Admin panel problems

- **Plain PHP, lost the setup code:** run `php yuzu/cron.php --setup-code`, or reinstall (see
  [install/php.md](install/php.md#troubleshooting)).
- **Plain PHP, forgot the password:** delete the `secret.admin_password` row in `yuzu_settings`;
  the panel then asks for the setup code again.
- **Laravel, 403:** your user doesn't pass the `viewYuzu` Gate.
- **WordPress:** the panel needs the `manage_options` capability (filter `yuzu_ai_capability`).
- **Saved keys or leads can't be read** after a move or restore: the install secret changed. Put
  back the old secret (WordPress `YUZU_SECRET` / `yuzu_ai_secret`, Laravel `YUZU_SECRET`, plain
  PHP `config.php`).

## Leads

- **No email:** set **Email new leads to** in the panel's lead settings, then press **Send a test lead**. Lead emails use the
  site's mailer (WordPress `wp_mail`, Laravel's mailer, PHP `mail()` on plain PHP). On shared
  hosting `mail()` is often filtered as spam; use an SMTP plugin on WordPress, or set
  `mail_from` to an address on your own domain.
- **Webhook not called:** it must be a public `https://` address (no local or private IPs). It
  has 5 seconds; failures are logged and never shown to visitors.
- **Phone number refused:** numbers must be valid international numbers; UAE mobiles are
  `+971 5X XXX XXXX` (local `05X…` is converted).

More platform-specific help: [WordPress](install/wordpress.md), [Laravel](install/laravel.md#troubleshooting),
[plain PHP](install/php.md#troubleshooting).
