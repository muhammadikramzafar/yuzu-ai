# Install Yuzu on WordPress (and WooCommerce)

This guide is for WordPress site owners. It takes about 5 minutes and needs no FTP or terminal.

> **Arabic summary:** ارفع ملف yuzu-ai-wordpress من «إضافات ← أضف جديد ← رفع إضافة» وفعّله. افتح «Yuzu AI» في
> القائمة، والصق مفتاح Groq المجاني في «AI providers» واضغط Test. تظهر نافذة المحادثة في كل صفحات موقعك، وإذا كان
> لديك WooCommerce فإن المساعد يعرف منتجاتك وأسعارها ومخزونها تلقائياً.

## What you need

- WordPress **6.5 or newer**, PHP **8.1 or newer** with `mbstring` and `openssl`, and `curl` (WordPress uses it for HTTP; without it Yuzu refuses requests it cannot pin to a checked address)
  and `dom` (almost every host has them; the plugin tells you if one is missing).
- A free AI key. The panel shows where to get one (Groq takes two minutes).
- WooCommerce is optional. When it is active, products are indexed automatically.

## 1. Install and activate

1. Download `yuzu-ai-wordpress-<version>.zip` from the releases page.
2. In wp-admin go to **Plugins → Add New → Upload Plugin**, choose the zip, **Install Now**, then **Activate**.

On activation the plugin:

