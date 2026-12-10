<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Config\Settings;
use Yuzu\Http\Request;

/**
 * Geo-aware routing for free tiers that may not be used everywhere (spec/v0.2.md section 4).
 * Gemini's free plan is tried only when the visitor's country is known and not restricted.
 * The country comes from trusted sources only, is used for that one decision and is never
 * stored or sent to a provider.
 */
final class Geo
{
    /**
     * ISO 3166-1 alpha-2 codes (plus "EU" and "UK", seen in some headers) where a restricted free
     * tier is never used. Must equal the expansion of Catalog::REGION_GROUPS (tested).
     */
    public const RESTRICTED = [
        // EU (27)
        'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
        'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
        // EU outermost regions with their own codes
        'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'AX',
        // EEA outside the EU
        'IS', 'LI', 'NO',
        // "EU" as some services send it
        'EU',
        // United Kingdom, the Crown dependencies and Gibraltar
        'GB', 'UK', 'GG', 'JE', 'IM', 'GI',
        // Switzerland
        'CH',
    ];

    /** Codes that mean "no idea": Cloudflare's XX (no data) and T1 (Tor), and ZZ. */
    private const UNKNOWN = ['XX', 'T1', 'ZZ'];

    /** 'ae' → 'AE'; XX, T1, ZZ, empty or anything not two letters → null (unknown); 'EU' is kept. */
    public static function normalise(?string $code): ?string
    {
        if ($code === null) {
            return null;
        }
        $code = strtoupper(trim($code));
        if (in_array($code, self::UNKNOWN, true) || preg_match('/^[A-Z]{2}$/', $code) !== 1) {
            return null;
        }
        return $code;
    }

    /** True only when the country is known and not restricted. Unknown counts as restricted. */
    public static function freeTierAllowed(?string $country): bool
    {
        $country = self::normalise($country);
        return $country !== null && !in_array($country, self::RESTRICTED, true);
    }

    /**
     * Where the country comes from, in order: the request (set by the host), the host's `country`
     * option, then Cloudflare's header only when geo.trust_cloudflare is on. A host source that
     * gives null stops the search (the host said "unknown"); Request::$country === null means "not
     * set", so the search moves on.
     *
     * @param ?callable(Request): ?string $hostResolver the core `country` option
     * @return array{country: ?string, source: 'host'|'cloudflare'|'none'}
     */
    public static function resolve(Request $request, Settings $settings, ?callable $hostResolver): array
    {
        if ($request->country !== null) {
            return ['country' => self::normalise($request->country), 'source' => 'host'];
        }
        if ($hostResolver !== null) {
            try {
                $value = $hostResolver($request);
            } catch (\Throwable $e) {
                // A broken resolver means "unknown", never a broken chat
                // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
                error_log('Yuzu: the country resolver failed (' . get_class($e) . ')');
                $value = null;
            }
            return ['country' => is_string($value) ? self::normalise($value) : null, 'source' => 'host'];
        }
        if ($settings->strictTrue('geo.trust_cloudflare')) {
            return ['country' => self::normalise($request->header('cf-ipcountry')), 'source' => 'cloudflare'];
        }
        return ['country' => null, 'source' => 'none'];
    }

    /**
     * Where the country would come from, without a request (for the admin overview).
     *
     * @return 'host'|'cloudflare'|'none'
     */
    public static function source(Settings $settings, ?callable $hostResolver): string
    {
        if ($hostResolver !== null) {
            return 'host';
        }
        return $settings->strictTrue('geo.trust_cloudflare') ? 'cloudflare' : 'none';
    }
}
