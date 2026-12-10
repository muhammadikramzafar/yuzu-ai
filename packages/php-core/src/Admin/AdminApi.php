<?php

declare(strict_types=1);

namespace Yuzu\Admin;

use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Price;
use Yuzu\Ai\Router;
use Yuzu\Config\Settings;
use Yuzu\Http\Request;
use Yuzu\Providers\EndpointGuard;
use Yuzu\Http\Response;
use Yuzu\Leads\LeadStore;
use Yuzu\Leads\WebhookKey;
use Yuzu\Store\Store;
use Yuzu\Providers\Provider;
use Yuzu\Providers\Result;
use Yuzu\Support\Crypto;
use Yuzu\Support\Text;
use Yuzu\Yuzu;

/**
 * The admin panel: its HTML shell, admin.js / admin.css, fonts and the JSON API of
 * spec/admin-api.md. Build it with Yuzu::admin().
 */
final class AdminApi
{
    private const MAX_PER_PAGE = 100;
    private const CRAWL_STEP_SECONDS = 8.0;
    private const CRAWL_BUSY_SECONDS = 120;
    private const FONTS = ['archivo-latin.woff2', 'space-grotesk-latin.woff2', 'jetbrains-mono-latin.woff2'];

    private const MESSAGES = [
        'unauthorized' => 'Please log in.',
        'forbidden' => 'This request was refused. Reload the page and try again.',
        'wrong_password' => 'Wrong password.',
        'wrong_code' => 'That setup code is not right.',
        'setup_done' => 'The panel is already set up. Log in with the password.',
        'invalid' => 'Check the highlighted fields.',
        'not_found' => 'Not found.',
        'method_not_allowed' => 'That method is not allowed here.',
        'rate_limited' => 'Too many attempts. Try again later.',
        'busy' => 'A crawl is already running.',
        'server_error' => 'Something went wrong on the server. Try again.',
        'confirm_required' => 'Confirm paid AI and its monthly budget to save this.',
        'paid_off' => 'Paid AI is off. Turn it on in AI mode, with a budget, first.',
    ];

    /** Fixed AED per USD peg, for the panel (spec/v0.2.md conventions). */
    public const AED_RATE = 3.6725;

    /** Tokens assumed for one answer when estimating its cost (spec/v0.2.md 6.1). */
    public const ANSWER_INPUT_TOKENS = 3500;
    public const ANSWER_OUTPUT_TOKENS = 500;

    private const ADVICE = "Yuzu's costs are estimates. Also set a monthly spending limit in each provider's dashboard: that is the real safety net.";

    /** route => [method => handler]; "{id}" matches a numeric id */
    private const ROUTES = [
        'session' => ['GET' => 'session'],
        'setup' => ['POST' => 'setup'],
        'login' => ['POST' => 'login'],
        'logout' => ['POST' => 'logout'],
        'password' => ['POST' => 'password'],
        'overview' => ['GET' => 'overview'],
        'keys' => ['GET' => 'keys', 'PUT' => 'saveKey'],
        'keys/test' => ['POST' => 'testKey'],
        'keys/models' => ['POST' => 'keyModels'],
        'ai' => ['GET' => 'ai', 'PUT' => 'saveAi'],
        'ai/chain' => ['PUT' => 'saveChain'],
        'settings' => ['GET' => 'settings', 'PUT' => 'saveSettings'],
        'facts' => ['GET' => 'facts', 'POST' => 'createFact'],
        'facts/{id}' => ['PUT' => 'updateFact', 'DELETE' => 'deleteFact'],
        'knowledge' => ['GET' => 'knowledge'],
        'knowledge/crawl' => ['POST' => 'crawlStart'],
        'knowledge/crawl/step' => ['POST' => 'crawlStep'],
        'knowledge/documents' => ['DELETE' => 'deleteDocument'],
        'knowledge/search' => ['POST' => 'search'],
        'conversations' => ['GET' => 'conversations'],
        'conversations/{id}' => ['GET' => 'conversation', 'DELETE' => 'deleteConversation'],
        'unanswered' => ['GET' => 'unanswered'],
        'usage' => ['GET' => 'usage'],
        'leads' => ['GET' => 'leads'],
        'leads/{id}' => ['GET' => 'lead', 'PUT' => 'updateLead', 'DELETE' => 'deleteLead'],
        'leads/export.csv' => ['GET' => 'exportLeads'],
        'leads/test-notify' => ['POST' => 'testNotify'],
        'leads/webhook-key' => ['POST' => 'regenerateWebhookKey'],
        'packs' => ['GET' => 'packs'],
        'privacy/find' => ['POST' => 'privacyFind'],
        'privacy/export' => ['POST' => 'privacyExport'],
        'privacy/erase' => ['POST' => 'privacyErase'],
        'privacy/policy-text' => ['GET' => 'policyText'],
    ];

    /** Routes that work without a session (and without a CSRF token). */
    private const PUBLIC_ROUTES = ['session', 'setup', 'login'];

    /** Routes that only exist with the built-in password login. */
    private const PASSWORD_ROUTES = ['setup', 'login', 'logout', 'password'];

    private string $assetsDir;

    /** @param array<string, mixed> $crawlerOptions */
    public function __construct(
        private readonly Yuzu $yuzu,
        private readonly Auth $auth,
        private readonly string $publicApi = '/yuzu/',
        private readonly string $path = '/yuzu-admin/',
        private readonly array $crawlerOptions = [],
        ?string $assetsDir = null,
    ) {
        $this->assetsDir = $assetsDir ?? dirname(__DIR__, 2) . '/resources/admin';
    }

    public function handle(Request $request): Response
    {
        $path = $request->path;
        $query = $request->query;
        if (($q = strpos($path, '?')) !== false) {
            parse_str(substr($path, $q + 1), $fromPath);
            $query = array_merge($fromPath, $query);
            $path = substr($path, 0, $q);
        }
        $path = '/' . trim($path, '/');

        try {
            if ($path === '/' || $path === '/index.html') {
                return $this->shell($request);
            }
            if ($path === '/admin.js' || $path === '/admin.css') {
                return $this->asset($request, substr($path, 1));
            }
            if (str_starts_with($path, '/fonts/')) {
                return $this->font($request, substr($path, 7));
            }
            if (!str_starts_with($path, '/api/')) {
                $response = $this->error(404, 'not_found');
            } else {
                $response = $this->api($request, substr($path, 5), $query);
            }
        } catch (\Throwable $e) {
            // Never leak details to the browser; keys never appear in these messages
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu admin: ' . get_class($e) . ': ' . $e->getMessage() . ' in ' . basename($e->getFile()) . ':' . $e->getLine());
            $response = $this->error(500, 'server_error');
        }
        return $response->withHeaders([
            'Cache-Control' => 'no-store',
            'X-Content-Type-Options' => 'nosniff',
            'X-Robots-Tag' => 'noindex',
        ]);
    }

    // ------------------------------------------------------------------ routing

    /** @param array<string, mixed> $query */
    private function api(Request $request, string $route, array $query): Response
    {
        $id = null;
        if (preg_match('~^(facts|conversations|leads)/(\d{1,18})$~', $route, $m)) {
            $route = $m[1] . '/{id}';
            $id = (int) $m[2];
        }
        $methods = self::ROUTES[$route] ?? null;
        if ($methods === null || (in_array($route, self::PASSWORD_ROUTES, true) && !$this->auth instanceof PasswordAuth)) {
            return $this->error(404, 'not_found');
        }
        $method = $request->method === 'HEAD' ? 'GET' : $request->method;
        if (!isset($methods[$method])) {
            return $this->error(405, 'method_not_allowed')->withHeader('Allow', implode(', ', array_keys($methods)));
        }

        $write = $method !== 'GET';
        if ($write && !$this->originAllowed($request)) {
            return $this->error(403, 'forbidden');
        }
        if (!in_array($route, self::PUBLIC_ROUTES, true)) {
            if ($this->auth->user($request) === null) {
                return $this->error(401, 'unauthorized');
            }
            if ($write && !$this->auth->csrfValid($request)) {
                return $this->error(403, 'forbidden');
            }
        }

        $handler = $methods[$method];
        $body = $write ? $request->json() : [];
        return $this->{$handler}($request, $body, $query, $id);
    }

    /** Writes must come from the admin's own page: a present Origin must match the Host. */
    private function originAllowed(Request $request): bool
    {
        if (strtolower((string) $request->header('sec-fetch-site')) === 'cross-site') {
            return false;
        }
        $origin = $request->header('origin');
        if ($origin === null || $origin === '') {
            return true;
        }
        $o = Text::origin($origin);
        $host = strtolower(trim((string) $request->header('host')));
        if ($o === null || $host === '') {
            return false;
        }
        $host = (string) preg_replace('/:(80|443)$/', '', $host);
        return hash_equals($host, (string) substr($o, strpos($o, '://') + 3));
    }

    /**
     * @param array<string, string> $fields
     * @param array<string, mixed> $extra
     */
    private function error(int $status, string $code, array $fields = [], array $extra = []): Response
    {
        $body = ['ok' => false, 'error' => $code, 'message' => self::MESSAGES[$code] ?? $code];
        if ($fields !== []) {
            $body['fields'] = $fields;
        }
        return Response::json($status, $body + $extra);
    }

    /** @param array<string, string> $fields */
    private function invalid(array $fields): Response
    {
        return $this->error(422, 'invalid', $fields);
    }

    /** @param array<string, mixed> $data */
    private static function ok(array $data = []): Response
    {
        return Response::json(200, ['ok' => true] + $data);
    }

    // ------------------------------------------------------------------ shell and assets

