<?php

declare(strict_types=1);

namespace YuzuStandalone;

use Yuzu\Http\Request;
use Yuzu\Http\Response;
use Yuzu\Store\Schema;
use Yuzu\Yuzu;

if (!defined('YUZU_STANDALONE')) {
    http_response_code(404);
    exit;
}

/**
 * Shared helpers of the plain-PHP folder: where the core and the settings are, how the
 * current address maps to a Yuzu route, and how to build the Yuzu instance.
 *
 * Three address styles are supported, so the folder works with and without URL rewriting:
 *   pretty    /yuzu/chat                  (.htaccess or the nginx example)
 *   pathinfo  /yuzu/index.php/chat        (no rewriting; works on almost every host)
 *   query     /yuzu/index.php?r=/chat     (no rewriting and no PATH_INFO)
 */
final class App
{
    public const MIN_PHP = '8.1.0';
    public const MODES = ['pretty', 'pathinfo', 'query'];

    /** The public API routes of spec/api.md and spec/week4.md. */
    public const PUBLIC_ROUTES = ['/chat', '/feedback', '/config', '/health', '/widget.js', '/lead', '/handoff', '/forget', '/consent'];

    /** Whether the core's Request takes the v0.2 country argument (checked once). */
    private static ?bool $takesCountry = null;

    /** The Yuzu folder on disk (the one uploaded as /yuzu/). */
    public static function dir(): string
    {
        return dirname(__DIR__);
    }

    /** Loads the core: core/ in a release, ../php-core when run from the repository. */
    public static function loadCore(): bool
    {
        if (class_exists(Yuzu::class, false)) {
            return true;
        }
        foreach ([self::dir() . '/core/autoload.php', dirname(self::dir()) . '/php-core/autoload.php'] as $file) {
            if (is_file($file)) {
                require_once $file;
                return true;
            }
        }
        return false;
    }

    /** yuzu/config.php: the settings, or a one-line pointer to them outside the web root. */
    public static function configFile(): string
    {
        return self::dir() . '/config.php';
    }

    public static function installed(): bool
    {
        return is_file(self::configFile());
    }

    /** @return array<string, mixed> */
    public static function config(): array
    {
        $config = require self::configFile();
        if (!is_array($config) || empty($config['secret']) || empty($config['database'])) {
            throw new \RuntimeException('Yuzu: config.php is not valid (no secret or database)');
        }
        return $config;
    }

    /** The Yuzu instance for these settings; upgrades the tables after an update. */
    public static function yuzu(array $config): Yuzu
    {
        $options = [
            'secret' => (string) $config['secret'],
            'database' => $config['database'],
            'config' => (array) ($config['config'] ?? []),
            'keys' => (array) ($config['keys'] ?? []),
            // Development mode (mock AI answers, any localhost origin, no Origin check): never on a live site
            'dev' => ($config['dev'] ?? false) === true,
        ];
        if (!empty($config['mail_from']) && is_string($config['mail_from'])) {
            $options['mail_from'] = $config['mail_from'];
        }
        // A configured country source is authoritative: its null means unknown (see country())
        if (self::countryConfigured($config)) {
            $options['country'] = static fn (mixed $request = null): ?string => self::country($config);
        }
        $yuzu = new Yuzu($options);
        self::migrate($yuzu, $config);
        return $yuzu;
    }

    /**
     * Runs the table migrations once per schema version (a marker file in the data folder
     * saves the check on every request). Without a writable marker it simply checks each time.
     */
    public static function migrate(Yuzu $yuzu, array $config, bool $force = false): void
    {
        $dir = (string) ($config['state_dir'] ?? '');
        $marker = $dir !== '' && is_dir($dir) ? $dir . '/schema-version.txt' : null;
        if (!$force && $marker !== null && is_file($marker) && trim((string) @file_get_contents($marker)) === (string) Schema::VERSION) {
            return;
        }
        $yuzu->install();
        if ($marker !== null) {
            @file_put_contents($marker, (string) Schema::VERSION, LOCK_EX);
        }
    }

    // ------------------------------------------------------------------ addresses

