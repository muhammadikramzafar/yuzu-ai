# Install Yuzu in a Laravel app

For Laravel 10, 11 and 12 (PHP 8.1+). Yuzu uses your app's database, login, mailer, events and
scheduler. It takes about five minutes.

> **Arabic summary:** ثبّت الحزمة `yuzu-ai/laravel` عبر Composer، ثم شغّل `php artisan yuzu:install`.
> عرّف صلاحية `viewYuzu` في `AppServiceProvider` لتحديد من يفتح لوحة التحكم على `/yuzu-admin`، وأضف
> `@yuzu` قبل `</body>` في القالب، والصق مفتاح Groq المجاني في اللوحة.

## 1. Install

```bash
composer require yuzu-ai/laravel
php artisan yuzu:install
```

The package is on [Packagist](https://packagist.org/packages/yuzu-ai/laravel); it pulls in
`yuzu-ai/core` by itself.

### Developing from a copy of the repository

Contributors can install from a local clone instead. In your app's `composer.json`:

```json
"repositories": [
    { "type": "path", "url": "../yuzu-ai/packages/php-core", "options": { "versions": { "yuzu-ai/core": "0.2.x-dev" } } },
    { "type": "path", "url": "../yuzu-ai/packages/laravel", "options": { "versions": { "yuzu-ai/laravel": "0.2.x-dev" } } }
]
```

then `composer require yuzu-ai/laravel:^0.2@dev`. To run the package's own tests from the clone:
`cd packages/laravel && COMPOSER=composer.dev.json composer update && vendor/bin/phpunit`
(`composer.dev.json` is `composer.json` plus the path repository for the core; the published
`composer.json` has none).

`yuzu:install`:

- writes a random `YUZU_SECRET` to `.env` if there is none. It encrypts the AI keys and lead details
  saved in the database: back it up with your other secrets and never change it;
- creates Yuzu's tables (`yuzu_*`) in your default database connection. Run it again after each
  update: it is safe to repeat (it does not use Laravel migrations, so `migrate:fresh` doesn't touch them);
- prints the admin address and the widget tag.

On production with a cached config, add `YUZU_SECRET` to the environment yourself
(`php -r "echo bin2hex(random_bytes(32));"`), then run `php artisan config:cache` and `yuzu:install`.

## 2. Who may open the admin panel

The panel is at `/yuzu-admin/` and uses **your app's login**, like Horizon and Telescope. Define
the `viewYuzu` Gate, for example in `App\Providers\AppServiceProvider::boot()`:

```php
use Illuminate\Support\Facades\Gate;

Gate::define('viewYuzu', fn ($user) => in_array($user->email, ['owner@example.com'], true));
```

Guests are sent to your `login` route (when it exists); signed-in users the Gate refuses get 403.
Without the Gate nobody gets in.

If your app has no login, use Yuzu's own password instead: set `YUZU_ADMIN_AUTH=password`. The first
visit asks for the setup code that `php artisan yuzu:install` prints.

## 3. Add the widget

In your main layout, before `</body>`:

```blade
@yuzu
```

or the component, with the widget's options:

```blade
<x-yuzu />
<x-yuzu lang="ar" position="left" />
<x-yuzu inline="#chat" />   {{-- full chat inside <div id="chat" style="height:600px"> --}}
```

Both print `<script src="https://your-site.com/yuzu/widget.js" data-api="https://your-site.com/yuzu/" defer></script>`.

## 4. Add a key and your content

1. Open `/yuzu-admin/`, go to **AI providers**, get a free Groq key and paste it (or set `YUZU_GROQ_KEY`
   in `.env`; environment keys win and are shown as read-only). Paid providers are optional and stay
   off until you choose a paid **AI mode** with a budget ([AI providers](../providers.md)).
2. **Assistant**: name, WhatsApp number, contact page, greeting.
3. Read your site into the search index:

   ```bash
   php artisan yuzu:crawl --max=200
   ```

   or start the crawl from **Knowledge** in the panel.
4. Check everything: `php artisan yuzu:status`.

## Scheduler

The package schedules `yuzu:cleanup` daily (deletes chats, usage rows and leads older than the
retention settings) and `yuzu:crawl --max=200` weekly. You only need Laravel's usual cron entry
(`* * * * * php artisan schedule:run`). Change or turn them off in `config/yuzu.php`
(`'schedule' => ['crawl' => 'dailyAt:03:00', 'cleanup' => false]`, or a cron expression).

## Leads: notify your team

New leads are emailed to the address set in the panel (**Leads**) through Laravel's mailer
(`config/mail.php`; From is `mail.from` or `YUZU_MAIL_FROM`). Every lead also fires an event:

```php
use Illuminate\Support\Facades\Event;
use Yuzu\Laravel\Events\LeadCreated;

Event::listen(function (LeadCreated $event) {
    // $event->lead: id, name, phone (E.164), email, message, fields, page, lang, ref, created_at
    Notification::route('slack', config('services.slack.leads'))->notify(new NewLead($event->id()));
});
```

The lead is personal data: a queued listener stores the event in your queue, so pass only the id
and read the lead in the job (`Yuzu::leads()->get($id)`).

## Answer from your own records

Add the `IndexesInYuzu` trait to a model and say what the assistant should know about each record.
Records are added, updated and removed with the model's save/delete events (after the transaction
commits). Return `null` to keep a record out (drafts, hidden products).

```php
use Yuzu\Laravel\IndexesInYuzu;

class Listing extends Model
{
    use IndexesInYuzu;

    public function toYuzuDocument(): ?array
    {
        if (!$this->published) {
            return null;
        }
        return [
            'url' => route('listings.show', $this),   // the link the assistant offers
            'title' => $this->title,
            'text' => $this->description,             // or 'chunks' => [['heading' => '...', 'text' => '...']]
            'lang' => 'en',                           // optional: en or ar
        ];
    }
}
```

Index existing rows once (and whenever you like, e.g. from a scheduled command):

```php
Listing::yuzuReindex();   // also removes this model's documents whose rows are gone
```

The crawler never removes these documents. For other data sources (an external API, live stock),
add a knowledge source when Yuzu is built:

```php
use Yuzu\Knowledge\CallbackSource;
use Yuzu\Laravel\YuzuFactory;

// In a service provider's register()
YuzuFactory::extend(fn (array $options) => $options + ['sources' => [new CallbackSource(
    fn (string $query, ?string $page, string $lang, int $limit) => [/* Yuzu\Knowledge\Item, ... */]
)]]);
```

The `Yuzu` facade (or `app(Yuzu\Yuzu::class)`) gives the whole core: `Yuzu::index()`,
`Yuzu::crawler()`, `Yuzu::leads()`, `Yuzu::settings()`.

## Configuration

Publish `config/yuzu.php` to change anything below: `php artisan vendor:publish --tag=yuzu-config`.

| Setting | Default | |
|---|---|---|
| `YUZU_SECRET` | – | Required. Written by `yuzu:install`. |
| `YUZU_DB_CONNECTION` | default connection | MySQL/MariaDB or SQLite. On PostgreSQL / SQL Server Yuzu uses `storage/yuzu/yuzu.sqlite`. |
| `YUZU_SQLITE` | – | Keep Yuzu in its own SQLite file instead. |
| `YUZU_DB_PREFIX` | `yuzu_` | Table prefix (your connection's own prefix is not added). |
| `YUZU_SITE_URL` | `APP_URL` | The site address: allowed origin for the chat API and where the crawler starts. Read-only in the panel. |
| `YUZU_API_PREFIX` | `yuzu` | Public API and `widget.js`: `/yuzu/...` |
| `YUZU_ADMIN_PREFIX` | `yuzu-admin` | Admin panel: `/yuzu-admin/` |
| `YUZU_ADMIN_AUTH` | `gate` | `gate` (your login + `viewYuzu`) or `password` |
| `YUZU_GROQ_KEY`, `YUZU_OPENROUTER_KEY`, `YUZU_CLOUDFLARE_ACCOUNT` + `YUZU_CLOUDFLARE_KEY`, `YUZU_GEMINI_KEY` | – | Free-plan AI keys (or paste them in the panel) |
| `YUZU_OPENAI_KEY`, `YUZU_ANTHROPIC_KEY`, `YUZU_MISTRAL_KEY`, `YUZU_DEEPSEEK_KEY`, `YUZU_XAI_KEY`, `YUZU_AZURE_ENDPOINT` + `YUZU_AZURE_KEY`, `YUZU_CUSTOM_BASE_URL` + `YUZU_CUSTOM_KEY` | – | Paid provider keys. A key alone costs nothing: paid AI needs a paid AI mode and a budget. Other providers (SambaNova, Cerebras, …) follow the same `YUZU_<PROVIDER>_KEY` pattern ([all names](../configuration.md#ai-keys)). |
| `YUZU_COUNTRY_HEADER` | – | A trusted header with the visitor's country, e.g. `CF-IPCountry`. See [Visitor country](#visitor-country). |
| `YUZU_MAIL_FROM` | `mail.from` | From address of lead emails |
| `YUZU_DEV` | `false` | Mock answers without keys; only when `APP_ENV=local` and `APP_DEBUG=true` |

`config('yuzu.config')` can fix any panel setting on the server (it is then read-only in the
panel), e.g. `'limits' => ['per_ip_hour' => 30]`. To keep a site on free models for good, add
`'allow_paid' => false` there ([details](../configuration.md#allow_paid-changed-in-v02)).

Budget emails (80% warning, paid AI paused) use the same Laravel mailer and From address as lead
emails.

### Visitor country

Yuzu uses the visitor's country only to decide whether Gemini's free tier may answer (not for
visitors in the EEA, the UK or Switzerland). It is never stored or sent to an AI provider. You only
need this if you use Gemini's free tier; without a source, Gemini's free tier is never used.

In `config/yuzu.php`:

```php
'geo' => [
    'header' => env('YUZU_COUNTRY_HEADER'),       // e.g. CF-IPCountry
    'resolver' => null,                            // or App\Support\VisitorCountry::class
],
```

- `header`: a header your server can trust, such as `CF-IPCountry` when the app is reachable only
  through Cloudflare (a firewall to Cloudflare's IP ranges, or Authenticated Origin Pulls).
- `resolver`: an invokable class, `__invoke(Illuminate\Http\Request $request): ?string`, that returns
  a two-letter code or `null`, for example from your own GeoIP database. It wins over `header`. If
  it throws, the visitor counts as unknown and the error is logged.

When either is set, it is Yuzu's only country source. With neither, you can turn on **Trust
Cloudflare's country header** in the panel under **AI mode → Visitor country** instead. See
[configuration](../configuration.md#visitor-country-geo).

## How requests are handled

- **Public API** (`/yuzu/*`): no `web` middleware: no session, no cookies, no Laravel CSRF. It is
  JSON that other origins may call, and the core checks the `Origin` itself (your site address,
  its www twin and the extra origins set in the panel), sends the CORS headers and limits each
  visitor. Add middleware with `yuzu.api.middleware` if you need to.
- **Admin** (`/yuzu-admin/*`): the `web` group (session, cookies, your login). Laravel's
  `VerifyCsrfToken` is skipped on this route only, because the panel sends its token as the
  `X-Yuzu-CSRF` header, which Laravel's middleware doesn't read. The core checks it on every write
  instead: in gate mode the token *is* your Laravel session token (compared in constant time), and
  writes are also refused when `Origin` is another site or `Sec-Fetch-Site` is `cross-site`. Errors
  come back as the JSON the panel understands (`401 unauthorized`, `403 forbidden`).
- **Proxies and HTTPS**: the client IP (`$request->ip()`), HTTPS and host come from Laravel, so they
  follow your `TrustProxies` setup. Behind a load balancer or Cloudflare, trust only that proxy's
  addresses, e.g. `$middleware->trustProxies(at: ['10.0.0.0/8'])` (your load balancer's private
  range) or Cloudflare's published IP ranges, in `bootstrap/app.php`; otherwise every visitor shares
  one rate limit. **Don't use `trustProxies(at: '*')` on a server that can also be reached
  directly:** anyone could then send their own `X-Forwarded-For` and pick a new IP for every
  request, which defeats the per-visitor chat limits and the per-IP admin login lockout.

## Troubleshooting

- **`YUZU_SECRET is not set`**: run `php artisan yuzu:install` (or `config:clear` if the config is cached).
- **Panel says 403**: your user doesn't pass the `viewYuzu` Gate.
- **Widget doesn't show**: `php artisan yuzu:status` must list at least one provider; `/yuzu/config`
  must say `"ready": true`. Pages on another domain must be added to the allowed origins in the panel.
- **`yuzu:crawl` finds nothing**: check `YUZU_SITE_URL`/`APP_URL` is the public address and that
  `robots.txt` lets the crawler in.
