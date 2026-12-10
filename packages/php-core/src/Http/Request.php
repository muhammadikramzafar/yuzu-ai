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
     */
    public static function fromGlobals(string $basePath = ''): self
    {
        // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized, WordPress.Security.ValidatedSanitizedInput.MissingUnslash, WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress (no wp_unslash, sanitize_text_field or wp_parse_url); only the URL path is taken and it is normalised below
        $uri = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
        $base = rtrim($basePath, '/');
        if ($base !== '' && str_starts_with($uri, $base)) {
            $uri = substr($uri, strlen($base));
        }
        $headers = [];
        foreach ($_SERVER as $k => $v) {
            if (str_starts_with($k, 'HTTP_')) {
                $headers[strtolower(str_replace('_', '-', substr($k, 5)))] = (string) $v;
            }
        }
        if (isset($_SERVER['CONTENT_TYPE'])) {
            // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized, WordPress.Security.ValidatedSanitizedInput.MissingUnslash -- framework-free core, also runs outside WordPress (no wp_unslash/sanitize_text_field); the value is cast and validated by the router
            $headers['content-type'] = (string) $_SERVER['CONTENT_TYPE'];
        }
        return new self(
            // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized, WordPress.Security.ValidatedSanitizedInput.MissingUnslash -- framework-free core, also runs outside WordPress (no wp_unslash/sanitize_text_field); the value is cast and validated by the router
            strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')),
            '/' . ltrim($uri, '/'),
            $headers,
            (string) file_get_contents('php://input', false, null, 0, 65536),
            // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized, WordPress.Security.ValidatedSanitizedInput.MissingUnslash -- framework-free core, also runs outside WordPress (no wp_unslash/sanitize_text_field); the value is cast and validated by the router
            (string) ($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0'),
            // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- public read-only/stateless chat API without a WordPress session; the query string is only parsed, state changes are protected elsewhere
            $_GET,
            // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized, WordPress.Security.ValidatedSanitizedInput.MissingUnslash -- framework-free core, also runs outside WordPress (no wp_unslash/sanitize_text_field); the value is cast and validated by the router
            !empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off',
        );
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
