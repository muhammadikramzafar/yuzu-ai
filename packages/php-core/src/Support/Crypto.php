<?php

declare(strict_types=1);

namespace Yuzu\Support;

use InvalidArgumentException;
use RuntimeException;

/**
 * Encrypts stored secrets (API keys) with AES-256-GCM and hashes visitor IPs,
 * both keyed from the install's secret. Lose the secret and stored keys must be
 * entered again; nothing else is affected.
 */
final class Crypto
{
    private const PREFIX = 'v1:';

    /** 32 letters and digits that can't be mistaken for each other (no 0/O or 1/I). */
    private const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    public function __construct(private readonly string $secret)
    {
        if (strlen($secret) < 32) {
            throw new InvalidArgumentException('Yuzu: the secret must be at least 32 characters (use Crypto::generateSecret())');
        }
    }

    public static function generateSecret(): string
    {
        return bin2hex(random_bytes(32));
    }

    /** $context (e.g. the setting name) is authenticated: the value only decrypts under the same context. */
    public function encrypt(string $plain, string $context = ''): string
    {
        $iv = random_bytes(12);
        $tag = '';
        $cipher = openssl_encrypt($plain, 'aes-256-gcm', $this->key('yuzu-settings'), OPENSSL_RAW_DATA, $iv, $tag, $context, 16);
        if ($cipher === false) {
            throw new RuntimeException('Yuzu: encryption failed');
        }
        return self::PREFIX . base64_encode($iv . $tag . $cipher);
    }

    /** Returns null if the value was not encrypted with this secret or was changed. */
    public function decrypt(string $stored, string $context = ''): ?string
    {
        if (!str_starts_with($stored, self::PREFIX)) {
            return null;
        }
        $raw = base64_decode(substr($stored, strlen(self::PREFIX)), true);
        if ($raw === false || strlen($raw) < 29) {
            return null;
        }
        $plain = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', $this->key('yuzu-settings'), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16), $context);
        return $plain === false ? null : $plain;
    }

    /**
     * Blind index for exact search of encrypted values (lead phone/email): a keyed hash with
     * its own derived key, so equal inputs match without storing them in plain text.
     */
    public function blindIndex(string $field, string $normalised): string
    {
        return hash_hmac('sha256', $normalised, $this->key('yuzu-blind:' . $field));
    }

    /**
     * The webhook signing key derived from the secret: the fallback for installs that never
     * generated their own. Use Yuzu\Leads\WebhookKey for the key actually in use (it can be
     * regenerated on its own, without changing the install secret).
     */
    public function webhookKey(): string
    {
        return bin2hex($this->key('yuzu-webhook'));
    }

    /**
     * Keyed hash of a visitor IP:enough for rate limits, not reversible without the secret.
     * IPv6 addresses are grouped by their /64 network, since one visitor usually controls a whole /64.
     * An IPv4-mapped address (::ffff:a.b.c.d) counts as the IPv4 address a.b.c.d, as in the Node core.
     */
    public function hashIp(string $ip): string
    {
        $packed = @inet_pton(trim($ip));
        if ($packed !== false && strlen($packed) === 16) {
            $ip = str_starts_with($packed, str_repeat("\0", 10) . "\xff\xff")
                ? implode('.', array_map('ord', str_split(substr($packed, 12))))
                : bin2hex(substr($packed, 0, 8)) . '::/64';
        }
        return hash_hmac('sha256', $ip, $this->key('yuzu-ip'));
    }

    /** Keyed hash for $purpose (sessions, CSRF tokens); compare results with hash_equals(). */
    public function hmac(string $purpose, string $data): string
    {
        return hash_hmac('sha256', $data, $this->key('yuzu-hmac:' . $purpose));
    }

    /**
     * The one-time setup code for the admin panel, derived from the secret, so only someone
     * who can read the server's files or console can claim the panel. Shown as XXXX-XXXX-XXXX.
     */
    public function setupCode(): string
    {
        $raw = hash_hmac('sha256', 'admin-setup', $this->key('yuzu-setup'), true);
        $code = '';
        for ($i = 0; $i < 12; $i++) {
            $code .= self::CODE_ALPHABET[ord($raw[$i]) % 32]; // 256 is a multiple of 32: no bias
        }
        return implode('-', str_split($code, 4));
    }

    /** True when $input is the setup code; dashes, spaces and case are ignored. */
    public function setupCodeMatches(string $input): bool
    {
        $clean = strtoupper((string) preg_replace('/[\s\-]+/', '', $input));
        return hash_equals(str_replace('-', '', $this->setupCode()), $clean);
    }

    private function key(string $purpose): string
    {
        return hash_hkdf('sha256', $this->secret, 32, $purpose);
    }

    /** "…wxyz" style display: only the last 4 characters, and none of a short key. */
    public static function mask(string $key): string
    {
        $len = strlen($key);
        if ($len <= 12) {
            return str_repeat('•', min($len, 8));
        }
        return '…' . substr($key, -4);
    }
}