- creates its tables in your WordPress database (`wp_yuzu_*`, with your own table prefix);
- creates the encryption secret (see [Keep the secret in wp-config.php](#keep-the-secret-in-wp-configphp));
- copies your **site title, address and tagline**, the **admin e-mail** (for lead notifications),
  your **Contact page** (a published page with the slug `contact` or `contact-us`) and your
  **privacy policy page** into the assistant's settings. These are copied once and are yours to
  change in the panel afterwards. If you later change the site title, tagline or address in
  WordPress, the assistant follows, unless you changed that value in the panel yourself;
- schedules a daily clean-up of old chats and a weekly re-read of your pages (the first one a few
  minutes after activation);
- with WooCommerce, starts indexing your products in the background, builds the **store facts**
  and, if no business type was chosen yet, picks the **Online shop** (e-commerce) pack.

## 2. Set it up in the panel

Open **Yuzu AI** in the admin menu. The panel opens inside wp-admin with your normal WordPress
login: there is no separate password.

1. **AI providers:** pick Groq (or another free provider), follow the sign-up link, paste the key
   and press **Test**. Add a second provider for fallback if you like. Paid providers are optional
   and stay off until you choose a paid **AI mode** with a budget ([AI providers](../providers.md)).
2. **Assistant:** check the business name, greeting (English and Arabic), WhatsApp number,
   colours and the lead form. The live preview on the right is the real assistant.
3. **Knowledge → Pages:** start a crawl to read your site immediately (otherwise the weekly
   job does it). Add short **Facts** for things that must always be right (opening hours, delivery
   fees, returns).

The chat button now shows on every page. Visitors whose site language is Arabic (`<html lang="ar">`,
which WordPress sets from **Settings → General → Site Language**) get the Arabic interface and greeting.

## WooCommerce

Every product your shop shows is kept in the assistant's search index with:
name, price with currency (as the shop displays it, with or without tax), sale price and end date,
stock status, SKU, categories, tags, visible attributes and attributes used for variations
(bedrooms, size, colour…), weight and dimensions, rating, short and long description.

Left out: drafts, private and password-protected products, products with catalog visibility
**Hidden**, and out-of-stock products if **WooCommerce → Settings → Products → Inventory → Hide
out of stock items** is on.

- Saving, trashing or deleting a product, and stock changes, update the index straight away (changes
  made during a customer's checkout are applied a few seconds later in the background).
- A full sync runs on activation, after plugin updates and weekly, in batches of 50 through
  WooCommerce's Action Scheduler, so large shops don't time out. Start one any time with
  **Yuzu AI → Plugin settings → Sync products now** (or `wp yuzu sync-products`).
- The site crawler skips product pages, because the database copy is exact.

Visitors can then ask things like "Do you have a dallah under 200 AED?" or "Which cushions are on sale?".

### Store facts and the e-commerce pack

With WooCommerce active, the plugin also writes one **Store facts** document from your shop's own
settings and keeps it in the search index:

| Fact | Taken from |
|---|---|
| Store address | **WooCommerce → Settings → General** (address, city, postcode, country) |
| Prices, currency and VAT | the shop currency; with taxes on, whether prices include tax and the standard rate for your store's country |
| Delivery and shipping zones | each zone with at least one enabled method: method names, flat-rate costs (or "cost shown at checkout"), free-shipping rules, local pickup |
| Payment methods | the names of enabled payment methods, plus whether cash on delivery is available (and for which delivery methods) and whether Tabby or Tamara is offered |
| Return and refund policy | a link to your returns page, if it is published |
| Order tracking and account | links to **My account**, **My account → Orders** and an order tracking page, if you have one |
| Terms and conditions | a link to your terms page, if set |

It reads **only shop settings**: never orders, customers or payment credentials. It is rebuilt
about a minute after you change one of these settings, and daily. Pages with a password are left
out.

On activation, when WooCommerce is active and no business type was chosen, the plugin sets the
pack to **Online shop** (`ecommerce`). You can change it under **Assistant**. The pack keeps the
assistant from claiming it can see orders, makes it point order questions to your tracking or
account page, and lets it quote delivery, cash on delivery, returns, Tabby/Tamara and VAT only
from your facts and pages. Write anything the settings don't cover (delivery times, remote areas,
cash on delivery fees) as **Facts**. More: [configuration](../configuration.md#business-packs-pack).

To change or remove the store facts, use the `yuzu_ai_store_facts` filter (heading → lines;
return an empty array to remove the document). Under an answer the chat links to the page a section
is about (returns, checkout, terms, account, a published shipping policy page); a section without a page gets no
link, and `yuzu_ai_store_fact_pages` sets or clears it:

```php
add_filter( 'yuzu_ai_store_facts', function ( array $sections ) {
    $sections['Delivery and shipping zones'][] = 'Same-day delivery in Dubai for orders before 12:00.';
    return $sections;
} );
```

## Plugin settings

**Yuzu AI → Plugin settings** has the few WordPress-side options:

- **Site crawl:** re-read the site every week (on by default).
- **When the plugin is deleted:** tick to delete all Yuzu data (tables, keys, chats, leads, options)
  when you delete the plugin. Unticked, deleting the plugin keeps everything for a later reinstall.
- Product sync status and **Sync products now**.
- Where the data lives, the chat API address and the next scheduled jobs.

Deactivating the plugin only stops the scheduled jobs.

## Keep the secret in wp-config.php

Yuzu encrypts API keys and lead details with a secret. By default it is created on activation and
stored in the `yuzu_ai_secret` option (not autoloaded). For extra safety (a database dump alone then
can't decrypt anything), put it in `wp-config.php`, above "That's all, stop editing!":

```php
define( 'YUZU_SECRET', 'paste 64 random hex characters here' );
```

- On a **new** site, set it before saving any keys. Generate one with
  `php -r "echo bin2hex(random_bytes(32));"`.
- On a site that already has keys or leads, use the **existing** value: copy it from the
  `yuzu_ai_secret` option (`wp option get yuzu_ai_secret`). A different value makes saved keys and
  leads unreadable; the plugin warns you on the Plugins screen if they differ.

## Privacy

- Data stays in your WordPress database. Visitor IPs are stored only as keyed hashes. Chats are
  deleted after 30 days and leads after 365 (change it in the panel).
- **Tools → Export Personal Data / Erase Personal Data** include Yuzu's leads with that e-mail
  address and the chats linked to them or mentioning it. The panel's **Privacy** page can also
  search by phone number or chat reference.
- **Settings → Privacy → Policy guide** shows suggested text (English and Arabic) for your policy,
  built from your settings and the AI services in use.

## Visitor country

Yuzu uses the visitor's country only to decide whether Gemini's free tier may answer (not for
visitors in the EEA, the UK or Switzerland). It is never stored or sent to an AI provider. The
plugin ships no country lookup. Without one, Gemini's free tier is simply never used. You don't
need this unless you use Gemini's free tier.

Give Yuzu the country with the `yuzu_ai_visitor_country` filter. It gets `null` and `$_SERVER`,
and returns a two-letter code or `null` for unknown. Add it in a small plugin or your theme's
`functions.php`.

Behind Cloudflare, when your server accepts traffic from Cloudflare only:

```php
add_filter( 'yuzu_ai_visitor_country', fn ( $country, $server ) => $server['HTTP_CF_IPCOUNTRY'] ?? null, 10, 2 );
```

With WooCommerce's own geolocation database (local lookup only, no outside service):

```php
add_filter( 'yuzu_ai_visitor_country', function ( $country, $server ) {
    if ( ! class_exists( 'WC_Geolocation' ) ) {
        return null;
    }
    $geo = WC_Geolocation::geolocate_ip( '', false, false );
    return $geo['country'] ?? null;
}, 10, 2 );
```

When a callback is hooked on this filter, it is Yuzu's only country source: if it returns `null`,
the visitor counts as unknown. Without the filter, you can instead turn on **Trust Cloudflare's
country header** under **AI mode → Visitor country** in the panel (again, only if your server
accepts traffic from Cloudflare only). See [configuration](../configuration.md#visitor-country-geo).

## Caching, CDNs and optimisation plugins

- The chat API (`/wp-json/yuzu/v1/…`) sends `Cache-Control: no-store` and tells WP Super Cache,
  W3 Total Cache, WP Rocket and LiteSpeed Cache not to cache it. If you use a CDN with "cache
  everything" rules, exclude `/wp-json/yuzu/*` and `?rest_route=/yuzu/*`.
- The widget script is a static file of the plugin and may be cached. It is excluded from JS
  combining / delaying in WP Rocket, LiteSpeed and Autoptimize, and from Cloudflare Rocket Loader,
  because it reads its own `<script>` tag. If another optimiser breaks the chat button, exclude
  `yuzu.js` there.
- Behind Cloudflare or another proxy, rate limits see the proxy's IP unless you pass the real one:
  ```php
  add_filter( 'yuzu_ai_client_ip', fn ( $ip ) => $_SERVER['HTTP_CF_CONNECTING_IP'] ?? $ip );
  ```
  (only if your server can't be reached around the proxy).

## For developers

| Hook | Use |
|---|---|
| `yuzu_ai_config` (filter) | Settings fixed in code, e.g. `['allowed_origins' => ['https://shop.example.ae']]`. They show read-only in the panel. |
| `yuzu_ai_keys` (filter) | API keys from code: `['groq' => ['key' => GROQ_KEY]]`, `['azure' => ['endpoint' => '…', 'key' => '…']]`. Environment variables like `YUZU_GROQ_KEY` work too ([all names](../configuration.md#ai-keys)). |
| `yuzu_ai_visitor_country` (filter) | The visitor's two-letter country, for Gemini's free tier. See [Visitor country](#visitor-country). |
| `yuzu_ai_store_facts` (filter) | Change or remove the WooCommerce store facts. See [Store facts](#store-facts-and-the-e-commerce-pack). |
| `yuzu_ai_store_fact_pages` (filter) | The page each store facts section links to under an answer (heading → URL). Return `''` for no link. |
| `yuzu_ai_show_widget` (filter) | Return `false` to hide the widget on a page. |
| `yuzu_ai_index_product`, `yuzu_ai_product_document` (filters) | Choose which products are indexed and what is written about them. |
| `yuzu_ai_crawler_options` (filter) | Crawler `exclude` patterns, `max_pages`, `delay_ms`… |
| `yuzu_ai_client_ip`, `yuzu_ai_capability` (filters) | Real client IP, who may open the panel (default `manage_options`). Yuzu uses WordPress's own database connection (`$wpdb`). |
| `yuzu_ai_new_lead` (action) | Called with each new lead (decrypted array). |

WP-CLI: `wp yuzu status`, `wp yuzu install`, `wp yuzu sync-products`, `wp yuzu crawl --max-pages=200`, `wp yuzu cleanup`.

Development mode (test replies without a key, for local sites only): `define( 'YUZU_DEV', true );`
together with `WP_DEBUG`.

### How it is wired

- **Public API:** under the REST namespace `yuzu/v1` (`/wp-json/yuzu/v1/chat`, `…/config`,
  `…/widget.js`, … or `/?rest_route=/yuzu/v1/…` with plain permalinks), so no rewrite rules are
  needed. The plugin answers these on `parse_request`, before the REST server, so the Yuzu core's own
  Origin checks, CORS, ETag / 304 and content types apply unchanged.
- **Panel:** the menu page frames `wp-admin/admin-ajax.php?action=yuzu_ai_admin&yuzu_path=/` (the
  panel shell); its JSON API is `…&yuzu_path=/api/…`. Login is WordPress's (a user with
  `manage_options`); every write needs the header `X-Yuzu-CSRF` with a WordPress nonce, and a foreign
  `Origin` is refused. `admin.js`, `admin.css` and the fonts are static files under `core/resources/admin/`.
- **Database:** the plugin opens a PDO connection with your `DB_*` constants (host, `host:port`,
  sockets and `MYSQL_CLIENT_FLAGS` SSL are handled) and keeps the tables up to date on activation and
  after each update.
- **Multisite:** each site has its own tables (`wp_2_yuzu_*`), secret and settings; a site installs
  itself on its first request after network activation.
