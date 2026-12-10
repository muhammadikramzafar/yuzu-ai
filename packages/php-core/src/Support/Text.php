<?php

declare(strict_types=1);

namespace Yuzu\Support;

final class Text
{
    /** Visitor input: remove control characters (keep newlines and tabs), trim. */
    public static function clean(string $s): string
    {
        $s = (string) preg_replace('/[^\P{C}\n\t]+/u', '', $s);
        return trim($s);
    }

    /** "/path" up to 250 chars without spaces, "?" or "#"; anything else is rejected. */
    public static function validPage(?string $page): ?string
    {
        if ($page === null || $page === '') {
            return null;
        }
        return preg_match('~^/[^\s?#]{0,250}$~u', $page) ? $page : null;
    }

    public static function isArabic(string $s): bool
    {
        return (bool) preg_match('/\p{Arabic}/u', $s);
    }

    /** Reply language for system messages: the message's script wins over the UI hint. */
    public static function lang(string $message, ?string $hint = null): string
    {
        if (self::isArabic($message)) {
            return 'ar';
        }
        if ($message === '' && in_array($hint, ['en', 'ar'], true)) {
            return $hint;
        }
        return 'en';
    }

    /** Removes the [[no-info]] marker; returns [clean text, whether it was there]. */
    public static function stripNoInfo(string $reply): array
    {
        $found = str_contains($reply, '[[no-info]]');
        return [trim(str_replace('[[no-info]]', '', $reply)), $found];
    }

    /** Removes the [[lead]] marker (the visitor wants to be contacted); returns [clean text, whether it was there]. */
    public static function stripLead(string $reply): array
    {
        $found = str_contains($reply, '[[lead]]');
        return [trim((string) preg_replace("/[ \t]*\[\[lead\]\][ \t]*/", '', $reply)), $found];
    }

    /** Scheme + host (+ port) of a URL, lower-case, or null. */
    public static function origin(string $url): ?string
    {
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url(trim($url));
        if (!is_array($p) || empty($p['scheme']) || empty($p['host']) || !in_array(strtolower($p['scheme']), ['http', 'https'], true)) {
            return null;
        }
        $scheme = strtolower($p['scheme']);
        $origin = $scheme . '://' . strtolower($p['host']);
        $port = isset($p['port']) ? (int) $p['port'] : null;
        // Browsers leave out the default port, so https://x.com:443 must equal https://x.com
        if ($port !== null && !($scheme === 'https' && $port === 443) && !($scheme === 'http' && $port === 80)) {
            $origin .= ':' . $port;
        }
        return $origin;
    }
}
