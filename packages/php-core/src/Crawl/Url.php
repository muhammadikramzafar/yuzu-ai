<?php

declare(strict_types=1);

namespace Yuzu\Crawl;

/** URL helpers for the crawler: resolving relative links and normalising to one form per page. */
final class Url
{
    /** Query parameters that only track visitors and never change the page. */
    private const TRACKING = ['gclid', 'fbclid', 'ref'];

    /**
     * Resolves $href against $base (RFC 3986). Returns null for anything that is not
     * http(s): mailto:, tel:, javascript:, data:, empty or broken values.
     */
    public static function resolve(string $base, string $href): ?string
    {
        $href = trim(str_replace(["\r", "\n", "\t"], '', $href));
        if ($href === '') {
            return null;
        }
        if (preg_match('#^([a-z][a-z0-9+.\-]*):#i', $href, $m)) {
            $scheme = strtolower($m[1]);
            return in_array($scheme, ['http', 'https'], true) ? $href : null;
        }
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $b = parse_url($base);
        if ($b === false || !isset($b['scheme'], $b['host'])) {
            return null;
        }
        $scheme = strtolower($b['scheme']);
        $authority = $b['host'] . (isset($b['port']) ? ':' . $b['port'] : '');

        if (str_starts_with($href, '//')) {
            return $scheme . ':' . $href;
        }
        $basePath = $b['path'] ?? '/';
        $baseQuery = isset($b['query']) ? '?' . $b['query'] : '';

        if ($href[0] === '#') {
            return $scheme . '://' . $authority . $basePath . $baseQuery;
        }
        if ($href[0] === '?') {
            return $scheme . '://' . $authority . $basePath . $href;
        }

        // Split off query and fragment so dot segments are only removed from the path
        $rest = '';
        $cut = strcspn($href, '?#');
        if ($cut < strlen($href)) {
            $rest = substr($href, $cut);
            $href = substr($href, 0, $cut);
        }
        if (str_starts_with($href, '/')) {
            $path = $href;
        } else {
            $dir = substr($basePath, 0, (int) strrpos($basePath, '/') + 1);
            $path = ($dir === '' ? '/' : $dir) . $href;
        }
        return $scheme . '://' . $authority . self::removeDots($path) . $rest;
    }

    /**
     * One form per page: lower-case scheme and host, no fragment, no default port, no
     * user info, query dropped (or, with $keepQuery, only tracking parameters dropped),
     * spaces percent-encoded. The trailing slash is kept as given. Null if not http(s).
     */
    public static function normalize(string $url, bool $keepQuery = false): ?string
    {
        $url = trim($url);
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($url);
        if ($p === false || !isset($p['scheme'], $p['host'])) {
            return null;
        }
        $scheme = strtolower($p['scheme']);
        if (!in_array($scheme, ['http', 'https'], true)) {
            return null;
        }
        $host = strtolower(rtrim($p['host'], '.'));
        if ($host === '' || !preg_match('/^[a-z0-9.\-\[\]:]+$/', $host)) {
            return null;
        }
        $port = $p['port'] ?? null;
        if (($scheme === 'http' && $port === 80) || ($scheme === 'https' && $port === 443)) {
            $port = null;
        }
        $path = $p['path'] ?? '';
        $path = $path === '' ? '/' : self::removeDots($path);
        $path = str_replace(' ', '%20', $path);

        $query = '';
        if ($keepQuery && isset($p['query']) && $p['query'] !== '') {
            $keep = [];
            foreach (explode('&', $p['query']) as $pair) {
                if ($pair === '') {
                    continue;
                }
                $name = strtolower(urldecode(explode('=', $pair, 2)[0]));
                if (str_starts_with($name, 'utm_') || in_array($name, self::TRACKING, true)) {
                    continue;
                }
                $keep[] = str_replace(' ', '%20', $pair);
            }
            $query = $keep !== [] ? '?' . implode('&', $keep) : '';
        }
        return $scheme . '://' . $host . ($port !== null ? ':' . $port : '') . $path . $query;
    }

    public static function host(string $url): string
    {
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        return strtolower((string) parse_url($url, PHP_URL_HOST));
    }

    /** Path plus "?query" (if any), the part robots.txt rules and exclude patterns look at. */
    public static function pathAndQuery(string $url): string
    {
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($url);
        if ($p === false) {
            return '/';
        }
        $path = ($p['path'] ?? '') === '' ? '/' : $p['path'];
        return $path . (isset($p['query']) && $p['query'] !== '' ? '?' . $p['query'] : '');
    }

    /** The www / non-www twin of a host. */
    public static function twin(string $host): string
    {
        return str_starts_with($host, 'www.') ? substr($host, 4) : 'www.' . $host;
    }

    private static function removeDots(string $path): string
    {
        if (!str_contains($path, '.')) {
            return $path;
        }
        $out = [];
        $segments = explode('/', $path);
        $last = count($segments) - 1;
        foreach ($segments as $i => $seg) {
            if ($seg === '.') {
                if ($i === $last) {
                    $out[] = '';
                }
                continue;
            }
            if ($seg === '..') {
                if (count($out) > 1) {
                    array_pop($out);
                }
                if ($i === $last) {
                    $out[] = '';
                }
                continue;
            }
            $out[] = $seg;
        }
        $result = implode('/', $out);
        return str_starts_with($result, '/') ? $result : '/' . $result;
    }
}
