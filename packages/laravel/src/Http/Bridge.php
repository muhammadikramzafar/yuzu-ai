<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Http;

use Illuminate\Container\Container;
use Illuminate\Http\Request as LaravelRequest;
use Symfony\Component\HttpFoundation\Response as SymfonyResponse;
use Yuzu\Http\Request;
use Yuzu\Http\Response;

/** Converts between Laravel's request/response and the core's. */
final class Bridge
{
    /** Same limit as Request::fromGlobals(): the API never needs bigger bodies. */
    public const MAX_BODY = 65536;

    /** Whether the core's Request takes the v0.2 country argument (checked once). */
    private static ?bool $takesCountry = null;

    /**
     * @param string $path the part of the URL after the mount prefix, e.g. "chat" or "api/settings"
     */
    public static function request(LaravelRequest $request, string $path): Request
    {
        $headers = [];
        foreach ($request->headers->all() as $name => $values) {
            $headers[strtolower((string) $name)] = implode(', ', array_map('strval', (array) $values));
        }
        // Behind a trusted proxy these follow X-Forwarded-Host/-Proto (TrustProxies), like ip()
        $headers['host'] = $request->getHttpHost();
        // Cookies as the app sees them (already decrypted by EncryptCookies when it runs)
        $cookies = [];
        foreach ($request->cookies->all() as $name => $value) {
            if (is_string($value)) {
                $cookies[] = $name . '=' . $value;
            }
        }
        if ($cookies !== []) {
            $headers['cookie'] = implode('; ', $cookies);
        } else {
            unset($headers['cookie']);
        }

        $body = (string) $request->getContent();
        if (strlen($body) > self::MAX_BODY) {
            $body = substr($body, 0, self::MAX_BODY);
        }

        $args = [
            strtoupper($request->getRealMethod()),
            '/' . ltrim($path, '/'),
            $headers,
            $body,
            (string) ($request->ip() ?? '0.0.0.0'),
            $request->query->all(),
            $request->isSecure(),
        ];
        if (self::takesCountry()) {
            $args['country'] = self::country($request);
        }
        return new Request(...$args);
    }

    /**
     * The visitor's country from config('yuzu.geo'): the resolver class when set, else the
     * trusted header; null when unknown, not configured or not two letters. Used for one
     * routing decision (Gemini's free tier), never stored or sent to a provider.
     *
     * @param array{header?: ?string, resolver?: ?string}|null $geo defaults to config('yuzu.geo')
     */
    public static function country(LaravelRequest $request, ?array $geo = null): ?string
    {
        $geo ??= self::geoConfig();
        $resolver = $geo['resolver'] ?? null;
        if (is_string($resolver) && $resolver !== '') {
            try {
                $instance = Container::getInstance()->make($resolver);
                return self::normaliseCountry(is_callable($instance) ? $instance($request) : null);
            } catch (\Throwable $e) {
                // A broken resolver must not break the chat: unknown counts as restricted
                error_log('Yuzu: the geo resolver failed: ' . get_class($e) . ': ' . $e->getMessage());
                return null;
            }
        }
        $header = $geo['header'] ?? null;
        if (is_string($header) && trim($header) !== '') {
            $name = trim($header);
            if (str_starts_with(strtoupper($name), 'HTTP_')) {
                $name = str_replace('_', '-', substr($name, 5)); // HTTP_CF_IPCOUNTRY style
            }
            return self::normaliseCountry($request->headers->get($name));
        }
        return null;
    }

    /** @param array{header?: ?string, resolver?: ?string}|null $geo whether a host country source is configured */
    public static function geoConfigured(?array $geo = null): bool
    {
        $geo ??= self::geoConfig();
        foreach (['resolver', 'header'] as $key) {
            if (is_string($geo[$key] ?? null) && trim($geo[$key]) !== '') {
                return true;
            }
        }
        return false;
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

    /** @return array{header?: ?string, resolver?: ?string} */
    private static function geoConfig(): array
    {
        $app = Container::getInstance();
        return $app->bound('config') ? (array) $app->make('config')->get('yuzu.geo', []) : [];
    }

    public static function response(Response $response): SymfonyResponse
    {
        $out = new SymfonyResponse($response->body, $response->status);
        foreach ($response->headers as $name => $value) {
            $out->headers->set($name, $value);
        }
        return $out;
    }
}
