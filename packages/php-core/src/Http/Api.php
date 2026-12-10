<?php

declare(strict_types=1);

namespace Yuzu\Http;

use Yuzu\Ai\Router;
use Yuzu\Chat\ChatService;
use Yuzu\Config\Settings;
use Yuzu\Leads\LeadForm;
use Yuzu\Leads\LeadService;
use Yuzu\Support\Hours;
use Yuzu\Support\Text;
use Yuzu\Yuzu;

/** The public API (spec/api.md, spec/week4.md): /chat, /feedback, /config, /health, /lead, /handoff, /forget, /consent. */
final class Api
{
    /** @var ?\Closure(Request): ?string */
    private readonly ?\Closure $country;

    /**
     * @param array<string, mixed> $pack
     * @param ?callable(Request): ?string $country the visitor's country for routing (Yuzu::country());
     *   null = unknown. Read only for /chat and /handoff, passed on and dropped.
     */
    public function __construct(
        private readonly Settings $settings,
        private readonly ChatService $chat,
        private readonly Router $router,
        private readonly bool $dev = false,
        private readonly ?string $widgetFile = null,
        private readonly ?LeadService $leads = null,
        private readonly ?LeadForm $form = null,
        private readonly array $pack = [],
        ?callable $country = null,
    ) {
        $this->country = $country !== null ? \Closure::fromCallable($country) : null;
    }

    public function handle(Request $request): Response
    {
        try {
            $response = $this->route($request);
        } catch (\Throwable $e) {
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: ' . $e->getMessage());
            $response = $this->chat->error(500, 'server_error', 'en');
        }
        if ('/' . trim($request->path, '/') === '/widget.js' && $response->status < 400) {
            // Cacheable for 5 minutes, then revalidated with the ETag
            return $response->withHeaders(['Cache-Control' => 'public, max-age=300', 'X-Robots-Tag' => 'noindex', 'X-Content-Type-Options' => 'nosniff']);
        }
        return $response->withHeaders(array_merge(
            ['Cache-Control' => 'no-store', 'X-Robots-Tag' => 'noindex', 'X-Content-Type-Options' => 'nosniff'],
            $this->cors($request)
        ));
    }

    private function route(Request $request): Response
    {
        $path = '/' . trim($request->path, '/');
        $routes = ['/chat' => 'POST', '/feedback' => 'POST', '/config' => 'GET', '/health' => 'GET', '/widget.js' => 'GET'];
        if ($this->leads !== null) {
            $routes += ['/lead' => 'POST', '/handoff' => 'POST', '/forget' => 'POST', '/consent' => 'POST'];
        }

        if (!isset($routes[$path])) {
            return $this->chat->error(404, 'not_found', 'en');
        }
        if ($request->method === 'OPTIONS') {
            return $this->originAllowed($request) ? Response::noContent() : $this->chat->error(403, 'forbidden_origin', 'en');
        }
        if ($request->method !== $routes[$path] && !($request->method === 'HEAD' && $routes[$path] === 'GET')) {
            return $this->chat->error(405, 'method_not_allowed', 'en')->withHeader('Allow', $routes[$path] . ', OPTIONS');
        }

        if ($path === '/widget.js') {
            return $this->widget($request);
        }

        if ($path === '/health') {
            return Response::json(200, ['ok' => true, 'version' => Yuzu::VERSION, 'ready' => $this->router->ready(), 'providers' => $this->router->count()]);
        }

        if (!$this->originAllowed($request)) {
            return $this->chat->error(403, 'forbidden_origin', 'en');
        }

        return match ($path) {
            '/chat' => $this->chat->chat($request->json(), $request->ip, $this->country($request)),
            '/feedback' => $this->chat->feedback($request->json()),
            '/config' => Response::json(200, $this->publicConfig()),
            '/lead' => $this->leads->lead($request->json(), $request->ip),
            '/handoff' => $this->leads->handoff($request->json(), $request->ip, $this->country($request)),
            '/forget' => $this->leads->forget($request->json(), $request->ip),
            '/consent' => $this->leads->consent($request->json(), $request->ip),
        };
    }

    /** The visitor's country (for geo routing only); a failing resolver means unknown. */
    private function country(Request $request): ?string
    {
        if ($this->country === null) {
            return null;
        }
        try {
            $country = ($this->country)($request);
        } catch (\Throwable $e) {
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: the country lookup failed (' . get_class($e) . ')');
            return null;
        }
        return is_string($country) ? $country : null;
    }

    /** Browser requests must come from the site itself (or an allowed origin). */
    private function originAllowed(Request $request): bool
    {
        $origin = $request->header('origin');
        if ($origin === null || $origin === '') {
            // Browsers leave Origin out of same-origin GETs (e.g. the widget's /config on its own site);
            // Sec-Fetch-Site is set by the browser itself and can't be changed by page scripts.
            // GET /config is public (no secrets), so it is also fine without either header.
            $path = '/' . trim($request->path, '/');
            return $this->dev
                || strtolower((string) $request->header('sec-fetch-site')) === 'same-origin'
                || (in_array($request->method, ['GET', 'HEAD'], true) && $path === '/config');
        }
        $origin = Text::origin($origin);
        if ($origin === null) {
            return false;
        }
        if ($this->dev && preg_match('~^https?://(localhost|127\.0\.0\.1)(:\d+)?$~', $origin)) {
            return true;
        }
        return in_array($origin, $this->allowedOrigins(), true);
    }

