# Configuration

Most settings are changed in the admin panel. A few belong to the server and are set in code.
This page lists all of them.

## How settings are combined

Yuzu reads settings in layers:

1. Built-in defaults (the tables below).
2. **Panel:** what the owner saves in the admin panel.
3. **Host config:** what the site's code or config file sets. Where to put it:

   | Platform | Where |
   |---|---|
   | WordPress | the `yuzu_ai_config` filter, e.g. in a small plugin or your theme's `functions.php` |
   | Laravel | `config/yuzu.php` → `'config' => [...]` (publish it with `php artisan vendor:publish --tag=yuzu-config`) |
   | Plain-PHP folder | `yuzu/config.php` (or the file it points to) → `'config' => [...]` |
   | Core in your own app | the `config` option of `new Yuzu\Yuzu([...])` |

A setting set by the host config wins: it shows **read-only** in the panel, the panel refuses to
change it, and a value saved in the panel earlier is ignored.

Host config uses the same nested names as below. Example (WordPress):

```php
add_filter( 'yuzu_ai_config', function ( array $config ) {
    $config['allowed_origins'] = array( 'https://shop.example.ae' );
    $config['limits']          = array( 'per_ip_hour' => 30 );
    return $config;
} );
```

## Settings

"Panel" means the setting can be changed in the admin panel. "Code" means only host config can
change it.

### General

