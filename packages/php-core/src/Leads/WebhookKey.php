<?php

declare(strict_types=1);

namespace Yuzu\Leads;

use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

/**
 * The key that signs lead webhooks (X-Yuzu-Signature). A random key stored encrypted in the
 * settings table ("secret.webhook_key", out of the settings tree), so the owner can rotate it on
 * its own. Installs that never regenerated it keep using the key derived from the install
 * secret (Crypto::webhookKey()), so existing receivers don't break.
 */
final class WebhookKey
{
    public const SETTING = 'secret.webhook_key';

    public function __construct(private readonly Store $store, private readonly Crypto $crypto)
    {
    }

    /** The current key (64 hex characters). */
    public function get(): string
    {
        $stored = $this->store->setting(self::SETTING);
        if ($stored !== null && $stored !== '') {
            $plain = $this->crypto->decrypt($stored, self::SETTING);
            if (is_string($plain) && preg_match('/^[a-f0-9]{64}$/', $plain)) {
                return $plain;
            }
        }
        return $this->crypto->webhookKey();
    }

    /** "stored" once regenerated, else "derived" (from the install secret). */
    public function source(): string
    {
        $stored = $this->store->setting(self::SETTING);
        return $stored !== null && $stored !== '' && $this->crypto->decrypt($stored, self::SETTING) !== null ? 'stored' : 'derived';
    }

    /** Replaces the key with a new random one and returns it; the old key stops working at once. */
    public function regenerate(): string
    {
        $key = bin2hex(random_bytes(32));
        $this->store->saveSetting(self::SETTING, $this->crypto->encrypt($key, self::SETTING), true);
        return $key;
    }
}
