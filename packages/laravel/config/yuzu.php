<?php

/*
 * Yuzu AI for Laravel. Publish with: php artisan vendor:publish --tag=yuzu-config
 * Most settings (assistant name, greeting, facts, keys, leads, hours) are edited in the admin
 * panel; this file holds what belongs to the server.
 */

return [

    // 64 random hex characters. `php artisan yuzu:install` writes it to .env. It encrypts the AI
    // keys and lead details saved in the database: keep it, and never change it once set.
    'secret' => env('YUZU_SECRET'),

    /*
     * Storage. By default Yuzu uses your app's default database connection (MySQL/MariaDB or
     * SQLite) with its own tables (yuzu_*). Other drivers (pgsql, sqlsrv) are not supported by
     * the core yet: Yuzu then uses the SQLite file below.
     */
    'database' => [
        'connection' => env('YUZU_DB_CONNECTION'),   // null = the default connection
        'prefix' => env('YUZU_DB_PREFIX', 'yuzu_'),
        // Set a path to keep Yuzu in its own SQLite file instead (outside public/)
        'sqlite' => env('YUZU_SQLITE'),
        'sqlite_fallback' => storage_path('yuzu/yuzu.sqlite'),
    ],

    /*
     * Settings fixed by the server. Anything set here is shown read-only in the admin panel
     * (any core setting path works, e.g. 'limits' => ['per_ip_hour' => 30]). Null values are ignored.
     */
    'config' => [
        'site' => [
            'url' => env('YUZU_SITE_URL', env('APP_URL')),
        ],
    ],

    /*
     * AI keys from the environment win over keys saved in the panel. Leave empty to use the panel.
     * The paid providers (OpenAI to custom) are only ever called when the AI mode, a monthly budget
     * and its confirmation are set in the panel; a key alone costs nothing.
     */
    'keys' => [
        'groq' => ['key' => env('YUZU_GROQ_KEY')],
        'openrouter' => ['key' => env('YUZU_OPENROUTER_KEY')],
        'cloudflare' => ['account' => env('YUZU_CLOUDFLARE_ACCOUNT'), 'key' => env('YUZU_CLOUDFLARE_KEY')],
        'gemini' => ['key' => env('YUZU_GEMINI_KEY')],
        'openai' => ['key' => env('YUZU_OPENAI_KEY')],
        'anthropic' => ['key' => env('YUZU_ANTHROPIC_KEY')],
        'mistral' => ['key' => env('YUZU_MISTRAL_KEY')],
        'deepseek' => ['key' => env('YUZU_DEEPSEEK_KEY')],
        'xai' => ['key' => env('YUZU_XAI_KEY')],
        'azure' => ['endpoint' => env('YUZU_AZURE_ENDPOINT'), 'key' => env('YUZU_AZURE_KEY')],
        'sambanova' => ['key' => env('YUZU_SAMBANOVA_KEY')],
        'cerebras' => ['key' => env('YUZU_CEREBRAS_KEY')],
        'together' => ['key' => env('YUZU_TOGETHER_KEY')],
        'fireworks' => ['key' => env('YUZU_FIREWORKS_KEY')],
        'perplexity' => ['key' => env('YUZU_PERPLEXITY_KEY')],
        'cohere' => ['key' => env('YUZU_COHERE_KEY')],
        'qwen' => ['key' => env('YUZU_QWEN_KEY')],
        'moonshot' => ['key' => env('YUZU_MOONSHOT_KEY')],
        'huggingface' => ['key' => env('YUZU_HUGGINGFACE_KEY')],
        'custom' => ['base_url' => env('YUZU_CUSTOM_BASE_URL'), 'key' => env('YUZU_CUSTOM_KEY')],
    ],

    /*
     * The visitor's country, used only to decide whether Gemini's free tier may answer (it is not
     * offered in the EU, the UK and Switzerland). Never stored, never sent to an AI provider.
     * 'header': a header your server can trust, e.g. 'CF-IPCountry' when the app is reachable only
     *   through Cloudflare (firewall to Cloudflare's IP ranges or Authenticated Origin Pulls).
     * 'resolver': an invokable class, __invoke(Illuminate\Http\Request): ?string (two letters), e.g.
     *   a lookup in your own GeoIP database. Wins over 'header'.
     * With neither, Gemini's free tier is never used unless geo.trust_cloudflare is on in the panel.
     */
    'geo' => [
        'header' => env('YUZU_COUNTRY_HEADER'),
        'resolver' => null,
    ],

    /*
     * Development mode: mock AI answers when no key is set, API calls without an Origin header and
     * from any localhost port. Only takes effect when APP_ENV=local and APP_DEBUG=true.
     */
    'dev' => env('YUZU_DEV', false),

    // The public chat API and widget.js (no session, no cookies, its own origin checks)
    'api' => [
        'prefix' => env('YUZU_API_PREFIX', 'yuzu'),
        'domain' => null,
        'middleware' => [],
    ],

    'admin' => [
        'enabled' => true,
        'prefix' => env('YUZU_ADMIN_PREFIX', 'yuzu-admin'),
        'domain' => null,
        'middleware' => ['web'],

        /*
         * 'gate': your app's own login; users allowed by the Gate below may use the panel
         *   (define it in a service provider: Gate::define('viewYuzu', fn ($user) => $user->is_admin)).
         * 'password': Yuzu's built-in login (setup code from `php artisan yuzu:install`).
         */
        'auth' => env('YUZU_ADMIN_AUTH', 'gate'),
        'gate' => 'viewYuzu',
        'guard' => null,                // auth guard for the gate (null = default)
        'user_name' => 'name',          // user attribute shown in the panel
        'login_route' => 'login',       // guests opening the panel are sent here when the route exists
    ],

    // Extra crawler options (max_depth, exclude, delay_ms, user_agent, ...)
    'crawler' => [],

    // Lead emails go through Laravel's mailer (config/mail.php). From: null = mail.from.
    'mail' => [
        'enabled' => true,
        'from' => env('YUZU_MAIL_FROM'),
    ],

    /*
     * Scheduled tasks (needs `php artisan schedule:run` in cron, as usual). A frequency method
     * ('daily', 'weekly', 'dailyAt:03:30', 'weeklyOn:1,4:00'), a cron expression, or false to turn off.
     */
    'schedule' => [
        'cleanup' => 'daily',
        'crawl' => 'weekly',
        'crawl_max' => 200,
    ],
];
