<?php

declare(strict_types=1);

namespace Yuzu\Config;

use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

/**
 * Yuzu's settings, in layers (later wins):
 *   1. built-in defaults (Defaults::all())
 *   2. what the owner saved in the admin panel (settings table)
 *   3. what the host passes in code ("config" option): these paths are locked
 *      in the panel, so a value saved there earlier never overrides them
 * API keys follow their own order: environment variable, then host "keys" option,
 * then the encrypted value saved in the admin panel.
 */
final class Settings
{
    /** The AI modes (spec/v0.2.md 2.1); any other stored value reads as free_only. */
    public const AI_MODES = ['free_only', 'free_first', 'paid_first', 'paid_only'];

    /** @var array<string, mixed> */
    private array $values;
    /** @var array<string, mixed> */
    private readonly array $hostConfig;

    /**
     * @param array<string, mixed> $hostConfig
     * @param array<string, array<string, string>> $hostKeys provider => ['key' => ..., 'account' => ...]
     */
    public function __construct(
        private readonly Store $store,
        private readonly Crypto $crypto,
        array $hostConfig = [],
        private readonly array $hostKeys = [],
    ) {
        $this->hostConfig = $hostConfig;
        $values = self::merge(Defaults::all(), $hostConfig);
        foreach ($store->settings() as $name => $row) {
            if ($row['encrypted'] || self::reserved($name) || $this->hostSets($name)) {
                continue;
            }
            $decoded = json_decode($row['value'], true);
            if (json_last_error() === JSON_ERROR_NONE) {
                self::setPath($values, $name, $decoded, true);
            }
        }
        $this->values = $values;
    }

    public function get(string $path, mixed $default = null): mixed
    {
        $node = $this->values;
        foreach (explode('.', $path) as $part) {
            if (!is_array($node) || !array_key_exists($part, $node)) {
                return $default;
            }
            $node = $node[$part];
        }
        return $node;
    }

    public function int(string $path, int $default = 0): int
    {
        return (int) $this->get($path, $default);
    }