    /** URL path of the Yuzu folder without the trailing slash, e.g. "/yuzu" ("" at the site root). */
    public static function base(): string
    {
        $script = str_replace('\\', '/', (string) ($_SERVER['SCRIPT_NAME'] ?? '/index.php'));
        $base = rtrim(str_replace('\\', '/', dirname($script)), '/.');
        return $base === '' ? '' : '/' . ltrim($base, '/');
    }

    /**
     * The route of this request and the address style it used.
     *
     * @return array{mode: string, route: string, query: array<string, mixed>}
     */
    public static function route(): array
    {
        $base = self::base();
        $script = $base . '/index.php';
        $uri = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
        $query = $_GET;

        if (isset($_GET['r']) && is_string($_GET['r'])) {
            $mode = 'query';
            $route = $_GET['r'];
            unset($query['r']);
            // The panel and the widget append their own "?a=b" to the route: ?r=/admin/api/leads?page=2
            if (($q = strpos($route, '?')) !== false) {
                parse_str(substr($route, $q + 1), $inner);
                $query = array_merge($inner, $query);
                $route = substr($route, 0, $q);
            }
        } elseif ($uri === $script || str_starts_with($uri, $script . '/')) {
            $mode = 'pathinfo';
            $route = substr($uri, strlen($script));
        } elseif ($base === '' || $uri === $base || str_starts_with($uri, $base . '/')) {
            $mode = 'pretty';
            $route = substr($uri, strlen($base));
        } else {
            $mode = 'pretty';
            $route = '/';
        }
        $route = '/' . ltrim(rawurldecode($route), '/');
        return ['mode' => $mode, 'route' => $route, 'query' => $query];
    }

    /** The address of a route in the given style, e.g. url('pathinfo', '/admin/') = "/yuzu/index.php/admin/". */
    public static function url(string $mode, string $route): string
    {
        $base = self::base();
        $route = '/' . ltrim($route, '/');
        return match ($mode) {
            'pathinfo' => $base . '/index.php' . $route,
            'query' => $base . '/index.php?r=' . $route,
            default => $base . $route,
        };
    }