    /** @return list<string> */
    private function allowedOrigins(): array
    {
        $list = [];
        // The site's www / non-www twin is the same site (owners often save one and visitors use the other)
        $site = Text::origin((string) $this->settings->get('site.url', ''));
        if ($site !== null && preg_match('~^(https?://)(www\.)?([^/]+)$~', $site, $m) && substr_count($m[3], '.') >= 1) {
            $list[] = $m[1] . ($m[2] === '' ? 'www.' : '') . $m[3];
        }
        foreach (array_merge([(string) $this->settings->get('site.url', '')], (array) $this->settings->get('allowed_origins', [])) as $url) {
            $o = is_string($url) ? Text::origin($url) : null;
            if ($o !== null) {
                $list[] = $o;
            }
        }
        return array_values(array_unique($list));
    }

    /** @return array<string, string> */
    private function cors(Request $request): array
    {
        $origin = $request->header('origin');
        if ($origin === null || !$this->originAllowed($request)) {
            return ['Vary' => 'Origin'];
        }
        return [
            'Access-Control-Allow-Origin' => (string) Text::origin($origin),
            'Access-Control-Allow-Methods' => 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers' => 'Content-Type',
            'Access-Control-Max-Age' => '600',
            'Vary' => 'Origin',
        ];
    }

    /** The chat widget script. Any page may load it; it only talks to this API. */
    private function widget(Request $request): Response
    {
        $file = $this->widgetFile ?? dirname(__DIR__, 2) . '/resources/widget/yuzu.js';
        $js = is_file($file) ? (string) file_get_contents($file) : '';
        if ($js === '') {
            return $this->chat->error(404, 'not_found', 'en');
        }
        $etag = '"' . substr(hash('sha256', $js), 0, 32) . '"';
        $headers = [
            'Content-Type' => 'application/javascript; charset=utf-8',
            'ETag' => $etag,
            'Access-Control-Allow-Origin' => '*',
        ];
        if ($request->header('if-none-match') === $etag) {
            return new Response(304, $headers);
        }
        return new Response(200, $headers, $request->method === 'HEAD' ? '' : $js);
    }

    /** @return array<string, mixed> */
    private function publicConfig(): array
    {
        $a = (array) $this->settings->get('assistant', []);
        return [
            'ok' => true,
            'version' => Yuzu::VERSION,
            'ready' => $this->router->ready() && $this->settings->bool('enabled', true),
            'assistant' => [
                'name' => (string) ($a['name'] ?? 'Yuzu'),
                'site_name' => (string) $this->settings->get('site.name', ''),
                'greeting' => $a['greeting'] ?? [],
                'color' => preg_match('/^#[0-9a-fA-F]{6}$/', (string) ($a['color'] ?? '')) ? $a['color'] : '#FACC15',
                'position' => ($a['position'] ?? 'right') === 'left' ? 'left' : 'right',
                'theme' => in_array($a['theme'] ?? 'auto', ['light', 'dark'], true) ? $a['theme'] : 'auto',
                'branding' => (bool) ($a['branding'] ?? true),
                'starters' => $this->starters((array) ($a['starters'] ?? [])),
                'contact' => ['whatsapp' => (string) ($a['whatsapp'] ?? ''), 'url' => (string) ($a['contact_url'] ?? '')],
            ],
            'limits' => ['max_input_chars' => $this->settings->int('limits.max_input_chars', 2000)],
            'leads' => [
                'enabled' => $this->form !== null && $this->form->enabled(),
                'fields' => $this->form !== null && $this->form->enabled() ? $this->form->fields() : [],
            ],
            'hours' => (new Hours((array) $this->settings->get('hours', [])))->status(),
            'privacy' => [
                'require_consent' => $this->settings->bool('privacy.require_consent', false),
                'notice' => [
                    'en' => (string) $this->settings->get('privacy.notice.en', ''),
                    'ar' => (string) $this->settings->get('privacy.notice.ar', ''),
                ],
                'policy_url' => (string) $this->settings->get('privacy.policy_url', ''),
                'chat_days' => $this->settings->int('retention.chat_days', 30),
            ],
            'pack' => (string) ($this->pack['id'] ?? 'general'),
            'link_hosts' => $this->linkHosts($a),
        ];
    }

    /**
     * Hosts the widget may turn into clickable links in a reply: the site (and its www twin), the allowed
     * origins, and the configured contact, WhatsApp and privacy links. Other links show as plain text.
     * @param array<string, mixed> $a the assistant settings
     * @return list<string>
     */
    private function linkHosts(array $a): array
    {
        $urls = array_merge($this->allowedOrigins(), [
            (string) ($a['whatsapp'] ?? ''),
            (string) ($a['contact_url'] ?? ''),
            (string) $this->settings->get('privacy.policy_url', ''),
        ]);
        $hosts = [];
        foreach ($urls as $url) {
            // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
            $host = is_string($url) ? parse_url(trim($url), PHP_URL_HOST) : null;
            if (is_string($host) && $host !== '' && preg_match('~^https?://~i', trim($url))) {
                $hosts[] = rtrim(strtolower($host), '.');
            }
        }
        return array_values(array_unique($hosts));
    }

    /** The owner's starters; the pack's for a language the owner left empty. @param array<string, mixed> $own @return array{en: list<string>, ar: list<string>} */
    private function starters(array $own): array
    {
        $out = [];
        foreach (['en', 'ar'] as $lang) {
            $list = array_values(array_filter((array) ($own[$lang] ?? []), 'is_string'));
            $out[$lang] = $list !== [] ? $list : array_values((array) ($this->pack['starters'][$lang] ?? []));
        }
        return $out;
    }
}