    /** Accepts true/false, 1/0 and "true"/"false"/"yes"/"no"/"on"/"off"; anything else gives $default. */
    public function bool(string $path, bool $default = false): bool
    {
        $value = $this->get($path, $default);
        if (is_bool($value)) {
            return $value;
        }
        $parsed = filter_var($value, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
        return $parsed ?? $default;
    }

    /** True only for a real boolean true: used for switches that cost money (allow_paid). */
    public function strictTrue(string $path): bool
    {
        return $this->get($path) === true;
    }

    /** @return array<string, mixed> */
    public function all(): array
    {
        return $this->values;
    }

    /** Saves a non-secret setting (admin panel). Value is stored as JSON. */
    public function save(string $path, mixed $value): void
    {
        if (self::reserved($path)) {
            throw new \InvalidArgumentException('Yuzu: API keys and secrets are not plain settings');
        }
        $this->store->saveSetting($path, (string) json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        if (!$this->hostSets($path)) {
            self::setPath($this->values, $path, $value, true);
        }
    }

    /** Saves one credential (e.g. provider "groq", field "key"), encrypted. Empty value removes it. */
    public function saveKey(string $provider, string $field, string $value): void
    {
        $name = 'keys.' . $provider . '.' . $field;
        $value = trim($value);
        if ($value === '') {
            $this->store->deleteSetting($name);
            return;
        }
        $this->store->saveSetting($name, $this->crypto->encrypt($value, $name), true);
    }

    /** What the host passed in code ("config" option); the admin panel shows these paths read-only. @return array<string, mixed> */
    public function hostConfig(): array
    {
        return $this->hostConfig;
    }

    /** True when the host config sets this dotted path. */
    public function hostSets(string $path): bool
    {
        $node = $this->hostConfig;
        foreach (explode('.', $path) as $part) {
            if (!is_array($node) || !array_key_exists($part, $node)) {
                return false;
            }
            $node = $node[$part];
        }
        return true;
    }

    /**
     * One credential and where it comes from: env, host, panel or none.
     * The value is for server-side use only: never send it to a browser.
     *
     * @return array{source: string, value: ?string}
     */
    public function credential(string $provider, string $field, ?array $stored = null): array
    {
        $env = getenv('YUZU_' . strtoupper((string) preg_replace('/[^a-z0-9]+/i', '_', $provider)) . '_' . strtoupper($field));
        if (is_string($env) && trim($env) !== '') {
            return ['source' => 'env', 'value' => trim($env)];
        }
        $host = $this->hostKeys[$provider][$field] ?? null;
        if (is_string($host) && trim($host) !== '') {
            return ['source' => 'host', 'value' => trim($host)];
        }
        $stored ??= $this->store->settings();
        $name = 'keys.' . $provider . '.' . $field;
        if (isset($stored[$name])) {
            $value = $this->crypto->decrypt($stored[$name]['value'], $name);
            if (is_string($value) && trim($value) !== '') {
                return ['source' => 'panel', 'value' => trim($value)];
            }
        }
        return ['source' => 'none', 'value' => null];
    }

    /**
     * Credentials per provider, from env > host option > admin panel.
     *
     * @param list<string>|array<string, list<string>> $providers provider names (fields key and account,
     *   as in v0.1), or provider => credential fields (Catalog::providerFields())
     * @return array<string, array<string, string>>
     */
    public function credentials(array $providers): array
    {
        $stored = $this->store->settings();
        $fieldsOf = array_is_list($providers)
            ? array_fill_keys(array_map('strval', $providers), ['key', 'account'])
            : $providers;
        $out = [];
        foreach ($fieldsOf as $provider => $fields) {
            foreach ((array) $fields as $field) {
                $field = (string) $field;
                if (preg_match('/^[a-z_]{1,20}$/', $field) !== 1) {
                    continue;
                }
                $value = $this->credential((string) $provider, $field, $stored)['value'];
                if ($value !== null) {
                    $out[(string) $provider][$field] = $value;
                }
            }
        }
        return $out;
    }

    /**
     * Legacy hard off: the host config sets `allow_paid` to anything but true, or it reads as a
     * real false from any layer (spec/v0.2.md 2.1). `allow_paid: true` does nothing on its own.
     */
    public function paidLocked(): bool
    {
        if ($this->hostSets('allow_paid') && $this->get('allow_paid') !== true) {
            return true;
        }
        return $this->get('allow_paid') === false;
    }

    /**
     * The effective AI mode: `ai.mode` when it is a known mode, else free_only; always free_only
     * while paidLocked(). Whether paid calls may actually run is BudgetGate::paidAllowed()'s call.
     */
    public function aiMode(): string
    {
        $mode = $this->get('ai.mode', 'free_only');
        if ($this->paidLocked() || !is_string($mode) || !in_array($mode, self::AI_MODES, true)) {
            return 'free_only';
        }
        return $mode;
    }

    /** Names kept out of the settings tree: API keys (keys.*) and admin secrets (secret.*). */
    private static function reserved(string $name): bool
    {
        return str_starts_with($name, 'keys.') || str_starts_with($name, 'secret.') || $name === 'keys' || $name === 'secret';
    }

    /**
     * @param array<string, mixed> $base
     * @param array<string, mixed> $over
     * @return array<string, mixed>
     */
    public static function merge(array $base, array $over): array
    {
        foreach ($over as $k => $v) {
            if (is_array($v) && isset($base[$k]) && is_array($base[$k]) && !array_is_list($v) && !array_is_list($base[$k])) {
                $base[$k] = self::merge($base[$k], $v);
            } else {
                $base[$k] = $v;
            }
        }
        return $base;
    }

    /**
     * Sets a dotted path. With $merge, an associative array is merged into what is
     * already there, so saving one group (e.g. "limits") keeps the defaults it doesn't mention.
     *
     * @param array<string, mixed> $values
     */
    private static function setPath(array &$values, string $path, mixed $value, bool $merge = false): void
    {
        $node = &$values;
        foreach (explode('.', $path) as $part) {
            if (!isset($node[$part]) || !is_array($node[$part])) {
                $node[$part] = [];
            }
            $node = &$node[$part];
        }
        if ($merge && is_array($value) && is_array($node) && $value !== [] && !array_is_list($value) && ($node === [] || !array_is_list($node))) {
            $node = self::merge($node, $value);
        } else {
            $node = $value;
        }
    }
}