| Setting | Default | Where | What it does |
|---|---|---|---|
| `enabled` | `true` | Panel | Turns the assistant on or off. Off: the chat API answers `503 disabled`. |
| `allow_paid` | not set | Code | Legacy switch. `false` locks Yuzu to free models: the AI mode stays **Free only** and shows read-only in the panel. `true` does nothing on its own any more (see [below](#allow_paid-changed-in-v02)). |
| `chain` | `[]` | Panel (**AI mode → AI order**) and Code | The providers and models to try, in order, e.g. `[['provider' => 'groq', 'model' => 'openai/gpt-oss-120b']]`. Up to 20 entries, each model once. Empty = the default order from `spec/providers.json`. An entry with `'enabled' => false` is skipped. The AI mode decides whether free or paid entries go first. |
| `allowed_origins` | `[]` | Panel ("Other websites allowed") | Other site addresses whose pages may use the chat, e.g. `https://shop.example.ae`. Up to 10, no paths. The site address and its `www.`/non-`www` twin are always allowed. |
| `pack` | `general` | Panel | Business type: `general`, `ecommerce` (online shop) or `real_estate`. A pack adds prompt rules, starter questions, lead fields and search synonyms. See [Business packs](#business-packs-pack). |

### AI mode and budget (`ai`)

These are changed on the panel's **AI mode** and **AI providers** screens, not under the other
settings. How paid AI works, step by step: [providers.md](providers.md#how-paid-ai-works).

| Setting | Default | Where | What it does |
|---|---|---|---|
| `ai.mode` | `free_only` | Panel (**AI mode**) and Code | `free_only`, `free_first`, `paid_first` or `paid_only`. Any other value counts as `free_only`. Paid modes need a budget above 0 and the confirmation. |
| `ai.budget.monthly_usd` | `0` | Panel and Code | Most Yuzu may spend on paid AI per calendar month (UTC), in US dollars. 0 to 10,000, up to 2 decimals. `0` = no paid calls. |
| `ai.budget.notify_email` | empty | Panel ("Email for budget warnings") | Gets the 80% warning and the "paid AI paused" email. Empty = `leads.notify_email`; both empty = panel only. |
| `ai.paid_confirmed` | `false` | Set by the panel's confirmation box; Code | The owner's confirmation that paid AI bills their own accounts. The panel sets it only together with the budget it was given for. Only a real `true` counts. Set it in host config only if you also fix the mode and budget there. |
| `ai.paid_confirmed_budget` | `0` | Set with the confirmation | The budget that was confirmed. A higher budget needs a new confirmation (unless host config sets `ai.paid_confirmed`). |
| `ai.plans.<provider>` | `free` | Panel ("My account is on") and Code | `free` or `paid`, for providers with a free plan and a paid plan on the same key: `groq`, `cloudflare`, `gemini`, `sambanova`. On `paid`, every model of that provider counts as paid. |
| `ai.prices` | `{}` | Panel (**Choose models**) | Your own prices, `"provider:model" => ['input' => …, 'output' => …]`, in US$ per 1M tokens: 0 to 1000, up to 4 decimals, at most 50 entries. Needed for Azure and paid custom endpoints. Wins over the built-in price. |
| `ai.custom.label` | `Custom endpoint` | Panel | Name of the custom endpoint in the panel and the privacy text (1 to 40 characters). |
| `ai.custom.self_hosted` | `false` | Panel ("Self-hosted, no cost") | The custom endpoint is your own server and costs nothing per call: it then counts as a free model. |
| `ai.custom.allow_private` | `false` | Code only | Lets the custom endpoint use a private or local address (and plain `http://` for `localhost`). Development mode allows it too. Leave it off unless the model runs on your own network. |

The budget month is the UTC calendar month: it resets at 00:00 UTC on the 1st (04:00 in Dubai).
The panel shows the reset time in your `hours.timezone`.

To run paid AI from code only (the panel then shows it read-only), set all of these in host
config: `ai.mode`, `ai.budget.monthly_usd` and `ai.paid_confirmed => true`.

#### `allow_paid` changed in v0.2

In v0.1, the host config setting `allow_paid => true` turned paid models on. Since v0.2:

- `allow_paid => true` **does nothing on its own**. Paid AI needs a paid AI mode, a budget and the
  confirmation. Yuzu writes "allow_paid is replaced by ai.mode; see docs/configuration.md" to the
  PHP error log (at most once every 30 days) while it is set.
- `allow_paid => false` (or any value other than `true`) in host config **locks Yuzu to free
  models**: `ai.mode` stays `free_only` and is read-only in the panel. Use it when a site must never
  use paid AI.
- Not set: as before, nothing changes. The AI mode decides.

### Visitor country (`geo`)

Yuzu uses the visitor's country for one thing only: Gemini's free tier may answer only visitors
known to be outside the EEA, the UK and Switzerland
([details](providers.md#google-gemini)). The country is never stored and never sent to an AI
provider. Without a trusted source, Gemini's free tier is simply never used; every other provider
works for everyone.

| Setting | Default | Where | What it does |
|---|---|---|---|
| `geo.trust_cloudflare` | `false` | Panel (**AI mode → Visitor country**) and Code | Reads the country from Cloudflare's `CF-IPCountry` header. Only a real `true` counts. Turn it on only when your server accepts traffic from Cloudflare only (a firewall to Cloudflare's IP ranges, or Authenticated Origin Pulls). Otherwise anyone can send the header. |

Each platform can also give Yuzu the country itself. A source set this way is the only one used:
when it says "unknown", Yuzu doesn't fall back to the Cloudflare header.

| Platform | How |
|---|---|
| WordPress | the `yuzu_ai_visitor_country` filter: return a two-letter code, or `null` when unknown. See [install/wordpress.md](install/wordpress.md#visitor-country). |
| Laravel | `config/yuzu.php` → `'geo' => ['header' => env('YUZU_COUNTRY_HEADER'), 'resolver' => null]`. `header` names a trusted header such as `CF-IPCountry`; `resolver` is an invokable class name (`__invoke(Illuminate\Http\Request): ?string`) and wins over `header`. See [install/laravel.md](install/laravel.md#visitor-country). |
| Plain-PHP folder | `config.php` → `'country_header' => 'HTTP_CF_IPCOUNTRY'` (a trusted header, like `ip_header`) or `'country' => fn (array $server) => …` (your own lookup; wins). See [install/php.md](install/php.md#visitor-country). |
| Core in your own app | the `country` option (below), or the `country` argument of `Yuzu\Http\Request`. |

Codes that are not two letters count as unknown, and so do `XX` (Cloudflare: no data), `T1` (Tor)
and `ZZ`. Unknown counts as restricted. Yuzu ships no GeoIP database and never calls an outside
service to find a country.

### Business packs (`pack`)

| Pack | Value | For |
|---|---|---|
| General | `general` | Any business. The default. |
| Online shop | `ecommerce` | UAE online shops: products, prices and availability, delivery across the emirates, cash on delivery, Tabby and Tamara, returns and exchanges, VAT, orders. |
| Real estate | `real_estate` | Agencies and developers: listings, prices, permits, communities. |

The **e-commerce pack** tells the assistant that it can't see orders, payments, deliveries or
stock systems. It never says an order was placed, shipped or refunded, and never makes up order or
tracking numbers. For a question about one order it points to your order tracking or **My account
→ Orders** page, or WhatsApp. It never asks for card details, passwords, OTP codes or Emirates ID.
Delivery areas and fees, cash on delivery, return rules, pay-later services, VAT, prices, stock and
coupon codes come only from your facts and pages, exactly as written. Its lead form is for
wholesale, bulk and corporate orders, resellers and partnerships (with company, products, quantity
and delivery emirate). Its starter questions are "Where is my order?", "Do you deliver to all
emirates?", "Can I pay cash on delivery?" and "What is your return policy?" (and the same in
Arabic).

On WordPress with WooCommerce, the plugin picks this pack on activation when no pack was chosen,
and adds your shop's own settings as **store facts**: see
[install/wordpress.md](install/wordpress.md#store-facts-and-the-e-commerce-pack).

### Your site (`site`)

| Setting | Default | Where | What it does |
|---|---|---|---|
| `site.name` | `this website` | Panel | Business name used in answers (1–80 characters). |
| `site.url` | empty | Panel (read-only on Laravel) | The site address. It is the allowed origin for the chat and where the crawler starts. Must match the address in the browser (`https`, `www.` or not). |
| `site.description` | empty | Panel | One or two sentences about the business (up to 500). |
| `crawl.allow_private` | `false` | Code only | Lets the crawler and `site.url` use a private or local address (an intranet site). Dev mode allows it too. Leave it off on public sites. |

WordPress fills these from **Settings → General** on activation (on multisite, `site.url` is locked to
the site's own address; the `yuzu_ai_lock_site_url` filter turns that off). Laravel sets `site.url` from
`YUZU_SITE_URL` or `APP_URL`.

### Assistant (`assistant`)

| Setting | Default | Where | What it does |
|---|---|---|---|
| `assistant.name` | `Yuzu` | Panel | The assistant's name (1–80). |
| `assistant.topics` | `its products, services, content and how to get in touch` | Panel | What visitors may ask about (up to 500). |
| `assistant.extra_scope` | empty | Panel | One extra allowed topic, e.g. "Programming questions" (up to 500). |
| `assistant.contact_url` | empty | Panel | Contact page offered when the assistant doesn't know. |
| `assistant.whatsapp` | empty | Panel | WhatsApp number (`+971 50 123 4567`) or a `https://wa.me/…` link. Turns on the WhatsApp hand-off. |
| `assistant.greeting.en` / `.ar` | "Hi! How can I help you today?" / Arabic | Panel | First message (up to 300 each). |
| `assistant.starters.en` / `.ar` | none | Panel | Up to 4 suggested questions per language (80 characters each). Empty = the pack's. |
| `assistant.color` | `#FACC15` | Panel | Widget colour, `#rrggbb`. |
| `assistant.position` | `right` | Panel | `right` or `left`. The script tag's `data-position` overrides it. |
| `assistant.theme` | `auto` | Panel | `auto` follows the visitor's light or dark system setting; `light` or `dark` fixes it, e.g. for a site that is always dark. The script tag's `data-theme` overrides it. |
| `assistant.branding` | `true` | Panel | Shows the small "Yuzu" credit in the widget. |

### Limits (`limits`)

| Setting | Default | Where | What it does |
|---|---|---|---|
| `limits.per_ip_hour` | `20` | Panel (1–500) | Messages per visitor per hour. |
| `limits.per_ip_day` | `60` | Panel (1–5000) | Messages per visitor per day. |
| `limits.per_conversation` | `30` | Panel (2–200) | Visitor messages in one conversation. |
| `limits.max_input_chars` | `2000` | Panel (100–8000) | Longest visitor message. |
| `limits.max_output_tokens` | `1200` | Code | Longest answer. |
| `limits.temperature` | `0.4` | Code | How varied answers are (lower = more literal). |
| `limits.history_messages` | `6` | Code | Earlier messages sent with each question. |
| `limits.max_facts_chars` | `7000` | Code | Most characters of facts and page text put in front of the AI per question. |
| `limits.connect_timeout` | `5` | Code | Seconds to connect to a provider. |
| `limits.timeout` | `25` | Code | Seconds to wait for one provider. |
| `limits.total_timeout` | `40` | Code | Seconds for all providers together (fallback included). |
| `limits.per_provider_day` | `900` | Code | Successful answers per provider and model per day (UTC) before Yuzu moves on. `0` = no cap. |
| `limits.cooldown_rate_limit` | `60` | Code | Seconds a provider rests after "rate limited" (longer if the provider asks). |
| `limits.cooldown_broken` | `3600` | Code | Seconds a provider rests after a bad key or unknown model. |

Visitors are told apart by a keyed hash of their IP address. Behind a proxy or CDN, pass the real
IP (see [troubleshooting](troubleshooting.md#everyone-shares-one-limit)).

### Leads (`leads`)

| Setting | Default | Where | What it does |
|---|---|---|---|
| `leads.enabled` | `true` | Panel | The in-chat contact form. |
| `leads.fields.email` | `optional` | Panel | `optional`, `required` or `off`. Name and phone are always required. |
| `leads.fields.message` | `optional` | Panel | `optional`, `required` or `off`. |
| `leads.offer_on_no_info` | `true` | Panel | Offer the form when the assistant can't answer. |
| `leads.notify_email` | empty | Panel | One address that gets each new lead by email. |
| `leads.webhook_url` | empty | Panel | Public `https://` address that gets each lead as signed JSON (`X-Yuzu-Signature`). |

### Working hours (`hours`)

| Setting | Default | Where | What it does |
|---|---|---|---|
| `hours.enabled` | `false` | Panel | Off = always open. |
| `hours.timezone` | `Asia/Dubai` | Panel | Any IANA time zone. |
| `hours.week` | Mon–Fri 09:00–18:00, Sat and Sun closed | Panel | Up to 2 ranges a day, `HH:MM` 24 h. |
| `hours.closed_dates` | none | Panel | Up to 60 dates, `YYYY-MM-DD`. |
| `hours.closed_note.en` / `.ar` | empty | Panel | Line shown while closed (up to 400). Empty = built-in text. |

### Privacy (`privacy`) and retention (`retention`)

| Setting | Default | Where | What it does |
|---|---|---|---|
| `privacy.require_consent` | `false` | Panel | Visitors must press "Agree and start" before chatting. |
| `privacy.notice.en` / `.ar` | empty | Panel | Notice at the top of the chat (up to 400). Empty = built-in text with the chat retention days. |
| `privacy.policy_url` | empty | Panel | Your privacy policy, linked from the notice and the lead form. |
| `retention.chat_days` | `30` | Panel (1–365) | Chats are deleted this many days after their last message. |
| `retention.lead_days` | `365` | Panel (1–1095) | Leads are deleted this many days after they were created. |
| `retention.usage_days` | `180` | Code | AI usage log rows (no visitor data) are kept this long. |

Deletion runs in the daily clean-up job (WP-Cron, Laravel's scheduler or the plain-PHP
`cron.php`). See [privacy](privacy.md).

## AI keys

Keys are not settings: they are stored encrypted and are never part of the settings above.
Yuzu takes each one from the first place that has it:

1. **Environment variable** `YUZU_<PROVIDER>_<FIELD>`:

   | Variable | |
   |---|---|
   | `YUZU_GROQ_KEY` | Groq key |
   | `YUZU_OPENROUTER_KEY` | OpenRouter key |
   | `YUZU_CLOUDFLARE_ACCOUNT`, `YUZU_CLOUDFLARE_KEY` | Cloudflare account ID and API token |
   | `YUZU_GEMINI_KEY` | Gemini key |
   | `YUZU_SAMBANOVA_KEY` | SambaNova key |
   | `YUZU_OPENAI_KEY`, `YUZU_ANTHROPIC_KEY`, `YUZU_MISTRAL_KEY`, `YUZU_DEEPSEEK_KEY`, `YUZU_XAI_KEY` | OpenAI, Anthropic, Mistral, DeepSeek and xAI keys |
   | `YUZU_CEREBRAS_KEY`, `YUZU_TOGETHER_KEY`, `YUZU_FIREWORKS_KEY`, `YUZU_PERPLEXITY_KEY`, `YUZU_COHERE_KEY`, `YUZU_QWEN_KEY`, `YUZU_MOONSHOT_KEY`, `YUZU_HUGGINGFACE_KEY` | keys of the other paid providers |
   | `YUZU_AZURE_ENDPOINT`, `YUZU_AZURE_KEY` | Azure OpenAI endpoint (`https://<resource>.openai.azure.com`) and key |
   | `YUZU_CUSTOM_BASE_URL`, `YUZU_CUSTOM_KEY` | custom endpoint address and its key (the key may be empty) |

   A key alone never turns on paid AI: see [AI mode and budget](#ai-mode-and-budget-ai). Where
   to get each key: [providers.md](providers.md).

   The variable must be visible to PHP (`getenv()`). Some PHP-FPM setups clear the environment
   (`clear_env`); a `define()` in `wp-config.php` is **not** an environment variable.
2. **Host code:** the `keys` option (`['groq' => ['key' => '…']]`) in the core and in the plain-PHP
   `config.php`, the `yuzu_ai_keys` filter on WordPress, `config/yuzu.php` → `keys` on Laravel
   (filled from the variables above by default).
3. **The admin panel** (encrypted with the install secret).

Keys from 1 or 2 show read-only in the panel.

## Platform settings

These are not Yuzu settings but the host's own:

| Platform | Setting | What |
|---|---|---|
| All | the install **secret** (64 hex characters) | Encrypts keys and lead details and keys the IP hashes. Back it up and never change it: a new secret makes saved keys and leads unreadable. WordPress: `YUZU_SECRET` in `wp-config.php` or the `yuzu_ai_secret` option. Laravel: `YUZU_SECRET` in `.env`. Plain PHP: `config.php`. |
| WordPress | filters and WP-CLI | See [install/wordpress.md](install/wordpress.md#for-developers). |
| Laravel | `YUZU_*` variables | See [install/laravel.md](install/laravel.md#configuration). |
| Plain PHP | `keys`, `mail_from`, `ip_header`, `country_header`, `country`, `cron`, `dev` in `config.php` | See [install/php.md](install/php.md#optional-settings-in-configphp). |

## Core options: `new Yuzu\Yuzu([...])`

For developers using the core directly (the platform packages set these for you).

| Option | Required | What |
|---|---|---|
| `secret` | yes | 64 random hex characters (`bin2hex(random_bytes(32))`), kept outside the web root. |
| `database` | yes | `['sqlite' => '/path/yuzu.sqlite']`, `['mysql' => ['host' => …, 'port' => 3306, 'database' => …, 'username' => …, 'password' => …]]`, or a `Yuzu\Store\Database`. Add `'prefix' => 'yuzu_'` to change the table prefix (default `yuzu_`). |
| `config` | no | Host config (the settings above, nested). |
| `keys` | no | API keys: `['groq' => ['key' => '…'], 'cloudflare' => ['account' => '…', 'key' => '…']]`. |
| `dev` | no | Development mode: mock answers when no key is set. Never on a live site. |
| `sources` | no | Extra knowledge sources (`Yuzu\Knowledge\Source`, e.g. `CallbackSource`). |
| `mailer` | no | `fn (string $to, string $subject, string $body, array $headers): bool` for lead emails and the budget emails (80% warning, paid AI paused). Default: PHP `mail()`. |
| `mail_from` | no | From address of lead and budget emails. Default: the server's own. |
| `country` | no | `fn (Yuzu\Http\Request $request): ?string`: the visitor's two-letter country, or `null` when unknown. A closure or invokable object (a function name as a string is ignored). When set, it is the country source and `geo.trust_cloudflare` is not consulted. A lookup that throws counts as unknown. See [Visitor country](#visitor-country-geo). |
| `on_lead` | no | Called with each new lead (decrypted array) after it is saved. Errors are only logged. |
| `transport` | no | HTTP client (`Yuzu\Http\Transport`). Default: cURL. Mostly for tests. |
| `providers` | no | A fixed list of `Yuzu\Providers\Provider` (free) or `Yuzu\Ai\ChainEntry` objects instead of the chain. For tests. |
| `catalog_file`, `prompt_file`, `packs_dir` | no | Your own provider list, prompt template or packs folder instead of the built-in ones. |
| `webhook_resolver` | no | Host name → IPs, used by the webhook's private-address check. For tests. |

Then:

```php
$yuzu->install();                                            // create or upgrade the tables (safe to repeat)
$yuzu->api()->handle(Yuzu\Http\Request::fromGlobals('/yuzu'))->send();          // public chat API
$yuzu->admin(['path' => '/yuzu-admin/', 'public_api' => '/yuzu/'])
     ->handle(Yuzu\Http\Request::fromGlobals('/yuzu-admin'))->send();          // admin panel
$yuzu->cleanup();                                            // daily: delete old chats, usage and leads
```

`admin()` also takes `auth` (a `Yuzu\Admin\Auth`, e.g. `CallbackAuth` for your own login; the
default is the built-in password login) and `crawler` (extra crawler options). Crawler options:
`max_pages` (200), `max_depth` (4), `delay_ms` (300), `exclude` (regex list), `keep_query`
(false), `timeout` (15), `connect_timeout` (5), `max_bytes` (2,000,000), `user_agent`.

The HTTP APIs are described in [spec/api.md](../spec/api.md) and [spec/admin-api.md](../spec/admin-api.md).
