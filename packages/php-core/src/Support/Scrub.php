<?php

declare(strict_types=1);

namespace Yuzu\Support;

/**
 * Removes secrets from provider error text before it is logged, stored or shown.
 * Every adapter and the model lister pass provider text through here.
 */
final class Scrub
{
    /** Key-shaped tokens, removed even when the exact secret isn't known. Longest prefixes first. */
    private const PATTERNS = [
        '/sk-ant-[A-Za-z0-9_\-]{12,}/',
        '/sk-[A-Za-z0-9_\-]{12,}/',
        '/gsk_[A-Za-z0-9]{12,}/',
        '/xai-[A-Za-z0-9]{12,}/',
        '/hf_[A-Za-z0-9]{12,}/',
        '/AIza[0-9A-Za-z_\-]{30,}/',
        '/Bearer\s+\S+/i',
    ];

    /** Secrets shorter than this are not replaced verbatim (it would blank out ordinary text); key shapes still are. */
    private const MIN_SECRET = 4;

    public const MAX = 255;

    /**
     * @param list<string> $secrets every credential value of the provider (key, account, …)
     */
    public static function secrets(string $text, array $secrets = []): string
    {
        $values = [];
        foreach ($secrets as $secret) {
            if (!is_string($secret)) {
                continue;
            }
            $secret = trim($secret);
            if (strlen($secret) < self::MIN_SECRET) {
                continue;
            }
            $values[] = $secret;
            $values[] = rawurlencode($secret);
            $values[] = urlencode($secret);
            $values[] = substr((string) json_encode($secret, JSON_UNESCAPED_UNICODE), 1, -1);
        }
        $values = array_values(array_unique(array_filter($values, static fn (string $v): bool => $v !== '')));
        // Longest first, so a secret that contains another is removed whole
        usort($values, static fn (string $a, string $b): int => strlen($b) <=> strlen($a));
        if ($values !== []) {
            $text = str_replace($values, '[key]', $text);
        }
        $text = (string) preg_replace(self::PATTERNS, '[key]', $text);
        return mb_substr($text, 0, self::MAX);
    }
}
