# Yuzu AI for Laravel

An Arabic-first AI chat assistant for your Laravel site: answers from your pages and records, captures
leads, hands over to WhatsApp, and runs on free AI tiers. The admin panel sits behind your own login.

```bash
composer require yuzu-ai/laravel
php artisan yuzu:install
```

```php
// AppServiceProvider::boot()
Gate::define('viewYuzu', fn ($user) => $user->is_admin);
```

```blade
@yuzu   {{-- before </body> --}}
```

Then open `/yuzu-admin/`, paste a free key and run `php artisan yuzu:crawl`.

Full guide: [docs/install/laravel.md](../../docs/install/laravel.md) — Gate or password login,
scheduler, `LeadCreated` event, indexing Eloquent models with `IndexesInYuzu`, configuration.

## Development

```bash
cd packages/laravel
# composer.dev.json = composer.json + a path repository for ../php-core (monorepo only)
COMPOSER=composer.dev.json composer update
vendor/bin/phpunit
```

MIT licensed.