    public static function https(): bool
    {
        return (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off')
            || (string) ($_SERVER['SERVER_PORT'] ?? '') === '443';
    }

    /** scheme://host[:port] of this request. */
    public static function origin(): string
    {
        $host = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ($_SERVER['SERVER_NAME'] ?? 'localhost')));
        if (!preg_match('/^[a-z0-9.\-]+(:\d{1,5})?$|^\[[0-9a-f:.]+\](:\d{1,5})?$/', $host)) {
            $host = 'localhost';
        }
        return (self::https() ? 'https' : 'http') . '://' . $host;
    }

    /**
     * The core's Request for a route. Differences from Request::fromGlobals():
     *  - the path is the route (whatever address style was used);
     *  - headers are passed as sent (the core decides about requests without an Origin header);
     *  - with "ip_header" in config.php (e.g. HTTP_CF_CONNECTING_IP behind Cloudflare) the visitor IP
     *    comes from that header, so rate limits count visitors and not the proxy;
     *  - with "country_header" or "country" in config.php the visitor's country goes on the Request
     *    (core v0.2), for Gemini free-tier routing only.
     *
     * @param array<string, mixed> $query
     * @param array<string, mixed> $config
     */
    public static function request(string $route, array $query, array $config = []): Request
    {
        $headers = [];
        foreach ($_SERVER as $k => $v) {
            if (is_string($k) && str_starts_with($k, 'HTTP_')) {
                $headers[strtolower(str_replace('_', '-', substr($k, 5)))] = (string) $v;
            }
        }
        if (isset($_SERVER['CONTENT_TYPE'])) {
            $headers['content-type'] = (string) $_SERVER['CONTENT_TYPE'];
        }
        $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
        $ipHeader = (string) ($config['ip_header'] ?? '');
        if ($ipHeader !== '' && isset($_SERVER[$ipHeader])) {
            $forwarded = trim(explode(',', (string) $_SERVER[$ipHeader])[0]);
            if (filter_var($forwarded, FILTER_VALIDATE_IP) !== false) {
                $ip = $forwarded;
            }
        }
        $args = [
            strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')),
            $route,
            $headers,
            (string) file_get_contents('php://input', false, null, 0, 65536),
            $ip,
            $query,
            self::https(),
        ];
        if (self::takesCountry()) {
            $args['country'] = self::country($config);
        }
        return new Request(...$args);
    }

    /**
     * The visitor's two-letter country from config.php, or null when unknown or not configured:
     *   'country' => fn () => ...                    your own lookup (gets $_SERVER); wins
     *   'country_header' => 'HTTP_CF_IPCOUNTRY',      a trusted header (Cloudflare-only origin)
     * Used for one routing decision (Gemini's free tier); never stored or sent to a provider.
     *
     * @param array<string, mixed> $config
     */
    public static function country(array $config): ?string
    {
        $source = $config['country'] ?? null;
        if ($source !== null && !is_string($source) && is_callable($source)) {
            try {
                return self::normaliseCountry($source($_SERVER));
            } catch (\Throwable $e) {
                // A broken lookup must not break the chat: unknown counts as restricted
                error_log('Yuzu: the country callable failed: ' . get_class($e));
                return null;
            }
        }
        $header = $config['country_header'] ?? '';
        if (is_string($header) && $header !== '' && isset($_SERVER[$header]) && is_string($_SERVER[$header])) {
            return self::normaliseCountry($_SERVER[$header]);
        }
        return null;
    }

    /** @param array<string, mixed> $config whether config.php names a country source */
    public static function countryConfigured(array $config): bool
    {
        $source = $config['country'] ?? null;
        return ($source !== null && !is_string($source) && is_callable($source))
            || (is_string($config['country_header'] ?? null) && $config['country_header'] !== '');
    }

    /** "ae" → "AE"; anything that is not two letters → null (the core decides what XX or T1 mean). */
    public static function normaliseCountry(mixed $value): ?string
    {
        if (!is_string($value)) {
            return null;
        }
        $value = strtoupper(trim($value));
        return preg_match('/^[A-Z]{2}$/', $value) === 1 ? $value : null;
    }

    /**
     * Whether Yuzu\Http\Request has the v0.2 "country" constructor argument.
     * TODO(P1): always true once the core with Request::$country ships; then drop this check.
     */
    public static function takesCountry(): bool
    {
        if (self::$takesCountry === null) {
            self::$takesCountry = false;
            foreach ((new \ReflectionClass(Request::class))->getConstructor()?->getParameters() ?? [] as $param) {
                if ($param->getName() === 'country') {
                    self::$takesCountry = true;
                }
            }
        }
        return self::$takesCountry;
    }

    public static function jsonError(int $status, string $code, string $message): Response
    {
        return Response::json($status, ['ok' => false, 'error' => $code, 'message' => $message, 'links' => []])
            ->withHeaders(['Cache-Control' => 'no-store', 'X-Robots-Tag' => 'noindex', 'X-Content-Type-Options' => 'nosniff']);
    }

    public static function redirect(string $to, int $status = 302): Response
    {
        return new Response($status, ['Location' => $to, 'Cache-Control' => 'no-store']);
    }

    // ------------------------------------------------------------------ pages

    public static function e(string $s): string
    {
        return htmlspecialchars($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
    }

    /** The script tag for each address style (root-relative, so it works on http and https, with and without www). @return array<string, string> */
    public static function snippets(): array
    {
        $out = [];
        foreach (self::MODES as $mode) {
            $src = self::url($mode, '/widget.js');
            $out[$mode] = $mode === 'pretty'
                ? '<script src="' . $src . '" defer></script>'
                : '<script src="' . $src . '" data-api="' . self::url($mode, '/') . '" defer></script>';
        }
        return $out;
    }

    /**
     * A small inline script that finds which address style works on this server by calling
     * the /_probe route in each style, then shows the matching blocks ([data-mode="..."]).
     */
    public static function probeScript(string $nonce): string
    {
        $urls = [];
        foreach (self::MODES as $mode) {
            $urls[$mode] = self::url($mode, '/_probe');
        }
        $json = (string) json_encode($urls, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
        return '<script nonce="' . $nonce . '">(function(){var u=' . $json . ';'
            . 'function show(m){document.querySelectorAll("[data-mode]").forEach(function(n){n.hidden=n.getAttribute("data-mode")!==m;});'
            . 'var f=document.getElementById("url_mode");if(f)f.value=m;var s=document.getElementById("mode-name");if(s)s.textContent=m;}'
            . 'var order=["pretty","pathinfo","query"];(function next(i){if(i>=order.length)return;var m=order[i];'
            . 'fetch(u[m],{credentials:"omit",cache:"no-store"}).then(function(r){return r.ok?r.json():null;}).then(function(j){'
            . 'if(j&&j.yuzu==="standalone"&&j.mode===m){show(m);}else{next(i+1);}},function(){next(i+1);});})(0);})();</script>';
    }

    /** Shared HTML page frame with a strict CSP (inline style and script only with the nonce). */
    public static function page(string $title, string $body, string $nonce, int $status = 200): Response
    {
        $html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
            . '<meta name="viewport" content="width=device-width, initial-scale=1">'
            . '<meta name="robots" content="noindex, nofollow"><title>' . self::e($title) . '</title>'
            . '<style nonce="' . $nonce . '">' . self::css() . '</style></head><body><main>' . $body . '</main></body></html>';
        return new Response($status, [
            'Content-Type' => 'text/html; charset=utf-8',
            'Content-Security-Policy' => "default-src 'none'; style-src 'nonce-$nonce'; script-src 'nonce-$nonce'; connect-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
            'X-Frame-Options' => 'DENY',
            'Referrer-Policy' => 'same-origin',
            'Cache-Control' => 'no-store',
            'X-Content-Type-Options' => 'nosniff',
            'X-Robots-Tag' => 'noindex',
        ], $html);
    }

    private static function css(): string
    {
        return 'body{margin:0;background:#fafaf7;color:#1c1917;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}'
            . 'main{max-width:760px;margin:0 auto;padding:32px 20px 64px}h1{font-size:28px;margin:0 0 4px}h2{font-size:19px;margin:28px 0 8px}'
            . '.brand{display:inline-block;background:#facc15;border-radius:8px;padding:2px 10px;font-weight:700;margin-bottom:12px}'
            . '.card{background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:18px 20px;margin:14px 0}'
            . '.ar{direction:rtl;text-align:right;color:#57534e;font-size:15px;margin:4px 0}'
            . 'table{border-collapse:collapse;width:100%}td{padding:6px 8px;border-top:1px solid #f0efed;vertical-align:top}'
            . '.ok{color:#15803d;font-weight:600}.bad{color:#b91c1c;font-weight:600}.warn{color:#a16207;font-weight:600}'
            . 'label{display:block;font-weight:600;margin:12px 0 4px}input[type=text],input[type=url],input[type=password],input[type=number]{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #d6d3d1;border-radius:8px;font:inherit}'
            . '.choice{display:flex;gap:8px;align-items:flex-start;font-weight:400;margin:8px 0}.choice input{margin-top:5px}'
            . 'button{background:#1c1917;color:#fff;border:0;border-radius:8px;padding:11px 20px;font:inherit;font-weight:600;cursor:pointer;margin-top:18px}'
            . 'code,pre{font-family:ui-monospace,Consolas,monospace;font-size:14px}pre{background:#1c1917;color:#fef9c3;padding:12px 14px;border-radius:8px;white-space:pre-wrap;word-break:break-all}'
            . '.code{font:700 30px/1.2 ui-monospace,Consolas,monospace;letter-spacing:2px;background:#fef9c3;border:2px dashed #ca8a04;border-radius:10px;padding:14px;text-align:center}'
            . '.error{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:10px;padding:12px 16px}'
            . '.hint{color:#57534e;font-size:14px}a{color:#1d4ed8}[hidden]{display:none!important}';
    }
}