    private function shell(Request $request): Response
    {
        $method = $request->method === 'HEAD' ? 'GET' : $request->method;
        if ($method !== 'GET') {
            return $this->error(405, 'method_not_allowed')->withHeader('Allow', 'GET, HEAD');
        }
        $config = [
            'api' => $this->path . 'api/',
            'public_api' => $this->publicApi,
            'auth' => $this->auth->mode(),
            'version' => Yuzu::VERSION,
        ];
        $json = (string) json_encode($config, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
        $v = fn (string $file) => substr(hash('sha256', $this->read($file) ?? ''), 0, 12);
        $e = static fn (string $s) => htmlspecialchars($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $html = '<!DOCTYPE html>' . "\n"
            . '<html lang="en"><head><meta charset="utf-8">'
            . '<meta name="viewport" content="width=device-width, initial-scale=1">'
            . '<meta name="robots" content="noindex, nofollow">'
            . '<title>Yuzu admin</title>'
            // phpcs:ignore WordPress.WP.EnqueuedResources.NonEnqueuedStylesheet -- standalone admin shell document (not a WordPress page) with its own CSP; it must load its own stylesheet
            . '<link rel="stylesheet" href="' . $e($this->path . 'admin.css?v=' . $v('admin.css')) . '">'
            . '</head><body>'
            . '<div id="yuzu-admin"></div>'
            . '<script type="application/json" id="yuzu-admin-config">' . $json . '</script>'
            // phpcs:ignore WordPress.WP.EnqueuedResources.NonEnqueuedScript -- standalone admin shell document (not a WordPress page) with its own CSP; it must load its own script
            . '<script src="' . $e($this->path . 'admin.js?v=' . $v('admin.js')) . '" defer></script>'
            . '</body></html>';

        $api = str_starts_with($this->publicApi, 'http') ? Text::origin($this->publicApi) : null;
        $extra = $api !== null ? ' ' . $api : '';
        $csp = "default-src 'none'; script-src 'self'$extra; style-src 'self' 'unsafe-inline'; connect-src 'self'$extra; "
            . "img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

        return new Response(200, [
            'Content-Type' => 'text/html; charset=utf-8',
            'Content-Security-Policy' => $csp,
            'X-Frame-Options' => 'DENY',
            'Referrer-Policy' => 'same-origin',
            'Cache-Control' => 'no-store',
            'X-Content-Type-Options' => 'nosniff',
            'X-Robots-Tag' => 'noindex',
        ], $request->method === 'HEAD' ? '' : $html);
    }

    private function asset(Request $request, string $file): Response
    {
        $type = str_ends_with($file, '.js') ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8';
        return $this->staticFile($request, $file, $type, 'public, max-age=300');
    }

    private function font(Request $request, string $name): Response
    {
        if (!in_array($name, self::FONTS, true)) {
            return $this->error(404, 'not_found')->withHeaders(['Cache-Control' => 'no-store', 'X-Content-Type-Options' => 'nosniff']);
        }
        return $this->staticFile($request, 'fonts/' . $name, 'font/woff2', 'public, max-age=31536000, immutable');
    }

    /** $file is always a fixed, code-defined name (no user input reaches the path). */
    private function staticFile(Request $request, string $file, string $type, string $cache): Response
    {
        $method = $request->method === 'HEAD' ? 'GET' : $request->method;
        if ($method !== 'GET') {
            return $this->error(405, 'method_not_allowed')->withHeaders(['Allow' => 'GET, HEAD', 'Cache-Control' => 'no-store']);
        }
        $content = $this->read($file);
        if ($content === null || $content === '') {
            return $this->error(404, 'not_found')->withHeaders(['Cache-Control' => 'no-store', 'X-Content-Type-Options' => 'nosniff']);
        }
        $etag = '"' . substr(hash('sha256', $content), 0, 32) . '"';
        $headers = ['Content-Type' => $type, 'ETag' => $etag, 'Cache-Control' => $cache, 'X-Content-Type-Options' => 'nosniff', 'X-Robots-Tag' => 'noindex'];
        if ($request->header('if-none-match') === $etag) {
            return new Response(304, $headers);
        }
        return new Response(200, $headers, $request->method === 'HEAD' ? '' : $content);
    }

    private function read(string $file): ?string
    {
        $full = $this->assetsDir . '/' . $file;
        if (!is_file($full)) {
            return null;
        }
        $content = file_get_contents($full);
        return $content === false ? null : $content;
    }

    // ------------------------------------------------------------------ session

    private function session(Request $request): Response
    {
        return self::ok($this->sessionData($request));
    }

    /** @return array<string, mixed> */
    private function sessionData(Request $request): array
    {
        $user = $this->auth->user($request);
        return [
            'auth' => $this->auth->mode(),
            'authenticated' => $user !== null,
            'setup_needed' => $this->auth instanceof PasswordAuth && $this->auth->setupNeeded(),
            'user' => $user,
            'csrf' => $user !== null ? $this->auth->csrfToken($request) : null,
            'version' => Yuzu::VERSION,
            'public_api' => $this->publicApi,
        ];
    }

    /** @param array{error: ?string, cookie: ?string, value: ?string} $result */
    private function authResult(Request $request, array $result, bool $withSession): Response
    {
        if ($result['error'] !== null) {
            return match ($result['error']) {
                'rate_limited' => $this->rateLimited($request),
                'wrong_password' => $this->error(401, 'wrong_password'),
                'wrong_code' => $this->error(401, 'wrong_code'),
                'setup_done' => $this->error(409, 'setup_done'),
                'unauthorized' => $this->error(401, 'unauthorized'),
                'invalid' => $this->invalid(['password' => 'Use at least ' . PasswordAuth::MIN_PASSWORD . ' characters (at most ' . PasswordAuth::MAX_PASSWORD . ').']),
                default => $this->error(500, 'server_error'),
            };
        }
        $data = [];
        if ($withSession) {
            // The new cookie is not in this request yet: answer for the session it starts
            $headers = $request->headers;
            $headers['cookie'] = PasswordAuth::COOKIE . '=' . $result['value'];
            $data = $this->sessionData(new Request($request->method, $request->path, $headers, '', $request->ip, $request->query, $request->https));
        }
        return self::ok($data)->withHeader('Set-Cookie', (string) $result['cookie']);
    }

    private function rateLimited(Request $request): Response
    {
        $auth = $this->auth;
        $wait = $auth instanceof PasswordAuth ? max(1, $auth->retryAfter($request)) : 60;
        return $this->error(429, 'rate_limited')->withHeader('Retry-After', (string) $wait);
    }

    /** @param array<string, mixed> $body */
    private function setup(Request $request, array $body): Response
    {
        /** @var PasswordAuth $auth */
        $auth = $this->auth;
        return $this->authResult($request, $auth->setup($request, self::str($body['code'] ?? ''), self::str($body['password'] ?? '')), true);
    }

    /** @param array<string, mixed> $body */
    private function login(Request $request, array $body): Response
    {
        /** @var PasswordAuth $auth */
        $auth = $this->auth;
        return $this->authResult($request, $auth->login($request, self::str($body['password'] ?? '')), true);
    }

    private function logout(Request $request): Response
    {
        /** @var PasswordAuth $auth */
        $auth = $this->auth;
        return self::ok()->withHeader('Set-Cookie', $auth->logout($request));
    }

    /** @param array<string, mixed> $body */
    private function password(Request $request, array $body): Response
    {
        /** @var PasswordAuth $auth */
        $auth = $this->auth;
        return $this->authResult($request, $auth->changePassword($request, self::str($body['current'] ?? ''), self::str($body['password'] ?? '')), false);
    }

    // ------------------------------------------------------------------ overview

    private function overview(Request $request): Response
    {
        $settings = $this->yuzu->settings();
        $store = $this->yuzu->store();
        $router = $this->yuzu->router();
        $stats = $this->yuzu->index()->stats();
        $facts = $store->countFacts();

        $hasKey = false;
        $keyed = [];
        $catalog = $this->yuzu->catalog();
        foreach ($settings->credentials($catalog->providerFields()) as $name => $creds) {
            if ($catalog->isSetUp((string) $name, $creds)) {
                $hasKey = true;
                $keyed[(string) $name] = true;
            }
        }
        $siteName = trim((string) $settings->get('site.name', ''));
        $checklist = [
            ['id' => 'site', 'done' => $siteName !== '' && $siteName !== 'this website' && trim((string) $settings->get('site.url', '')) !== '', 'label' => 'Site name and address'],
            ['id' => 'key', 'done' => $hasKey, 'label' => 'At least one AI key'],
            ['id' => 'knowledge', 'done' => $stats['documents'] > 0 || $facts > 0, 'label' => 'Site content indexed or facts added'],
            ['id' => 'contact', 'done' => trim((string) $settings->get('assistant.whatsapp', '')) !== '' || trim((string) $settings->get('assistant.contact_url', '')) !== '', 'label' => 'WhatsApp or contact page for hand-off'],
            ['id' => 'widget', 'done' => $store->chatFromPageSince(gmdate('Y-m-d H:i:s', time() - 30 * 86400)), 'label' => 'Widget added to the site'],
            ['id' => 'leads', 'done' => $settings->bool('leads.enabled', true) && (trim((string) $settings->get('leads.notify_email', '')) !== '' || trim((string) $settings->get('leads.webhook_url', '')) !== ''), 'label' => 'Lead form and notifications'],
        ];

        $cap = $settings->int('limits.per_provider_day', 900);
        $today = gmdate('Y-m-d 00:00:00');
        $budget = $this->budgetStatus();
        $paidOn = $this->yuzu->budget()->paidAllowed() && $budget['state'] !== 'stopped';
        $chain = [];
        // Router::plan('chat'): the order a chat tries them in this mode (no settings change in this request)
        foreach ($router->plan('chat') as $e) {
            $p = $e->provider;
            $resting = $router->restingFor($e);
            $calls = $store->successfulCallsSince($p->provider(), $p->model(), $today);
            $paid = $e->billing === 'paid';
            $chain[] = [
                'provider' => $p->provider(),
                'model' => $p->model(),
                'label' => $e->label !== '' && $e->label !== $e->slot() ? $e->label : $this->label($p),
                'billing' => $paid ? 'paid' : 'free',
                'price' => self::priceArray($e->price),
                'geo_only' => $e->restrictedRegions !== [],
                'status' => $resting > 0 ? 'resting' : ($paid ? ($paidOn ? 'ok' : 'paused') : ($cap > 0 && $calls >= $cap ? 'capped' : 'ok')),
                'resting_for' => $resting,
                'calls_today' => $calls,
                'cap_today' => $paid ? 0 : $cap,
            ];
        }
        $skipped = $this->yuzu->skippedProviders();
        foreach ($this->yuzu->chain() as $entry) {
            $name = (string) ($entry['provider'] ?? '');
            $p = $catalog->provider($name);
            if ($p !== null && empty($p['restricted_regions']) && !isset($keyed[$name]) && (!isset($entry['enabled']) || $entry['enabled'])) {
                $skipped[] = $name . ':' . (string) ($entry['model'] ?? '') . ': no key';
            }
        }

        $week = $store->activitySince(gmdate('Y-m-d H:i:s', time() - 7 * 86400));
        $publicApi = $this->absolutePublicApi($request);

        return self::ok([
            'ready' => $router->ready(),
            'enabled' => $settings->bool('enabled', true),
            'checklist' => $checklist,
            'chain' => $chain,
            'skipped' => array_values(array_unique($skipped)),
            'budget' => [
                'mode' => $this->yuzu->aiMode(),
                'state' => $budget['state'],
                'monthly_usd' => $budget['budget_usd'],
                'spent_usd' => $budget['spent_usd'],
                'percent' => $budget['percent'],
                'resets_at' => $budget['resets_at'],
                'resets_local' => $budget['resets_local'],
                // status().state ignores the confirmation (P3 notes): shown apart
                'confirmed' => $this->yuzu->budget()->confirmed(),
                'paid_allowed' => $this->yuzu->budget()->paidAllowed(),
            ],
            'week' => [
                'conversations' => $week['conversations'],
                'messages' => $week['messages'],
                'unanswered' => $week['unanswered'],
                'thumbs_up' => $week['thumbs_up'],
                'thumbs_down' => $week['thumbs_down'],
                'fallback_rate' => $week['chat_answers'] > 0 ? round($week['chat_fallbacks'] / $week['chat_answers'], 4) : 0,
                'leads' => $week['leads'],
            ],
            'knowledge' => [
                'documents' => $stats['documents'],
                'chunks' => $stats['chunks'],
                'facts' => $facts,
                'languages' => (object) $stats['languages'],
                'last_crawl' => $this->nonEmpty($store->meta('crawl_finished_at')) ?? $stats['last_fetched'],
            ],
            // phpcs:ignore WordPress.WP.EnqueuedResources.NonEnqueuedScript -- copy-and-paste embed snippet shown to the admin as text; this page does not load it
            'embed' => '<script src="' . htmlspecialchars($publicApi . 'widget.js', ENT_QUOTES, 'UTF-8') . '" defer></script>',
        ]);
    }

    private function absolutePublicApi(Request $request): string
    {
        $api = $this->publicApi;
        if (str_starts_with($api, '/') && !str_starts_with($api, '//')) {
            $host = strtolower(trim((string) $request->header('host')));
            if ($host !== '' && preg_match('/^[a-z0-9.\-]+(:\d{1,5})?$|^\[[0-9a-f:.]+\](:\d{1,5})?$/', $host)) {
                return ($request->https ? 'https' : 'http') . '://' . $host . $api;
            }
        }
        return $api;
    }

    private function label(Provider $p): string
    {
        $catalog = $this->yuzu->catalog();
        $provider = $catalog->provider($p->provider());
        $model = $catalog->model($p->provider(), $p->model());
        if ($provider === null) {
            return $p->slot();
        }
        return (string) ($provider['label'] ?? $p->provider()) . ' · ' . (string) ($model['label'] ?? $p->model());
    }

    // ------------------------------------------------------------------ keys

    private function keys(): Response
    {
        $settings = $this->yuzu->settings();
        $catalog = $this->yuzu->catalog();
        $inChain = [];
        foreach ($this->yuzu->chain() as $entry) {
            if (!isset($entry['enabled']) || $entry['enabled']) {
                $inChain[(string) ($entry['provider'] ?? '')] = true;
            }
        }
        $all = $settings->credentials($catalog->providerFields());
        $selfHosted = $settings->strictTrue('ai.custom.self_hosted');
        $providers = [];
        foreach ($catalog->providers() as $name => $p) {
            $name = (string) $name;
            $billing = (string) $catalog->billing($name);
            $plan = $billing === 'plan' ? ($settings->get('ai.plans.' . $name) === 'paid' ? 'paid' : 'free') : null;
            $credentials = [];
            foreach ((array) ($p['credentials'] ?? ['key']) as $field) {
                $credentials[] = $this->credential($name, (string) $field);
            }
            $freeTier = $billing === 'free' || $plan === 'free';
            $providers[] = [
                'provider' => $name,
                'label' => (string) ($p['label'] ?? $name),
                'billing' => $billing,
                'plan' => $plan,
                'tags' => match ($billing) {
                    'free' => ['free'],
                    'paid' => $name === 'custom' && $selfHosted ? ['free'] : ['paid'],
                    default => ['free', 'paid'],
                },
                'free' => !empty($p['free']),
                'billed_note' => (string) ($p['billed_note'] ?? ''),
                'data_note' => (string) ($p['data_note'] ?? ''),
                'terms_url' => (string) ($p['terms_url'] ?? ''),
                'signup_url' => (string) ($p['signup_url'] ?? ''),
                'limits_note' => (string) ($p['limits_note'] ?? ''),
                'key_prefix' => isset($p['key_prefix']) ? (string) $p['key_prefix'] : null,
                'account_pattern' => isset($p['account_pattern']) ? (string) $p['account_pattern'] : null,
                'endpoint_pattern' => isset($p['endpoint_pattern']) ? (string) $p['endpoint_pattern'] : null,
                'credentials' => $credentials,
                'set_up' => $catalog->isSetUp($name, $all[$name] ?? []),
                'in_chain' => isset($inChain[$name]),
                'recommended' => (object) array_filter((array) ($p['recommended'] ?? []), 'is_string'),
                'models_loadable' => is_string($p['models_endpoint'] ?? null) && $p['models_endpoint'] !== '',
                'geo_restricted' => $freeTier ? array_values(array_map('strval', (array) ($p['restricted_regions'] ?? []))) : [],
            ];
        }
        $paid = $this->yuzu->budget()->paidAllowed();
        return self::ok([
            'mode' => $this->yuzu->aiMode(),
            'paid_allowed' => $paid,
            'allow_paid' => $paid,
            'providers' => $providers,
        ]);
    }

    /**
     * One credential as the panel sees it: never a raw key. The two address fields (endpoint,
     * base_url) are addresses, not secrets, and are shown in full (spec/v0.2.md 1.2).
     *
     * @return array{field: string, set: bool, masked: ?string, source: string, optional: bool}
     */
    private function credential(string $provider, string $field): array
    {
        $c = $this->yuzu->settings()->credential($provider, $field);
        $address = in_array($field, ['endpoint', 'base_url'], true);
        return [
            'field' => $field,
            'set' => $c['value'] !== null,
            'masked' => $c['value'] !== null ? ($address ? $c['value'] : Crypto::mask($c['value'])) : null,
            'source' => $c['source'],
            'optional' => in_array($field, $this->yuzu->catalog()->optionalFields($provider), true),
        ];
    }

    /** @param array<string, mixed> $body */
    private function saveKey(Request $request, array $body): Response
    {
        $name = self::str($body['provider'] ?? '');
        $field = self::str($body['field'] ?? '');
        $p = $name !== '' ? $this->yuzu->catalog()->provider($name) : null;
        if ($p === null) {
            return $this->invalid(['provider' => 'Unknown provider.']);
        }
        if (!in_array($field, (array) ($p['credentials'] ?? ['key']), true)) {
            return $this->invalid(['field' => 'Unknown field for this provider.']);
        }
        if (!is_string($body['value'] ?? null)) {
            return $this->invalid(['value' => 'Paste the key.']);
        }
        $current = $this->yuzu->settings()->credential($name, $field);
        if ($current['source'] === 'env' || $current['source'] === 'host') {
            return $this->invalid(['value' => $current['source'] === 'env'
                ? 'This value comes from an environment variable on the server; change it there.'
                : 'This value is set in the site configuration; change it there.']);
        }
        $value = trim($body['value']);
        $label = (string) ($p['label'] ?? $name);
        if ($value !== '') {
            if (preg_match('/\s/u', $value)) {
                return $this->invalid(['value' => 'Remove the spaces or line breaks inside the key.']);
            }
            if (strlen($value) > 400) {
                return $this->invalid(['value' => 'That is too long for a key (400 characters at most).']);
            }
            if (!preg_match('/^[\x21-\x7e]+$/', $value)) {
                return $this->invalid(['value' => 'Keys only contain plain letters, digits and symbols.']);
            }
            if ($field === 'account') {
                $pattern = '/' . str_replace('/', '\/', (string) ($p['account_pattern'] ?? '^[A-Za-z0-9_-]{1,64}$')) . '/';
                if (!preg_match($pattern, $value)) {
                    return $this->invalid(['value' => 'That doesn\'t look like a ' . $label . ' account ID.']);
                }
            }
            if ($field === 'endpoint') {
                // Azure: only the three Azure host suffixes (providers.json endpoint_pattern); stored without a trailing slash
                $value = rtrim($value, '/');
                $pattern = (string) ($p['endpoint_pattern'] ?? '');
                if ($pattern === '' || @preg_match('/' . str_replace('/', '\/', $pattern) . '/', $value) !== 1) {
                    return $this->invalid(['value' => 'Use your Azure endpoint, like https://my-resource.openai.azure.com']);
                }
            }
            if ($field === 'base_url') {
                $value = EndpointGuard::normalise($value);
                $reason = $this->yuzu->endpointGuard()->check($value);
                if ($reason !== null) {
                    return $this->invalid(['value' => match ($reason) {
                        'blocked' => 'That address is on a private network. Allow it in the site configuration (ai.custom.allow_private) to use a server on your own network.',
                        'unresolved' => 'That address can\'t be reached from this server.',
                        'credentials in url', 'query or fragment' => 'Use the plain base address, without a user name, password, ? or # part.',
                        default => 'Use an https:// address',
                    }]);
                }
            }
        }
        $this->yuzu->settings()->saveKey($name, $field, $value);

        $data = ['credential' => $this->credential($name, $field)];
        $prefix = (string) ($p['key_prefix'] ?? '');
        if ($value !== '' && $field === 'key' && $prefix !== '' && !str_starts_with($value, $prefix)) {
            $data['warning'] = $label . ' keys usually start with ' . $prefix;
        }
        return self::ok($data);
    }

    /**
     * Key test (spec/v0.2.md 1.8). A free model gets one tiny completion, as in v0.1. Anything
     * that could be billed is checked through the provider's models list only (free): a paid key
     * test never sends a completion. With "answer": true, one completion goes through the Router's
     * paid path (budget hold), only while paid AI is allowed.
     *
     * @param array<string, mixed> $body
     */
    private function testKey(Request $request, array $body): Response
    {
        $name = self::str($body['provider'] ?? '');
        $catalog = $this->yuzu->catalog();
        $settings = $this->yuzu->settings();
        $p = $name !== '' ? $catalog->provider($name) : null;
        if ($p === null) {
            return $this->invalid(['provider' => 'Unknown provider.']);
        }
        if (array_key_exists('answer', $body) && !is_bool($body['answer'])) {
            return $this->invalid(['answer' => 'Choose true or false.']);
        }
        $answer = ($body['answer'] ?? false) === true;
        $label = (string) ($p['label'] ?? $name);
        $plans = (array) $settings->get('ai.plans', []);
        $selfHosted = $settings->strictTrue('ai.custom.self_hosted');

        $model = '';
        foreach ($this->yuzu->chain() as $e) {
            if (($e['provider'] ?? null) === $name) {
                $model = (string) ($e['model'] ?? '');
                break;
            }
        }
        if ($model === '') {
            $rec = (array) ($p['recommended'] ?? []);
            $plan = ($plans[$name] ?? 'free') === 'paid' ? 'paid' : 'free';
            $model = (string) ($rec[$plan] ?? $rec['free'] ?? $rec['paid'] ?? ($p['models'][0]['id'] ?? ''));
        }
        $fail = static fn (string $status, string $message, ?string $via = null) => self::ok(['result' => [
            'ok' => false, 'status' => $status, 'checked_via' => $via, 'model' => $model !== '' ? $model : null, 'models' => null, 'latency_ms' => 0, 'message' => $message,
        ]]);

        $creds = $settings->credentials([$name => $catalog->providerFields()[$name] ?? ['key']])[$name] ?? [];
        if (!$catalog->isSetUp($name, $creds)) {
            return $fail('no_key', 'No ' . $label . ' key is saved yet.');
        }

        if ($answer) {
            if (!$this->yuzu->budget()->paidAllowed()) {
                return $this->error(409, 'paid_off');
            }
            return $this->answerTest($name, $label, $model);
        }

        $class = $model !== '' && preg_match(\Yuzu\Providers\Catalog::MODEL_ID, $model) === 1
            ? $catalog->classify($name, $model, $plans, $selfHosted)
            : ($catalog->billing($name) === 'paid' ? 'paid' : 'refused');
        if ($class === 'refused') {
            return $fail('not_free', 'Model not free: ' . $model . ' is not known to be free on ' . $label . '\'s free plan. If your account is on a paid plan, say so on this card.');
        }

        if ($class === 'free') {
            $skipped = [];
            $entries = $catalog->entries([['provider' => $name, 'model' => $model]], [$name => $creds], $this->yuzu->transport(), [
                'plans' => $plans,
                'custom_self_hosted' => $selfHosted,
                'endpoint_guard' => $this->yuzu->endpointGuard(),
            ], $skipped);
            $entry = $entries[0] ?? null;
            if ($entry === null) {
                $why = implode(' ', $skipped);
                return match (true) {
                    str_contains($why, 'not known to be free') => $fail('not_free', 'Model not free: ' . $model . ' is not on a free plan.'),
                    str_contains($why, 'account') => $fail('bad_account', 'The ' . $label . ' account ID is missing or not valid.'),
                    str_contains($why, 'endpoint') => $fail('endpoint', 'The ' . $label . ' address isn\'t allowed.'),
                    default => $fail('unavailable', $label . ' can\'t be used right now.'),
                };
            }
            // A region-limited free tier (Gemini) is checked through its model list, not a completion
            if ($entry->billing === 'free' && $entry->restrictedRegions === []) {
                return $this->completionTest($entry, $label);
            }
        }
        return $this->listTest($name, $label, $creds);
    }

    /** One tiny completion on a free entry (v0.1 behaviour), logged as purpose "test". */
    private function completionTest(ChainEntry $entry, string $label): Response
    {
        $provider = $entry->provider;
        $r = $provider->generate([['role' => 'user', 'content' => 'Reply with OK']], [
            'max_tokens' => 64,
            'temperature' => 0,
            'connect_timeout' => 5,
            'timeout' => 15,
        ]);
        try {
            $this->yuzu->store()->logUsage($r, 'test', false);
        } catch (\Throwable) {
            // logging must not hide the result
        }
        // An empty reply with HTTP 200 still proves the key works
        $ok = $r->ok || ($r->status === 'malformed' && $r->httpStatus === 200);
        if ($ok) {
            $this->yuzu->router()->clearRest($provider);
        }
        return self::ok(['result' => [
            'ok' => $ok,
            'status' => $ok ? 'ok' : $r->status,
            'checked_via' => 'answer',
            'model' => $r->model,
            'models' => null,
            'latency_ms' => $r->latencyMs,
            'message' => self::testMessage($r, $ok, $label),
        ]]);
    }

    /**
     * Paid (or possibly billed) providers: the models list only, which costs nothing. Providers
     * without a list (no_list) can't be checked without a paid call, so none is made.
     *
     * @param array<string, string> $creds
     */
    private function listTest(string $name, string $label, array $creds): Response
    {
        $start = hrtime(true);
        $list = $this->yuzu->modelLister()->list($name, $creds, true);
        $ms = (int) round((hrtime(true) - $start) / 1e6);
        $status = (string) $list['status'];
        if ($list['ok']) {
            foreach ($this->yuzu->router()->entries() as $e) {
                if ($e->provider->provider() === $name) {
                    $this->yuzu->router()->clearRest($e);
                }
            }
            $count = $list['source'] === 'provider' ? count($list['items']) : null;
            return self::ok(['result' => [
                'ok' => true, 'status' => 'ok', 'checked_via' => 'models', 'model' => null, 'models' => $count, 'latency_ms' => $ms,
                'message' => $label . ' accepted the key' . ($count !== null ? ' (' . $count . ' models).' : '.'),
            ]]);
        }
        if ($status === 'no_list') {
            return self::ok(['result' => [
                'ok' => false, 'status' => 'no_list', 'checked_via' => null, 'model' => null, 'models' => null, 'latency_ms' => 0,
                'message' => $label . ' has no free way to check a key, and Yuzu never makes a paid call just to test one. The key is checked by the first real answer.',
            ]]);
        }
        return self::ok(['result' => [
            'ok' => false, 'status' => $status, 'checked_via' => 'models', 'model' => null, 'models' => null, 'latency_ms' => $ms,
            'message' => self::listMessage($status, $label),
        ]]);
    }

    /** "answer": true — one completion (≤ 16 tokens) through the Router, with a budget hold for paid entries. */
    private function answerTest(string $name, string $label, string $model): Response
    {
        $entry = null;
        foreach ($this->yuzu->chainEntries() as $e) {
            if ($e->provider->provider() === $name && ($entry === null || $e->provider->model() === $model)) {
                $entry = $e;
            }
        }
        if ($entry === null) {
            return self::ok(['result' => [
                'ok' => false, 'status' => 'unavailable', 'checked_via' => 'answer', 'model' => null, 'models' => null, 'latency_ms' => 0,
                'message' => 'Add a ' . $label . ' model to the AI order first.',
            ]]);
        }
        $router = new Router([$entry], $this->yuzu->store(), (array) $this->yuzu->settings()->get('limits', []), $this->yuzu->budget(), $this->yuzu->aiMode());
        $r = $router->generate([['role' => 'user', 'content' => 'Reply with OK']], 'test', ['max_output_tokens' => 16, 'temperature' => 0]);
        $ok = $r->ok || ($r->status === 'malformed' && $r->httpStatus === 200);
        return self::ok(['result' => [
            'ok' => $ok,
            'status' => $ok ? 'ok' : $r->status,
            'checked_via' => 'answer',
            'model' => $r->model !== '' ? $r->model : $entry->provider->model(),
            'models' => null,
            'latency_ms' => $r->latencyMs,
            'message' => $r->status === 'unavailable' ? 'Paid AI is paused (budget), so no test answer was made.' : self::testMessage($r, $ok, $label),
        ]]);
    }

    private static function listMessage(string $status, string $label): string
    {
        return match ($status) {
            'auth' => "Bad key: $label refused it. Check that you copied the whole key.",
            'rate_limited' => 'Rate limited, try in a minute.',
            'timeout' => "Timeout: $label didn't answer in time. Try again.",
            'network' => "Couldn't reach $label. Check the server's internet connection.",
            'server_error' => "$label had a server error. Try again later.",
            'billing' => "$label says the account can't pay (out of credit or billing off).",
            'not_found' => "$label's model list wasn't found at this address. Check the address.",
            'endpoint' => "The $label address isn't allowed. Check it on this card.",
            'malformed' => "$label answered, but Yuzu couldn't read the model list.",
            'no_key' => "No $label key is saved yet.",
            default => "$label answered with an error.",
        };
    }

    private static function testMessage(Result $r, bool $ok, string $label): string
    {
        if ($ok) {
            $seconds = number_format($r->latencyMs / 1000, 1, '.', '');
            return $r->ok ? "$label answered in $seconds s." : "$label accepted the key (in $seconds s) but sent an empty reply.";
        }
        return match ($r->status) {
            'auth' => "Bad key: $label refused it. Check that you copied the whole key.",
            'rate_limited' => 'Rate limited, try in a minute.',
            'not_found' => "Model not found: $label doesn't offer {$r->model} to this key.",
            'timeout' => "Timeout: $label didn't answer in time. Try again.",
            'network' => "Couldn't reach $label. Check the server's internet connection.",
            'server_error' => "$label had a server error. Try again later.",
            'refused' => "$label refused the test message.",
            'billing' => "$label says the account can't pay (out of credit or billing off).",
            default => $r->httpStatus === 402
                ? "Model not free: $label wants payment for {$r->model}."
                : "$label answered with an error" . ($r->httpStatus !== null ? ' (HTTP ' . $r->httpStatus . ')' : '') . '.',
        };
    }

    /**
     * Models for the picker (spec/v0.2.md 6.1): the provider's list (cached 24 h unless refresh)
     * or Yuzu's built-in one, with billing, price and the estimated cost of one answer.
     *
     * @param array<string, mixed> $body
     */
    private function keyModels(Request $request, array $body): Response
    {
        $name = self::str($body['provider'] ?? '');
        $catalog = $this->yuzu->catalog();
        $settings = $this->yuzu->settings();
        $p = $name !== '' ? $catalog->provider($name) : null;
        if ($p === null) {
            return $this->invalid(['provider' => 'Unknown provider.']);
        }
        $creds = $settings->credentials([$name => $catalog->providerFields()[$name] ?? ['key']])[$name] ?? [];
        $list = $this->yuzu->modelLister()->list($name, $creds, ($body['refresh'] ?? false) === true);
        if ($list['status'] === 'unknown_provider') {
            return $this->invalid(['provider' => 'Unknown provider.']);
        }
        $plans = (array) $settings->get('ai.plans', []);
        $selfHosted = $settings->strictTrue('ai.custom.self_hosted');
        $owner = (array) $settings->get('ai.prices', []);
        $plan = $catalog->billing($name) === 'plan' ? (($plans[$name] ?? 'free') === 'paid' ? 'paid' : 'free') : null;
        $rec = array_filter((array) ($p['recommended'] ?? []), 'is_string');
        $recIds = $plan !== null ? array_filter([$rec[$plan] ?? null]) : array_values($rec);
        $inChain = [];
        foreach ($this->yuzu->chain() as $e) {
            $inChain[(string) ($e['provider'] ?? '') . ':' . (string) ($e['model'] ?? '')] = true;
        }

        $items = [];
        foreach ($list['items'] as $item) {
            $id = (string) $item['id'];
            $billing = $catalog->classify($name, $id, $plans, $selfHosted);
            $live = ($item['price_source'] ?? null) === 'provider' && is_array($item['price'] ?? null) ? $item['price'] : null;
            $price = $billing === 'paid' ? $catalog->price($name, $id, $owner, $live) : null;
            $note = $catalog->model($name, $id)['note'] ?? null;
            if ($note === null && $name === 'sambanova') {
                $note = 'Preview model: SambaNova may remove it at short notice.';
            }
            $items[] = [
                'id' => $id,
                'label' => (string) $item['label'],
                'billing' => $billing,
                'price' => self::priceArray($price),
                'est_answer_usd' => $billing === 'free' ? 0 : self::estAnswer($price),
                'recommended' => in_array($id, $recIds, true),
                'in_chain' => isset($inChain[$name . ':' . $id]),
                'note' => is_string($note) ? $note : null,
            ];
        }

        $warning = null;
        if (!$list['ok']) {
            $warning = $list['status'] === 'no_list'
                ? (string) ($p['label'] ?? $name) . ' doesn\'t publish a model list. Showing Yuzu\'s built-in list.'
                : 'Couldn\'t load the list (' . self::listReason((string) $list['status']) . '). Showing Yuzu\'s built-in list.';
        }
        $data = [
            'provider' => $name,
            'source' => $list['source'],
            'status' => $list['status'],
            'fetched_at' => $list['fetched_at'],
            'prices_checked' => $catalog->pricesChecked(),
            'answer_assumption' => ['input_tokens' => self::ANSWER_INPUT_TOKENS, 'output_tokens' => self::ANSWER_OUTPUT_TOKENS],
            'plan' => $plan,
            'items' => $items,
            'warning' => $warning,
        ];
        if ($name === 'azure') {
            // "Based on": OpenAI's catalog prices, to prefill a deployment's price (no network)
            $data['based_on'] = array_values(array_filter($this->yuzu->modelLister()->catalogItems('openai'), static fn (array $i) => $i['price'] !== null));
        }
        if ($name === 'custom') {
            $data['self_hosted'] = $selfHosted;
        }
        return self::ok($data);
    }

    private static function listReason(string $status): string
    {
        return match ($status) {
            'auth' => 'bad key',
            'no_key' => 'no key saved',
            'timeout' => 'timeout',
            'network' => 'network error',
            'rate_limited' => 'rate limited',
            'billing' => 'billing problem',
            'endpoint' => 'address not allowed',
            'not_found' => 'not found',
            'server_error' => 'provider error',
            'malformed' => 'unreadable answer',
            default => 'error',
        };
    }

    // ------------------------------------------------------------------ AI mode, budget, chain

    private function aiForm(): AiSettingsForm
    {
        return new AiSettingsForm($this->yuzu->settings(), $this->yuzu->catalog(), $this->yuzu->budget(), $this->yuzu->store());
    }

    /**
     * GET api/ai. Built from chainEntries() and aiMode() (fresh settings), never router(): the
     * router is cached per Yuzu and would show the state before a PUT in the same request.
     */
    private function ai(): Response
    {
        $form = $this->aiForm();
        $v = $form->values();
        $settings = $this->yuzu->settings();
        return self::ok([
            'mode' => $v['mode'],
            'modes' => Settings::AI_MODES,
            'locked' => $form->locked(),
            'paid_allowed' => $this->yuzu->budget()->paidAllowed(),
            'budget' => $v['budget'],
            'status' => $this->budgetStatus(),
            'plans' => $v['plans'],
            'prices' => $v['prices'],
            'custom' => $v['custom'],
            'geo' => ['trust_cloudflare' => $v['geo']['trust_cloudflare'], 'source' => $this->yuzu->geoSource()],
            'chain' => $this->aiChain(),
            'providers_used' => $this->yuzu->enabledProviderLabels(),
            'lead_email' => (string) $settings->get('leads.notify_email', ''),
            'prices_checked' => $this->yuzu->catalog()->pricesChecked(),
            'answer_assumption' => ['input_tokens' => self::ANSWER_INPUT_TOKENS, 'output_tokens' => self::ANSWER_OUTPUT_TOKENS],
            'aed_rate' => self::AED_RATE,
            'advice' => self::ADVICE,
        ]);
    }

    /** @param array<string, mixed> $body */
    private function saveAi(Request $request, array $body): Response
    {
        $form = $this->aiForm();
        [$clean, $errors] = $form->validate($body);
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        $confirm = ($body['confirm'] ?? false) === true;
        if (!$confirm && $form->needsConfirmation($clean)) {
            $budget = $clean['budget.monthly_usd'] ?? AiSettingsForm::usd($this->yuzu->settings()->get('ai.budget.monthly_usd', 0));
            return $this->error(422, 'confirm_required', [
                'confirm' => 'Tick the box to confirm paid AI with a budget of US$' . number_format($budget, 2, '.', '') . ' a month.',
            ]);
        }
        $form->save($clean, $confirm);
        return $this->ai();
    }

    /** @param array<string, mixed> $body */
    private function saveChain(Request $request, array $body): Response
    {
        $result = $this->aiForm()->validateChain($body['chain'] ?? null);
        if ($result['errors'] !== []) {
            return $this->invalid($result['errors']);
        }
        $this->yuzu->settings()->save('chain', $result['chain']);
        return self::ok(['chain' => $this->aiChain(), 'warnings' => $result['warnings']]);
    }

    /**
     * The configured chain in stored order (all entries, free and paid, with or without a key),
     * with what Yuzu makes of each one now.
     *
     * @return list<array<string, mixed>>
     */
    private function aiChain(): array
    {
        $yuzu = $this->yuzu;
        $catalog = $yuzu->catalog();
        $settings = $yuzu->settings();
        $built = [];
        foreach ($yuzu->chainEntries() as $e) {
            $built[$e->slot()] = $e;
        }
        $skipped = [];
        foreach ($yuzu->skippedProviders() as $s) {
            $at = strpos($s, ': ');
            if ($at !== false) {
                $skipped[substr($s, 0, $at)] = substr($s, $at + 2);
            }
        }
        $creds = $settings->credentials($catalog->providerFields());
        $plans = (array) $settings->get('ai.plans', []);
        $prices = (array) $settings->get('ai.prices', []);
        $selfHosted = $settings->strictTrue('ai.custom.self_hosted');
        $customLabel = trim((string) $settings->get('ai.custom.label', ''));
        $mode = $yuzu->aiMode();
        $paidOn = $yuzu->budget()->paidAllowed() && $this->budgetStatus()['state'] !== 'stopped';
        $geoNone = $yuzu->geoSource() === 'none';
        $cap = $settings->int('limits.per_provider_day', 900);
        $today = gmdate('Y-m-d 00:00:00');
        $router = $yuzu->router();

        $out = [];
        foreach ($yuzu->chain() as $entry) {
            if (!is_array($entry)) {
                continue;
            }
            $name = (string) ($entry['provider'] ?? '');
            $model = (string) ($entry['model'] ?? '');
            $slot = $name . ':' . $model;
            $enabled = !isset($entry['enabled']) || (bool) $entry['enabled'];
            $p = $catalog->provider($name);
            $e = $built[$slot] ?? null;
            $billing = $e?->billing ?? ($p !== null && preg_match(\Yuzu\Providers\Catalog::MODEL_ID, $model) === 1 ? $catalog->classify($name, $model, $plans, $selfHosted) : 'refused');
            $providerLabel = $name === 'custom' && $customLabel !== '' ? $customLabel : (string) ($p['label'] ?? $name);
            $price = $e?->price ?? ($billing === 'paid' ? $catalog->price($name, $model, $prices) : null);
            $geoOnly = $e !== null ? $e->restrictedRegions !== [] : ($billing === 'free' && $catalog->restrictedRegions($name) !== []);
            $setUp = $p !== null && $catalog->isSetUp($name, $creds[$name] ?? []);

            $reason = null;
            if (!$enabled) {
                $status = 'disabled';
            } elseif (!$setUp) {
                $status = 'skipped';
                $reason = $p === null ? 'unknown provider' : 'no key';
            } elseif ($e === null) {
                $status = 'skipped';
                $reason = $skipped[$slot] ?? 'not available';
            } elseif ($router->restingFor($e) > 0) {
                $status = 'resting';
            } elseif ($billing === 'paid') {
                $status = $mode !== 'free_only' && $paidOn ? 'ok' : 'paused';
            } else {
                $status = $cap > 0 && $yuzu->store()->successfulCallsSince($name, $model, $today) >= $cap ? 'capped' : 'ok';
            }
            $out[] = [
                'provider' => $name,
                'model' => $model,
                'label' => $e !== null && $e->label !== $e->slot() ? $e->label : $providerLabel . ' · ' . (string) ($catalog->model($name, $model)['label'] ?? $model),
                'billing' => $billing,
                'enabled' => $enabled,
                'set_up' => $setUp,
                'price' => self::priceArray($price),
                'est_answer_usd' => $billing === 'free' ? 0 : self::estAnswer($price),
                'geo_only' => $geoOnly,
                'status' => $status,
                'skip_reason' => $reason,
                'resting_for' => $e !== null ? $router->restingFor($e) : 0,
                'note' => $geoOnly && $geoNone
                    ? 'Never used yet: no country source is configured in Yuzu (a host plugin may still provide one).'
                    : null,
            ];
        }
        return $out;
    }

    /** Budget::status() in USD, plus the reset time in the site's time zone. @return array<string, mixed> */
    private function budgetStatus(): array
    {
        $s = $this->yuzu->budget()->status();
        $budget = (int) $s['budget_micros'];
        $spent = (int) $s['spent_micros'];
        return [
            'month' => $s['month'],
            'budget_usd' => self::usdOf($budget),
            'spent_usd' => self::usdOf($spent),
            'reserved_usd' => self::usdOf((int) $s['reserved_micros']),
            'percent' => $budget > 0 ? round($spent * 100 / $budget, 1) : 0,
            'state' => $s['state'],
            'warned_at' => $s['warned_at'],
            'stopped_at' => $s['stopped_at'],
            'resets_at' => $s['resets_at'],
            'resets_local' => $this->localTime((string) $s['resets_at']),
        ];
    }

    /** "2027-01-01 00:00:00" (UTC) => "2027-01-01 04:00 Asia/Dubai" in hours.timezone. */
    private function localTime(string $utc): ?string
    {
        $zone = (string) $this->yuzu->settings()->get('hours.timezone', 'Asia/Dubai');
        try {
            $tz = new \DateTimeZone($zone !== '' ? $zone : 'UTC');
            $d = new \DateTimeImmutable($utc, new \DateTimeZone('UTC'));
            return $d->setTimezone($tz)->format('Y-m-d H:i') . ' ' . $tz->getName();
        } catch (\Throwable) {
            return null;
        }
    }

    /** @return ?array{input: float, output: float, source: string, checked: ?string} */
    private static function priceArray(?Price $p): ?array
    {
        return $p === null ? null : ['input' => $p->input, 'output' => $p->output, 'source' => $p->source, 'checked' => $p->checked];
    }

    /** USD for one typical answer (3,500 input and 500 output tokens), or null without a price. */
    private static function estAnswer(?Price $p): ?float
    {
        return $p === null ? null : self::usdOf($p->micros(self::ANSWER_INPUT_TOKENS, self::ANSWER_OUTPUT_TOKENS));
    }

    private static function usdOf(int $micros): float
    {
        return round($micros / 1_000_000, 6);
    }

    // ------------------------------------------------------------------ settings

    private function settings(): Response
    {
        $form = new SettingsForm($this->yuzu->settings(), $this->yuzu->packs()->ids());
        return self::ok(['settings' => $form->values(), 'locked' => $form->locked(), 'webhook_key' => $this->webhookKey()->get()]);
    }

    /** @param array<string, mixed> $body */
    private function saveSettings(Request $request, array $body): Response
    {
        $form = new SettingsForm($this->yuzu->settings(), $this->yuzu->packs()->ids());
        [$clean, $errors] = $form->validate($body);
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        $form->save($clean);
        return $this->settings();
    }

    // ------------------------------------------------------------------ facts

    /** @param array<string, mixed> $query */
    private function facts(Request $request, array $body, array $query): Response
    {
        [$page, $perPage] = self::paging($query);
        $list = $this->yuzu->store()->facts(($page - 1) * $perPage, $perPage, self::q($query));
        return self::ok([
            'items' => array_map(self::fact(...), $list['items']),
            'total' => $list['total'],
            'page' => $page,
            'per_page' => $perPage,
        ]);
    }

    /** @param array<string, mixed> $body */
    private function createFact(Request $request, array $body): Response
    {
        [$values, $errors] = self::validateFact($body, false);
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        $values += ['lang' => 'en', 'url' => null, 'always' => false, 'active' => true];
        $id = $this->yuzu->store()->createFact($values);
        return self::ok(['fact' => self::fact((array) $this->yuzu->store()->fact($id))]);
    }

    /** @param array<string, mixed> $body */
    private function updateFact(Request $request, array $body, array $query, int $id): Response
    {
        $store = $this->yuzu->store();
        if ($store->fact($id) === null) {
            return $this->error(404, 'not_found');
        }
        [$values, $errors] = self::validateFact($body, true);
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        $store->updateFact($id, $values);
        return self::ok(['fact' => self::fact((array) $store->fact($id))]);
    }

    private function deleteFact(Request $request, array $body, array $query, int $id): Response
    {
        return $this->yuzu->store()->deleteFact($id) ? self::ok() : $this->error(404, 'not_found');
    }

    /**
     * @param array<string, mixed> $in
     * @return array{0: array<string, mixed>, 1: array<string, string>}
     */
    private static function validateFact(array $in, bool $partial): array
    {
        $out = [];
        $errors = [];
        foreach (['topic' => 190, 'fact' => 2000] as $field => $max) {
            if (!array_key_exists($field, $in)) {
                if (!$partial) {
                    $errors[$field] = "Enter 1 to $max characters.";
                }
                continue;
            }
            $value = is_string($in[$field]) ? Text::clean($in[$field]) : '';
            if ($field === 'topic') {
                $value = trim((string) preg_replace('/\s+/u', ' ', $value));
            }
            if ($value === '' || mb_strlen($value) > $max) {
                $errors[$field] = "Enter 1 to $max characters.";
            } else {
                $out[$field] = $value;
            }
        }
        if (array_key_exists('lang', $in)) {
            if (in_array($in['lang'], ['en', 'ar'], true)) {
                $out['lang'] = $in['lang'];
            } else {
                $errors['lang'] = 'Choose en or ar.';
            }
        }
        if (array_key_exists('url', $in)) {
            $url = $in['url'] === null ? '' : (is_string($in['url']) ? trim($in['url']) : null);
            if ($url === '') {
                $out['url'] = null;
            // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
            } elseif ($url === null || mb_strlen($url) > 500 || !preg_match('~^https?://[^\s<>"\'\\\\]+$~i', $url) || empty(parse_url($url, PHP_URL_HOST))) {
                $errors['url'] = 'Enter a full address, like https://example.com/page, or leave it empty.';
            } else {
                $out['url'] = $url;
            }
        }
        foreach (['always', 'active'] as $field) {
            if (array_key_exists($field, $in)) {
                if (is_bool($in[$field])) {
                    $out[$field] = $in[$field];
                } else {
                    $errors[$field] = 'Choose on or off.';
                }
            }
        }
        return [$out, $errors];
    }

    /** @param array<string, mixed> $row @return array<string, mixed> */
    private static function fact(array $row): array
    {
        return [
            'id' => (int) $row['id'],
            'topic' => (string) $row['topic'],
            'fact' => (string) $row['fact'],
            'lang' => (string) $row['lang'],
            'url' => $row['url'] !== null && $row['url'] !== '' ? (string) $row['url'] : null,
            'always' => (bool) $row['always_include'],
            'active' => (bool) $row['active'],
            'updated_at' => (string) $row['updated_at'],
        ];
    }

    // ------------------------------------------------------------------ knowledge

    /** @param array<string, mixed> $query */
    private function knowledge(Request $request, array $body, array $query): Response
    {
        [$page, $perPage] = self::paging($query);
        $list = $this->yuzu->store()->documents(($page - 1) * $perPage, $perPage, self::q($query));
        $stats = $this->yuzu->index()->stats();
        $stats['languages'] = (object) $stats['languages'];
        return self::ok([
            'stats' => $stats,
            'crawl' => $this->crawlStatus(),
            'items' => array_map(static fn (array $r) => [
                'url' => (string) $r['url'],
                'title' => (string) $r['title'],
                'lang' => $r['lang'] !== null ? (string) $r['lang'] : null,
                'chunks' => (int) $r['chunks'],
                'source' => (string) $r['source'],
                'status' => (string) $r['status'],
                'fetched_at' => $r['fetched_at'] !== null ? (string) $r['fetched_at'] : null,
            ], $list['items']),
            'total' => $list['total'],
            'page' => $page,
            'per_page' => $perPage,
        ]);
    }

    /** @return array<string, mixed> */
    private function crawlStatus(): array
    {
        if (trim((string) $this->yuzu->settings()->get('site.url', '')) !== '') {
            try {
                return $this->crawler()->status();
            } catch (\InvalidArgumentException) {
                // site.url is not a valid address: report idle below
            }
        }
        $store = $this->yuzu->store();
        return [
            'state' => $store->meta('crawl_state') ?? 'idle',
            'started_at' => $this->nonEmpty($store->meta('crawl_started_at')),
            'finished_at' => $this->nonEmpty($store->meta('crawl_finished_at')),
            'total' => 0, 'queued' => 0, 'done' => 0, 'error' => 0, 'skipped' => 0,
        ];
    }

    private function crawler(): \Yuzu\Crawl\Crawler
    {
        $max = (int) ($this->yuzu->store()->meta('admin_crawl_max_pages') ?? 200);
        return $this->yuzu->crawler(array_merge($this->crawlerOptions, ['max_pages' => $max > 0 ? $max : 200]));
    }

    /** @param array<string, mixed> $body */
    private function crawlStart(Request $request, array $body): Response
    {
        $siteUrl = trim((string) $this->yuzu->settings()->get('site.url', ''));
        if ($siteUrl === '') {
            return $this->invalid(['site.url' => 'Set the site address in Settings first.']);
        }
        $max = $body['max_pages'] ?? 200;
        if (!is_int($max) || $max < 1 || $max > 2000) {
            return $this->invalid(['max_pages' => 'Enter a whole number from 1 to 2000.']);
        }
        $store = $this->yuzu->store();
        if ($store->meta('crawl_state') === 'running') {
            $last = $store->lastCrawlActivity() ?? $this->nonEmpty($store->meta('crawl_started_at'));
            if ($last !== null && strtotime($last . ' UTC') >= time() - self::CRAWL_BUSY_SECONDS) {
                return $this->error(409, 'busy', [], ['crawl' => $this->crawlStatus()]);
            }
        }
        $store->setMeta('admin_crawl_max_pages', (string) $max);
        try {
            $crawler = $this->crawler();
        } catch (\InvalidArgumentException) {
            return $this->invalid(['site.url' => 'The site address is not valid.']);
        }
        $crawler->start();
        return self::ok(['crawl' => $crawler->status()]);
    }

    private function crawlStep(): Response
    {
        if (trim((string) $this->yuzu->settings()->get('site.url', '')) === '') {
            return $this->invalid(['site.url' => 'Set the site address in Settings first.']);
        }
        $crawler = $this->crawler();
        $step = $crawler->step(self::CRAWL_STEP_SECONDS);
        return self::ok(['step' => $step, 'crawl' => $crawler->status()]);
    }

    /** @param array<string, mixed> $query */
    private function deleteDocument(Request $request, array $body, array $query): Response
    {
        $url = self::str($query['url'] ?? ($body['url'] ?? ''));
        if ($url === '' || strlen($url) > 500 || !$this->yuzu->store()->documentExists($url)) {
            return $this->error(404, 'not_found');
        }
        $this->yuzu->index()->remove($url);
        return self::ok();
    }

    /** @param array<string, mixed> $body */
    private function search(Request $request, array $body): Response
    {
        $q = trim(self::str($body['query'] ?? ''));
        if ($q === '' || mb_strlen($q) > 300) {
            return $this->invalid(['query' => 'Enter a question (at most 300 characters).']);
        }
        $items = [];
        foreach ($this->yuzu->index()->search($q, 8) as $item) {
            $items[] = [
                'url' => $item->url,
                'title' => $item->title,
                'heading' => $item->heading,
                'text' => mb_strlen($item->text) > 300 ? mb_substr($item->text, 0, 299) . '…' : $item->text,
                'score' => $item->score,
            ];
        }
        return self::ok(['items' => $items]);
    }

    // ------------------------------------------------------------------ conversations

    /** @param array<string, mixed> $query */
    private function conversations(Request $request, array $body, array $query): Response
    {
        [$page, $perPage] = self::paging($query);
        $filter = self::str($query['filter'] ?? 'all');
        $filter = $filter === '' ? 'all' : $filter;
        if (!in_array($filter, ['all', 'unanswered', 'down'], true)) {
            return $this->invalid(['filter' => 'Choose all, unanswered or down.']);
        }
        $list = $this->yuzu->store()->conversations(($page - 1) * $perPage, $perPage, self::q($query), $filter);
        return self::ok([
            'items' => array_map(self::conversationRow(...), $list['items']),
            'total' => $list['total'],
            'page' => $page,
            'per_page' => $perPage,
        ]);
    }

    private function conversation(Request $request, array $body, array $query, int $id): Response
    {
        $store = $this->yuzu->store();
        $row = $store->conversationById($id);
        if ($row === null) {
            return $this->error(404, 'not_found');
        }
        $messages = [];
        foreach ($store->conversationMessages($id) as $m) {
            $links = $m['links_json'] !== null ? json_decode((string) $m['links_json'], true) : [];
            $messages[] = [
                'id' => (int) $m['id'],
                'role' => (string) $m['role'],
                'content' => (string) $m['content'],
                'created_at' => (string) $m['created_at'],
                'page' => $m['page'] !== null ? (string) $m['page'] : null,
                'provider' => $m['provider'] !== null ? (string) $m['provider'] : null,
                'model' => $m['model'] !== null ? (string) $m['model'] : null,
                'links' => is_array($links) ? array_values($links) : [],
                'no_info' => (bool) $m['no_info'],
                'feedback' => $m['feedback'] !== null ? ((int) $m['feedback'] > 0 ? 1 : -1) : null,
            ];
        }
        $conversation = self::conversationRow($row) + [
            'consent_at' => isset($row['consent_at']) && $row['consent_at'] !== null ? (string) $row['consent_at'] : null,
            'leads' => $this->yuzu->leads()->idsForConversation($id),
        ];
        return self::ok(['conversation' => $conversation, 'messages' => $messages]);
    }

    private function deleteConversation(Request $request, array $body, array $query, int $id): Response
    {
        return $this->yuzu->store()->deleteConversation($id) ? self::ok() : $this->error(404, 'not_found');
    }

    /** @param array<string, mixed> $r @return array<string, mixed> */
    private static function conversationRow(array $r): array
    {
        $first = $r['first_question'] !== null ? (string) $r['first_question'] : null;
        return [
            'id' => (int) $r['id'],
            'started_at' => (string) $r['created_at'],
            'last_message_at' => (string) $r['last_message_at'],
            'lang' => $r['lang'] !== null ? (string) $r['lang'] : null,
            'start_page' => $r['start_page'] !== null ? (string) $r['start_page'] : null,
            'message_count' => (int) $r['message_count'],
            'first_question' => $first !== null && mb_strlen($first) > 200 ? mb_substr($first, 0, 199) . '…' : $first,
            'unanswered' => (int) $r['unanswered'],
            'down' => (int) $r['down'],
            'ref' => isset($r['ref']) && $r['ref'] !== null ? (string) $r['ref'] : null,
        ];
    }

    /** @param array<string, mixed> $query */
    private function unanswered(Request $request, array $body, array $query): Response
    {
        $days = self::intParam($query, 'days', 30, 1, 365);
        $items = [];
        foreach ($this->yuzu->store()->unanswered(gmdate('Y-m-d H:i:s', time() - $days * 86400), 200) as $r) {
            $items[] = [
                'question' => $r['question'] !== null ? (string) $r['question'] : '',
                'answer' => (string) $r['answer'],
                'created_at' => (string) $r['created_at'],
                'conversation_id' => (int) $r['conversation_id'],
                'page' => $r['page'] !== null ? (string) $r['page'] : null,
                'reason' => (int) $r['no_info'] === 1 ? 'no_info' : 'down',
            ];
        }
        return self::ok(['items' => $items]);
    }

    // ------------------------------------------------------------------ usage

    /** @param array<string, mixed> $query */
    private function usage(Request $request, array $body, array $query): Response
    {
        $days = self::intParam($query, 'days', 30, 1, 180);
        $start = strtotime(gmdate('Y-m-d 00:00:00', time() - ($days - 1) * 86400) . ' UTC');
        $since = gmdate('Y-m-d H:i:s', $start);
        $store = $this->yuzu->store();

        $byDay = [];
        foreach ($store->usageByDay($since) as $d) {
            $byDay[$d['date']] = $d;
        }
        $list = [];
        for ($i = 0; $i < $days; $i++) {
            $date = gmdate('Y-m-d', $start + $i * 86400);
            $d = $byDay[$date] ?? ['calls' => 0, 'ok' => 0, 'tokens' => 0, 'cost_micros' => 0];
            $list[] = ['date' => $date, 'calls' => $d['calls'], 'ok' => $d['ok'], 'failed' => $d['calls'] - $d['ok'], 'tokens' => $d['tokens'], 'cost_usd' => self::usdOf((int) $d['cost_micros'])];
        }

        $providers = [];
        $totals = ['calls' => 0, 'ok' => 0, 'failed' => 0, 'tokens' => 0];
        $cost = 0;
        foreach ($store->usageByProvider($since) as $p) {
            $providers[] = [
                'provider' => $p['provider'],
                'model' => $p['model'],
                'billing' => $p['billing'],
                'calls' => $p['calls'],
                'ok' => $p['ok'],
                'failed' => $p['calls'] - $p['ok'],
                'tokens' => $p['tokens'],
                'avg_latency_ms' => $p['avg_latency_ms'],
                'fallback_rate' => $p['calls'] > 0 ? round($p['fallbacks'] / $p['calls'], 4) : 0,
                'cost_usd' => self::usdOf($p['cost_micros']),
                'estimated' => $p['estimated'],
            ];
            $totals['calls'] += $p['calls'];
            $totals['ok'] += $p['ok'];
            $totals['failed'] += $p['calls'] - $p['ok'];
            $totals['tokens'] += $p['tokens'];
            $cost += $p['cost_micros'];
        }
        $totals['conversations'] = $store->conversationsSince($since);
        $totals['cost_usd'] = self::usdOf($cost);

        $conv = $store->conversationCosts($since, 10);
        $chatCost = 0;
        $top = [];
        foreach ($conv['top'] as $t) {
            $top[] = [
                'id' => $t['id'],
                'started_at' => $t['started_at'],
                // Visitor text: the panel shows it as plain text
                'first_question' => $t['first_question'] !== null && mb_strlen($t['first_question']) > 200 ? mb_substr($t['first_question'], 0, 199) . '…' : $t['first_question'],
                'calls' => $t['calls'],
                'cost_usd' => self::usdOf($t['cost_micros']),
            ];
        }
        $chatCost = (int) $conv['cost_micros'];
        $status = $this->budgetStatus();
        $byModel = [];
        foreach ($store->monthCosts((string) $status['month']) as $r) {
            $byModel[] = [
                'provider' => $r['provider'], 'model' => $r['model'], 'calls' => $r['calls'],
                'input_tokens' => $r['input_tokens'], 'output_tokens' => $r['output_tokens'],
                'cost_usd' => self::usdOf($r['cost_micros']), 'estimated_calls' => $r['estimated_calls'],
            ];
        }

        return self::ok([
            'currency' => 'USD',
            'aed_rate' => self::AED_RATE,
            'mode' => $this->yuzu->aiMode(),
            'days' => $list,
            'providers' => $providers,
            'totals' => $totals,
            'cost' => self::usdOf($cost),
            'conversations_cost' => [
                'conversations' => $conv['conversations'],
                'chat_cost_usd' => self::usdOf($chatCost),
                'avg_cost_usd' => $conv['conversations'] > 0 ? self::usdOf((int) round($chatCost / $conv['conversations'])) : 0,
                'top' => $top,
            ],
            'month' => [
                'month' => $status['month'],
                'spent_usd' => $status['spent_usd'],
                'budget_usd' => $status['budget_usd'],
                'by_model' => $byModel,
            ],
        ]);
    }
    // ------------------------------------------------------------------ leads

    /** @param array<string, mixed> $query */
    private function leads(Request $request, array $body, array $query): Response
    {
        [$page, $perPage] = self::paging($query);
        $status = self::leadStatusFilter($query);
        if ($status === null) {
            return $this->invalid(['status' => 'Choose all, new, contacted or closed.']);
        }
        $list = $this->yuzu->leads()->list(($page - 1) * $perPage, $perPage, self::q($query), $status);
        return self::ok([
            'items' => array_map(self::leadItem(...), $list['items']),
            'total' => $list['total'],
            'page' => $page,
            'per_page' => $perPage,
        ]);
    }

    private function lead(Request $request, array $body, array $query, int $id): Response
    {
        $lead = $this->yuzu->leads()->get($id);
        if ($lead === null) {
            return $this->error(404, 'not_found');
        }
        $conversation = null;
        if ($lead['conversation_id'] !== null) {
            $row = $this->yuzu->store()->conversationById((int) $lead['conversation_id']);
            $conversation = $row !== null ? self::conversationRow($row) : null;
        }
        return self::ok(['lead' => self::leadDetail($lead), 'conversation' => $conversation]);
    }

    /** @param array<string, mixed> $body */
    private function updateLead(Request $request, array $body, array $query, int $id): Response
    {
        $leads = $this->yuzu->leads();
        if ($leads->get($id) === null) {
            return $this->error(404, 'not_found');
        }
        $changes = [];
        $errors = [];
        if (array_key_exists('status', $body)) {
            if (is_string($body['status']) && in_array($body['status'], LeadStore::STATUSES, true)) {
                $changes['status'] = $body['status'];
            } else {
                $errors['status'] = 'Choose new, contacted or closed.';
            }
        }
        if (array_key_exists('note', $body)) {
            $note = $body['note'] === null ? '' : (is_string($body['note']) ? trim(Text::clean($body['note'])) : null);
            if ($note === null || mb_strlen($note) > 1000) {
                $errors['note'] = 'Use at most 1000 characters.';
            } else {
                $changes['note'] = $note !== '' ? $note : null;
            }
        }
        foreach (array_keys($body) as $key) {
            if (!in_array($key, ['status', 'note'], true)) {
                $errors[(string) $key] = 'Unknown field.';
            }
        }
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        $leads->update($id, $changes);
        return self::ok(['lead' => self::leadDetail((array) $leads->get($id))]);
    }

    private function deleteLead(Request $request, array $body, array $query, int $id): Response
    {
        return $this->yuzu->leads()->delete($id) ? self::ok() : $this->error(404, 'not_found');
    }

    /** CSV of the leads, UTF-8 with BOM (opens correctly in Excel), safe against formula injection. @param array<string, mixed> $query */
    private function exportLeads(Request $request, array $body, array $query): Response
    {
        $status = self::leadStatusFilter($query);
        if ($status === null) {
            return $this->invalid(['status' => 'Choose all, new, contacted or closed.']);
        }
        $form = $this->yuzu->leadForm();
        $labels = $form->packLabels();
        $leads = $this->yuzu->leads()->export($status);
        $extra = [];
        foreach ($leads as $l) {
            foreach (array_keys($l['fields']) as $k) {
                if (!isset($labels[$k])) {
                    $extra[(string) $k] = (string) $k;
                }
            }
        }
        ksort($extra);
        $columns = $labels + $extra;

        // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- php://temp in-memory stream for the CSV export, not a filesystem access
        $out = fopen('php://temp', 'r+');
        $head = array_merge(['ID', 'Received (UTC)', 'Status', 'Name', 'Phone', 'Email'], array_values($columns), ['Message', 'Page', 'Language', 'Ref', 'Note', 'Consent (UTC)']);
        fputcsv($out, array_map(self::csvCell(...), $head), ',', '"', '');
        foreach ($leads as $l) {
            $row = [(string) $l['id'], $l['created_at'], $l['status'], $l['name'], $l['phone'], $l['email']];
            foreach (array_keys($columns) as $k) {
                $v = $l['fields'][$k] ?? '';
                $row[] = is_string($v) ? $form->valueLabel((string) $k, $v) : '';
            }
            array_push($row, $l['message'], $l['page'], $l['lang'], $l['ref'], $l['note'], $l['consent_at']);
            fputcsv($out, array_map(self::csvCell(...), $row), ',', '"', '');
        }
        rewind($out);
        $csv = (string) stream_get_contents($out);
        // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- closes the php://temp in-memory stream from the CSV export
        fclose($out);
        return new Response(200, [
            'Content-Type' => 'text/csv; charset=utf-8',
            'Content-Disposition' => 'attachment; filename="yuzu-leads-' . gmdate('Y-m-d') . '.csv"',
        ], "\xEF\xBB\xBF" . $csv);
    }

    /** A cell a spreadsheet won't run as a formula: =, +, -, @, tab and CR starts get a leading quote. */
    public static function csvCell(mixed $v): string
    {
        $s = $v === null ? '' : (string) $v;
        return $s !== '' && strpbrk($s[0], "=+-@\t\r") !== false ? "'" . $s : $s;
    }

    /** Email/webhook test: each only "sent", "off" or "failed" (no reasons: not a network probe). */
    private function testNotify(): Response
    {
        return self::ok($this->yuzu->notifier()->test() + ['webhook_key' => $this->webhookKey()->get()]);
    }

    /** New random webhook signing key; the old one stops working at once. */
    private function regenerateWebhookKey(): Response
    {
        return self::ok(['webhook_key' => $this->webhookKey()->regenerate()]);
    }

    private function webhookKey(): WebhookKey
    {
        return $this->yuzu->webhookKey();
    }

    private function packs(): Response
    {
        $items = [];
        foreach ($this->yuzu->packs()->all() as $p) {
            $items[] = ['id' => $p['id'], 'label' => $p['label'], 'topics' => $p['topics'], 'starters' => $p['starters'], 'lead_fields' => $p['lead_fields']];
        }
        return self::ok(['items' => $items]);
    }

    /** @param array<string, mixed> $query */
    private static function leadStatusFilter(array $query): ?string
    {
        $status = self::str($query['status'] ?? 'all');
        $status = $status === '' ? 'all' : $status;
        return $status === 'all' || in_array($status, LeadStore::STATUSES, true) ? $status : null;
    }

    /** @param array<string, mixed> $l @return array<string, mixed> */
    private static function leadItem(array $l): array
    {
        return [
            'id' => $l['id'],
            'created_at' => $l['created_at'],
            'name' => $l['name'],
            'phone' => $l['phone'],
            'email' => $l['email'],
            'fields' => (object) $l['fields'],
            'status' => $l['status'],
            'page' => $l['page'],
            'lang' => $l['lang'],
            'conversation_id' => $l['conversation_id'],
            'ref' => $l['ref'],
            'notified' => $l['notified'],
        ];
    }

    /** @param array<string, mixed> $l @return array<string, mixed> */
    private static function leadDetail(array $l): array
    {
        return self::leadItem($l) + ['message' => $l['message'], 'note' => $l['note'], 'consent_at' => $l['consent_at']];
    }

    // ------------------------------------------------------------------ privacy

    /**
     * Leads and conversations of one person, found by phone, email and/or chat reference.
     * Leads match exactly (blind index); their conversations and the ref's are the person's own.
     * Other chats that only mention the phone or email (whole address; the number however it was
     * typed) are returned apart, for the admin to review: they may be someone else's chat.
     *
     * @param array<string, mixed> $body
     * @return array{0: list<array<string, mixed>>, 1: list<int>, 2: array<string, string>, 3: list<int>}
     *   [leads, linked conversation ids, errors, mention-only conversation ids]
     */
    private function privacyMatch(array $body): array
    {
        $errors = [];
        $phone = trim(self::str($body['phone'] ?? ''));
        $email = trim(self::str($body['email'] ?? ''));
        $ref = trim(self::str($body['ref'] ?? ''));
        $e164 = $phone !== '' ? \Yuzu\Leads\Phone::normalise($phone) : null;
        if ($phone !== '' && $e164 === null) {
            $errors['phone'] = 'Enter a phone number like +971 50 123 4567.';
        }
        if ($email !== '' && (mb_strlen($email) > 190 || filter_var($email, FILTER_VALIDATE_EMAIL) === false)) {
            $errors['email'] = 'Enter a valid email address.';
        }
        $refNorm = $ref !== '' ? Store::normaliseRef($ref) : null;
        if ($ref !== '' && $refNorm === null) {
            $errors['ref'] = 'A reference looks like YZ-4K7Q.';
        }
        if ($phone === '' && $email === '' && $ref === '') {
            $errors['phone'] = 'Enter a phone number, an email address or a chat reference.';
        }
        if ($errors !== []) {
            return [[], [], $errors, []];
        }

        $store = $this->yuzu->store();
        $leadStore = $this->yuzu->leads();
        $leads = [];
        $conversations = [];
        $mentions = [];
        if ($e164 !== null) {
            foreach ($leadStore->findByPhone($e164) as $l) {
                $leads[$l['id']] = $l;
            }
            foreach ($store->conversationIdsMentioningPhone($e164) as $cid) {
                $mentions[$cid] = true;
            }
        }
        if ($email !== '') {
            foreach ($leadStore->findByEmail($email) as $l) {
                $leads[$l['id']] = $l;
            }
            foreach ($store->conversationIdsMentioningEmail($email) as $cid) {
                $mentions[$cid] = true;
            }
        }
        if ($refNorm !== null) {
            $row = $store->conversationByRef($refNorm);
            if ($row !== null) {
                $conversations[(int) $row['id']] = true;
                foreach ($leadStore->findByConversation((int) $row['id']) as $l) {
                    $leads[$l['id']] = $l;
                }
            }
        }
        foreach ($leads as $l) {
            if ($l['conversation_id'] !== null) {
                $conversations[(int) $l['conversation_id']] = true;
            }
        }
        krsort($leads);
        $ids = array_keys($conversations);
        rsort($ids);
        $mentionIds = array_keys(array_diff_key($mentions, $conversations));
        rsort($mentionIds);
        return [array_values($leads), $ids, [], $mentionIds];
    }

    /** Admin rows of these conversations (gone ones skipped). @param list<int> $ids @return list<array<string, mixed>> */
    private function privacyRows(array $ids): array
    {
        $rows = [];
        foreach ($ids as $id) {
            $row = $this->yuzu->store()->conversationById($id);
            if ($row !== null) {
                $rows[] = self::conversationRow($row);
            }
        }
        return $rows;
    }

    /** @param array<string, mixed> $body */
    private function privacyFind(Request $request, array $body): Response
    {
        [$leads, $ids, $errors, $mentions] = $this->privacyMatch($body);
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        return self::ok([
            'leads' => array_map(self::leadDetail(...), $leads),
            'conversations' => $this->privacyRows($ids),
            'mentions' => $this->privacyRows($mentions),
        ]);
    }

    /**
     * The person's own data, as a JSON file (their copy): leads and linked conversations only. Chats
     * that merely mention them may belong to someone else, so they are never exported.
     *
     * @param array<string, mixed> $body
     */
    private function privacyExport(Request $request, array $body): Response
    {
        [$leads, $ids, $errors] = $this->privacyMatch($body);
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        $store = $this->yuzu->store();
        $conversations = [];
        foreach ($ids as $id) {
            $row = $store->conversationById($id);
            if ($row === null) {
                continue;
            }
            $messages = [];
            foreach ($store->conversationMessages($id) as $m) {
                $messages[] = ['role' => (string) $m['role'], 'content' => (string) $m['content'], 'created_at' => (string) $m['created_at'], 'page' => $m['page']];
            }
            $conversations[] = self::conversationRow($row) + ['consent_at' => $row['consent_at'] ?? null, 'messages' => $messages];
        }
        $json = (string) json_encode([
            'exported_at' => gmdate('Y-m-d H:i:s'),
            'site' => (string) $this->yuzu->settings()->get('site.name', ''),
            'leads' => array_map(self::leadDetail(...), $leads),
            'conversations' => $conversations,
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        return new Response(200, [
            'Content-Type' => 'application/json; charset=utf-8',
            'Content-Disposition' => 'attachment; filename="yuzu-privacy-export-' . gmdate('Y-m-d') . '.json"',
        ], $json);
    }

    /**
     * Deletes the leads and linked conversations. Chats that only mention the person are listed in
     * "mentions", not deleted: the admin opens and deletes them one by one if they are the person's.
     *
     * @param array<string, mixed> $body
     */
    private function privacyErase(Request $request, array $body): Response
    {
        if (($body['confirm'] ?? null) !== true) {
            return $this->invalid(['confirm' => 'Confirm that everything found should be deleted.']);
        }
        [$leads, $ids, $errors, $mentions] = $this->privacyMatch($body);
        if ($errors !== []) {
            return $this->invalid($errors);
        }
        $leadStore = $this->yuzu->leads();
        $deletedLeads = 0;
        foreach ($leads as $l) {
            $deletedLeads += $leadStore->delete((int) $l['id']) ? 1 : 0;
        }
        $deletedConversations = 0;
        foreach ($ids as $id) {
            $leadStore->deleteForConversation($id);
            $deletedConversations += $this->yuzu->store()->deleteConversation($id) ? 1 : 0;
        }
        return self::ok(['leads' => $deletedLeads, 'conversations' => $deletedConversations, 'mentions' => $this->privacyRows($mentions)]);
    }

    /** A ready paragraph for the site's privacy policy, in English and Arabic. */
    private function policyText(): Response
    {
        $s = $this->yuzu->settings();
        $site = trim((string) $s->get('site.name', ''));
        $site = $site !== '' && $site !== 'this website' ? $site : 'our website';
        $siteAr = $site !== 'our website' ? $site : 'موقعنا';
        $chatDays = $s->int('retention.chat_days', 30);
        $leadDays = $s->int('retention.lead_days', 365);
        // Providers that can be tried in the current mode, with keys set (paid ones only in a paid mode)
        $catalog = $this->yuzu->catalog();
        $labels = $this->yuzu->enabledProviderLabels();
        $gemini = (string) ($catalog->provider('gemini')['label'] ?? 'Google Gemini');
        $geminiFree = $s->get('ai.plans.gemini') !== 'paid';
        $providers = [];
        $providersAr = [];
        foreach ($labels as $label) {
            if ($label === $gemini && $geminiFree) {
                $providers[] = $label . ' (only for visitors outside the EEA, the UK and Switzerland)';
                $providersAr[] = $label . ' (فقط للزوار من خارج المنطقة الاقتصادية الأوروبية والمملكة المتحدة وسويسرا)';
            } else {
                $providers[] = $label;
                $providersAr[] = $label;
            }
        }
        $list = $providers !== [] ? implode(', ', $providers) : 'an AI service';
        $listAr = $providersAr !== [] ? implode('، ', $providersAr) : 'خدمة ذكاء اصطناعي';
        // Every AI service Yuzu can use runs outside the UAE (Groq, OpenAI, Google... in the US; DeepSeek,
        // Qwen, Moonshot possibly in China), so say so whenever any provider is listed (UAE PDPL transfers)
        $outside = $providers !== [];
        $contact = trim((string) $s->get('assistant.contact_url', '')) ?: trim((string) $s->get('assistant.whatsapp', ''));
        $leads = $s->bool('leads.enabled', true);

        $en = "When you use the chat assistant on $site, we store your messages, the page you were on and your language for $chatDays days, to answer you and to improve our answers. "
            . 'Your IP address is not stored; we keep only a one-way code of it to prevent abuse. '
            . "To write the answers, your messages are sent to these AI services: $list. "
            . ($outside ? 'Some of these services process data outside the UAE (for example in the United States or China). ' : '')
            . "Please don't share sensitive personal data in the chat. "
            . ($leads ? "If you ask us to contact you, we also store your name, mobile number and the details you enter (email and message if given), encrypted, for $leadDays days, and use them only to answer your request. " : '')
            . 'You can delete your chat at any time with "Delete my chat" in the chat menu. '
            . 'To ask for a copy of your data or for it to be deleted, contact us' . ($contact !== '' ? " ($contact)" : '') . ' and give your phone number, email or the chat reference (Ref) if you have one.';
        $ar = "عند استخدامك للمساعد الذكي على $siteAr نحتفظ برسائلك والصفحة التي كنت عليها ولغتك لمدة $chatDays يوماً للرد عليك وتحسين إجاباتنا. "
            . 'لا نحتفظ بعنوان IP الخاص بك، بل برمز مشفّر أحادي الاتجاه فقط لمنع إساءة الاستخدام. '
            . "لكتابة الإجابات تُرسل رسائلك إلى خدمات الذكاء الاصطناعي التالية: $listAr. "
            . ($outside ? 'تعالج بعض هذه الخدمات البيانات خارج دولة الإمارات (مثلاً في الولايات المتحدة أو الصين). ' : '')
            . 'يرجى عدم مشاركة بيانات شخصية حساسة في المحادثة. '
            . ($leads ? "إذا طلبت أن نتواصل معك فإننا نحتفظ أيضاً باسمك ورقم جوالك والتفاصيل التي تدخلها (البريد الإلكتروني والرسالة إن وُجدا) بشكل مشفّر لمدة $leadDays يوماً، ونستخدمها فقط للرد على طلبك. " : '')
            . 'يمكنك حذف محادثتك في أي وقت عبر «حذف محادثتي» في قائمة المحادثة. '
            . 'لطلب نسخة من بياناتك أو حذفها تواصل معنا' . ($contact !== '' ? " ($contact)" : '') . ' مع ذكر رقم جوالك أو بريدك الإلكتروني أو رقم مرجع المحادثة (Ref) إن وُجد.';
        return self::ok(['en' => $en, 'ar' => $ar]);
    }

    // ------------------------------------------------------------------ helpers

    /** @param array<string, mixed> $query @return array{0: int, 1: int} */
    private static function paging(array $query): array
    {
        return [self::intParam($query, 'page', 1, 1, 100000), self::intParam($query, 'per_page', 25, 1, self::MAX_PER_PAGE)];
    }

    /** @param array<string, mixed> $query */
    private static function intParam(array $query, string $name, int $default, int $min, int $max): int
    {
        $v = $query[$name] ?? null;
        if (is_int($v) || (is_string($v) && preg_match('/^\d{1,9}$/', $v))) {
            return max($min, min($max, (int) $v));
        }
        return $default;
    }

    /** @param array<string, mixed> $query */
    private static function q(array $query): string
    {
        $q = is_string($query['q'] ?? null) ? trim(Text::clean($query['q'])) : '';
        return mb_substr($q, 0, 200);
    }

    private static function str(mixed $v): string
    {
        return is_string($v) ? $v : '';
    }

    private function nonEmpty(?string $v): ?string
    {
        return $v !== null && $v !== '' ? $v : null;
    }
}
