<?php

declare(strict_types=1);

namespace Yuzu\Http;

/** The parts of an incoming request the API needs. Hosts build it from their own framework's request. */
final class Request
{
    /**
     * @param array<string, string> $headers lower-case names
     * @param array<string, mixed> $query the query string (?page=2), used by the admin API
     * @param bool $https whether the request came over HTTPS (secure cookies, Origin check)
     * @param ?string $country the visitor's country (ISO 3166-1 alpha-2) when the host knows it from a
     *   trusted source; null = not set (Yuzu then asks the `country` option, then Cloudflare if trusted).
     *   Used only to decide whether a region-restricted free tier may answer: never stored or sent on.
     */
    public function __construct(
        public readonly string $method,
        public readonly string $path,
        public readonly array $headers = [],
        public readonly string $body = '',
        public readonly string $ip = '0.0.0.0',
        public readonly array $query = [],
        public readonly bool $https = false,
        public readonly ?string $country = null,
    ) {
    }

    /**
     * From PHP globals. $basePath is the URL prefix Yuzu is mounted under, e.g. "/yuzu".
     * The IP is REMOTE_ADDR: behind a proxy/CDN the host must pass the real client IP itself.
     *
     * Every value is checked here before use: the method against a fixed list, header values
     * and query strings stripped of control characters (and of anything but text), the IP with
     * FILTER_VALIDATE_IP. The body is JSON; the API decodes it and validates each field it reads.
     * (The WordPress plugin does not use this method: it builds the request from WordPress's own
     * sanitized input, see Yuzu_AI_Http::request().)
     */
    public static function fromGlobals(string $basePath = ''): self
    {
        $server = self::cleanServer($_SERVER); // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- sanitized by cleanServer() (framework-free core: no WordPress functions)
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core
        $uri = (string) parse_url($server['REQUEST_URI'] ?? '/', PHP_URL_PATH);
        $base = rtrim($basePath, '/');
        if ($base !== '' && str_starts_with($uri, $base)) {
            $uri = substr($uri, strlen($base));
        }
        $headers = [];
        foreach ($server as $k => $v) {
            if (str_starts_with($k, 'HTTP_')) {
                $headers[strtolower(str_replace('_', '-', substr($k, 5)))] = $v;
            }
        }
        if (isset($server['CONTENT_TYPE'])) {
            $headers['content-type'] = $server['CONTENT_TYPE'];
        }
        $method = strtoupper($server['REQUEST_METHOD'] ?? 'GET');
        if (!in_array($method, ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], true)) {
            $method = 'GET';
        }
        $ip = $server['REMOTE_ADDR'] ?? '';
        if (filter_var($ip, FILTER_VALIDATE_IP) === false) {
            $ip = '0.0.0.0';
        }
        $https = isset($server['HTTPS']) && $server['HTTPS'] !== '' && strtolower($server['HTTPS']) !== 'off';

        return new self(
            $method,
            '/' . ltrim($uri, '/'),
            $headers,
            in_array($method, ['GET', 'HEAD', 'OPTIONS'], true) ? '' : (string) file_get_contents('php://input', false, null, 0, 65536),
            $ip,
            self::cleanQuery($_GET), // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- read-only parameters, sanitized by cleanQuery(); writes are checked by the API (CSRF token)
            $https,
        );
    }

    /**
     * $_SERVER with string keys and scalar values only, each value as valid UTF-8 text without
     * control characters, at most 8 KB.
     *
     * @param array<mixed> $server
     * @return array<string, string>
     */
    public static function cleanServer(array $server): array
    {
        $clean = [];
        foreach ($server as $k => $v) {
            if (is_string($k) && is_scalar($v)) {
                $clean[$k] = self::cleanText((string) $v, 8192);
            }
        }
        return $clean;
    }

    /**
     * Query parameters: names of letters, digits, "_" and "-", string values only, each as
     * valid UTF-8 text without control characters, at most 2 KB.
     *
     * @param array<mixed> $query
     * @return array<string, string>
     */
    public static function cleanQuery(array $query): array
    {
        $clean = [];
        foreach ($query as $k => $v) {
            if (is_string($k) && preg_match('/^[A-Za-z0-9_-]{1,64}$/', $k) && is_string($v)) {
                $clean[$k] = self::cleanText($v, 2048);
            }
        }
        return $clean;
    }

    private static function cleanText(string $s, int $max): string
    {
        if (!mb_check_encoding($s, 'UTF-8')) {
            return '';
        }
        $s = (string) preg_replace('/\p{C}+/u', '', $s);
        return mb_substr(trim($s), 0, $max);
    }

    public function header(string $name): ?string
    {
        return $this->headers[strtolower($name)] ?? null;
    }

    /** @return array<string, mixed> JSON body as an array, or [] */
    public function json(): array
    {
        $data = json_decode($this->body, true);
        return is_array($data) ? $data : [];
    }
}
