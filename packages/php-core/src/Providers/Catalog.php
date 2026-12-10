<?php

declare(strict_types=1);

namespace Yuzu\Providers;

use RuntimeException;
use Throwable;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Price;
use Yuzu\Http\PinnableTransport;
use Yuzu\Http\Transport;

/**
 * The provider list from providers.json (a copy of spec/providers.json), and the free-only
 * guard: a model is only classed free when the catalog lists it as free on a provider and plan
 * that allow it. Everything else is paid (called only under a budget hold) or refused.
 */
final class Catalog
{
    public const BILLING = ['free', 'paid', 'plan', 'mixed'];
    public const TYPES = ['openai', 'anthropic'];

    /** Model ids accepted in a chain, from provider lists and in requests. */
    public const MODEL_ID = '/^[A-Za-z0-9._:\/@\-]{1,120}$/';

    /** Highest price (USD per 1M tokens) accepted from the owner or a provider list. */
    public const MAX_PRICE = 1000.0;

    /**
     * Region names used in providers.json "restricted_regions", as ISO 3166-1 alpha-2 codes
     * (spec v0.2, 4.1). Two-letter entries in the file are used as they are.
     */
    public const REGION_GROUPS = [
        'EEA' => [
            'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
            'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
            'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'AX',
            'IS', 'LI', 'NO',
            'EU',
        ],
        'UK' => ['GB', 'UK', 'GG', 'JE', 'IM', 'GI'],
        'CH' => ['CH'],
    ];

    /** @var array<string, mixed> */
    private array $data;

    public function __construct(?string $file = null)
    {
        $file ??= dirname(__DIR__, 2) . '/resources/providers.json';
        $json = is_file($file) ? json_decode((string) file_get_contents($file), true) : null;
        if (!is_array($json) || !isset($json['providers']) || !is_array($json['providers'])) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- exception messages are never echoed to visitors (the API returns generic errors)
            throw new RuntimeException('Yuzu: providers.json is missing or invalid: ' . $file);
        }
        $this->data = $json;
    }

    /** @return array<string, array<string, mixed>> */
    public function providers(): array
    {
        return $this->data['providers'];
    }

    /** @return array<string, mixed>|null */
    public function provider(string $name): ?array
    {
        $p = $this->data['providers'][$name] ?? null;
        return is_array($p) ? $p : null;
    }

    /** @return array<string, mixed>|null */
    public function model(string $provider, string $model): ?array
    {
        foreach ($this->provider($provider)['models'] ?? [] as $m) {
            if (is_array($m) && ($m['id'] ?? null) === $model) {
                return $m;
            }
        }
        return null;
    }

    /** @return list<array{provider: string, model: string}> */
    public function defaultChain(): array
    {
        return $this->data['default_chain'] ?? [];
    }

    /** When the catalog prices were checked, e.g. "2026-12-08" (null in a v1 file). */
    public function pricesChecked(): ?string
    {
        $v = $this->data['prices_checked'] ?? null;
        return is_string($v) ? $v : null;
    }

    public function pricesNote(): string
    {
        return (string) ($this->data['prices_note'] ?? '');
    }

    /** Billing class of a provider (default: free when "free" is true, else paid); null for an unknown provider. */
    public function billing(string $provider): ?string
    {
        $p = $this->provider($provider);
        if ($p === null) {
            return null;
        }
        $billing = $p['billing'] ?? (!empty($p['free']) ? 'free' : 'paid');
        // An unknown class can never mean free
        return in_array($billing, self::BILLING, true) ? $billing : 'paid';
    }

    /**
     * Credential fields per provider, for Settings::credentials().
     *
     * @return array<string, list<string>>
     */
    public function providerFields(): array
    {
        $out = [];
        foreach ($this->providers() as $name => $p) {
            $out[(string) $name] = array_values(array_map('strval', (array) ($p['credentials'] ?? ['key'])));
        }
        return $out;
    }

    /** @return list<string> credential fields that may stay empty */
    public function optionalFields(string $provider): array
    {
        return array_values(array_map('strval', (array) ($this->provider($provider)['optional_credentials'] ?? [])));
    }

    /**
     * True when every required credential field has a value ("set up", spec v0.2 1.2).
     *
     * @param array<string, string> $credentials field => value for this provider
     */
    public function isSetUp(string $provider, array $credentials): bool
    {
        $p = $this->provider($provider);
        if ($p === null) {
            return false;
        }
        $optional = $this->optionalFields($provider);
        foreach ((array) ($p['credentials'] ?? ['key']) as $field) {
            if (!in_array($field, $optional, true) && trim((string) ($credentials[$field] ?? '')) === '') {
                return false;
            }
        }
        return true;
    }

    /**
     * Two-letter codes where this provider's free plan may not be used (expanded from
     * "restricted_regions"); empty for none.
     *
     * @return list<string>
     */
    public function restrictedRegions(string $provider): array
    {
        $codes = [];
        foreach ((array) ($this->provider($provider)['restricted_regions'] ?? []) as $region) {
            $region = strtoupper(trim((string) $region));
            foreach (self::REGION_GROUPS[$region] ?? (preg_match('/^[A-Z]{2}$/', $region) === 1 ? [$region] : []) as $code) {
                $codes[$code] = true;
            }
        }
        return array_keys($codes);
    }

    /**
     * The v0.1 free-only guard. True when this provider + model is known to be free.
     *
     * @param array<string, mixed>|null $extra request extras; null = the catalog's own
     */
    public function isFree(string $provider, string $model, ?array $extra = null): bool
    {
        $p = $this->provider($provider);
        $m = $this->model($provider, $model);
        if ($p === null || empty($p['free']) || $this->billing($provider) === 'paid') {
            return false;
        }
        $extra ??= $m['extra'] ?? [];

        if (($p['free_rule'] ?? null) === 'openrouter') {
            // A ':free' model, every fallback model ':free', and a max price of 0,
            // so not even an OpenRouter routing change can bill the account.
            if (!str_ends_with($model, ':free')) {
                return false;
            }
            foreach ((array) ($extra['models'] ?? []) as $fallback) {
                if (!is_string($fallback) || !str_ends_with($fallback, ':free')) {
                    return false;
                }
            }
            // Routing must stay on the listed models, and every price cap must be present and exactly 0
            if (($extra['provider']['allow_fallbacks'] ?? null) !== false) {
                return false;
            }
            $price = $extra['provider']['max_price'] ?? null;
            if (!is_array($price) || !array_key_exists('prompt', $price) || !array_key_exists('completion', $price)) {
                return false;
            }
            foreach ($price as $cap) {
                if (!is_int($cap) && !is_float($cap) || $cap != 0) {
                    return false;
                }
            }
            return true;
        }

        return $m !== null && ($m['free'] ?? null) === true;
    }

    /**
     * 'free' | 'paid' | 'refused' for this slot under the owner's plans (spec v0.2, 1.4).
     *
     * @param array<string, string> $plans provider => 'free'|'paid' (ai.plans); missing = free
     * @param array<string, mixed>|null $extra request extras; null = the catalog's own
     */
    public function classify(string $provider, string $model, array $plans, bool $customSelfHosted = false, ?array $extra = null): string
    {
        $billing = $this->billing($provider);
        if ($billing === null) {
            return 'refused';
        }
        return match ($billing) {
            'paid' => $provider === 'custom' && $customSelfHosted === true ? 'free' : 'paid',
            'plan' => ($plans[$provider] ?? 'free') === 'paid'
                ? 'paid'
                : ($this->isFree($provider, $model, $extra) ? 'free' : 'refused'),
            'mixed' => $this->isFree($provider, $model, $extra) ? 'free' : 'paid',
            default => $this->isFree($provider, $model, $extra) ? 'free' : 'refused',
        };
    }

    /**
     * Price to use for a slot, or null when none is known. Order: owner override (ai.prices,
     * 0 to 1000, 0 allowed), provider list (live), catalog. A provider-list or catalog price of
     * {0, 0} doesn't count: the next source is tried.
     *
     * @param array<string, mixed> $ownerPrices "provider:model" => {input, output}
     * @param array<string, mixed>|null $live {input, output} from the provider's model list
     */
    public function price(string $provider, string $model, array $ownerPrices, ?array $live = null): ?Price
    {
        if ($this->provider($provider) === null) {
            return null;
        }
        $owner = self::readPrice($ownerPrices[$provider . ':' . $model] ?? null);
        if ($owner !== null) {
            return new Price($owner[0], $owner[1], 'owner');
        }
        $fromList = self::readPrice($live);
        if ($fromList !== null && ($fromList[0] > 0 || $fromList[1] > 0)) {
            return new Price($fromList[0], $fromList[1], 'provider');
        }
        $catalog = self::readPrice($this->model($provider, $model)['price'] ?? null);
        if ($catalog !== null && ($catalog[0] > 0 || $catalog[1] > 0)) {
            return new Price($catalog[0], $catalog[1], 'catalog', $this->pricesChecked());
        }
        return null;
    }

    /**
     * A {input, output} price as two floats, or null unless both are finite numbers 0–1000
     * (numeric strings accepted, as provider lists send them).
     *
     * @return array{0: float, 1: float}|null
     */
    public static function readPrice(mixed $price): ?array
    {
        if (!is_array($price)) {
            return null;
        }
        $out = [];
        foreach (['input', 'output'] as $k) {
            $v = $price[$k] ?? null;
            if (is_string($v) && is_numeric(trim($v))) {
                $v = (float) trim($v);
            }
            if (!is_int($v) && !is_float($v)) {
                return null;
            }
            $v = (float) $v;
            if (!is_finite($v) || $v < 0 || $v > self::MAX_PRICE) {
                return null;
            }
            $out[] = $v;
        }
        return [$out[0], $out[1]];
    }

    /**
     * The provider's base URL with its credentials filled in, or a skip reason. The custom
     * base URL must pass the guard; without one it is refused.
     *
     * @param array<string, string> $creds
     * @return array{url: ?string, reason: ?string}
     */
    public function baseUrl(string $provider, array $creds, ?EndpointGuard $guard = null): array
    {
        $p = $this->provider($provider);
        if ($p === null) {
            return ['url' => null, 'reason' => 'unknown provider'];
        }
        $url = (string) ($p['base_url'] ?? '');
        $fields = (array) ($p['credentials'] ?? ['key']);
        if (in_array('account', $fields, true)) {
            $account = trim((string) ($creds['account'] ?? ''));
            if (!self::matches((string) ($p['account_pattern'] ?? '^[A-Za-z0-9_-]{1,64}$'), $account)) {
                return ['url' => null, 'reason' => 'account ID missing or invalid'];
            }
            $url = str_replace('{account}', $account, $url);
        }
        if (in_array('endpoint', $fields, true)) {
            $endpoint = rtrim(trim((string) ($creds['endpoint'] ?? '')), '/');
            $pattern = (string) ($p['endpoint_pattern'] ?? '');
            if ($pattern === '' || !self::matches($pattern, $endpoint)) {
                return ['url' => null, 'reason' => 'endpoint not allowed'];
            }
            $url = str_replace('{endpoint}', $endpoint, $url);
        }
        $custom = in_array('base_url', $fields, true);
        if ($custom) {
            $base = EndpointGuard::normalise((string) ($creds['base_url'] ?? ''));
            if ($guard === null || $guard->check($base) !== null) {
                return ['url' => null, 'reason' => 'endpoint not allowed'];
            }
            $url = str_replace('{base_url}', $base, $url);
        }
        if (str_contains($url, '{') || (!$custom && !str_starts_with($url, 'https://'))) {
            return ['url' => null, 'reason' => 'endpoint not allowed'];
        }
        return ['url' => $url, 'reason' => null];
    }

    /**
     * Builds every usable chain entry (free and paid), in chain order (spec v0.2, 1.4). Paid
     * entries are built even in free_only mode so the panel can show them; the Router drops them.
     *
     * @param list<array{provider: string, model: string, enabled?: bool}> $chain
     * @param array<string, array<string, string>> $credentials
     * @param array{plans?: array<string,string>, prices?: array<string, array{input: float, output: float}>,
     *   custom_self_hosted?: bool, custom_label?: string, endpoint_guard?: ?EndpointGuard,
     *   live_prices?: array<string, array{input: float, output: float}>} $options
     * @param list<string> $skipped "slot: reason"
     * @return list<ChainEntry>
     */
    public function entries(array $chain, array $credentials, Transport $transport, array $options, array &$skipped = []): array
    {
        $plans = is_array($options['plans'] ?? null) ? $options['plans'] : [];
        $prices = is_array($options['prices'] ?? null) ? $options['prices'] : [];
        $live = is_array($options['live_prices'] ?? null) ? $options['live_prices'] : [];
        $selfHosted = ($options['custom_self_hosted'] ?? false) === true;
        $guard = ($options['endpoint_guard'] ?? null) instanceof EndpointGuard ? $options['endpoint_guard'] : null;

        $list = [];
        $seen = [];
        foreach ($chain as $entry) {
            if (!is_array($entry)) {
                continue;
            }
            $name = (string) ($entry['provider'] ?? '');
            $model = (string) ($entry['model'] ?? '');
            $slot = $name . ':' . $model;
            if (isset($seen[$slot]) || (isset($entry['enabled']) && !$entry['enabled'])) {
                continue;
            }
            $seen[$slot] = true;

            $p = $this->provider($name);
            if ($p === null) {
                $skipped[] = "$slot: unknown provider";
                continue;
            }
            $type = (string) ($p['type'] ?? 'openai');
            if (!in_array($type, self::TYPES, true)) {
                $skipped[] = "$slot: unsupported provider type";
                continue;
            }
            if (preg_match(self::MODEL_ID, $model) !== 1) {
                $skipped[] = "$slot: invalid model id";
                continue;
            }

            $creds = [];
            foreach ((array) ($credentials[$name] ?? []) as $field => $value) {
                $creds[(string) $field] = trim((string) $value);
            }
            $fields = (array) ($p['credentials'] ?? ['key']);
            $key = $creds['key'] ?? '';
            if (($key === '' && !in_array('key', $this->optionalFields($name), true))
                || (in_array('base_url', $fields, true) && ($creds['base_url'] ?? '') === '')) {
                continue; // not set up: not an error
            }

            $base = $this->baseUrl($name, $creds, $guard);
            if ($base['url'] === null) {
                $skipped[] = "$slot: " . $base['reason'];
                continue;
            }
            $sendOptions = null;
            if (in_array('base_url', $fields, true)) {
                // Custom endpoint: every request is pinned to the checked addresses, or not made
                if ($guard === null || !$transport instanceof PinnableTransport) {
                    $skipped[] = "$slot: endpoint not allowed";
                    continue;
                }
                try {
                    $sendOptions = $guard->pin($base['url']);
                } catch (Throwable) {
                    $skipped[] = "$slot: endpoint not allowed";
                    continue;
                }
            }

            $m = $this->model($name, $model);
            $extra = is_array($m['extra'] ?? null) ? $m['extra'] : [];
            $billing = $this->classify($name, $model, $plans, $selfHosted, $extra);
            if ($billing === 'refused') {
                $skipped[] = "$slot: not known to be free (free plan)";
                continue;
            }

            $price = null;
            if ($billing === 'paid') {
                $price = $this->price($name, $model, $prices, is_array($live[$slot] ?? null) ? $live[$slot] : null);
                if ($price === null) {
                    $skipped[] = "$slot: no price set";
                    continue;
                }
                if (($p['free_rule'] ?? null) === 'openrouter') {
                    $extra = self::capOpenRouter($extra, $price);
                }
            }

            $regions = $billing === 'free' ? $this->restrictedRegions($name) : [];
            $omit = array_values(array_intersect(array_map('strval', (array) ($m['omit_params'] ?? [])), ['temperature']));
            $secrets = array_values(array_filter($creds, static fn (string $v): bool => $v !== ''));
            $provider = $this->adapter($name, $p, $type, $base['url'], $key, $model, $transport, $extra, $omit, $billing, $sendOptions, $secrets);

            $providerLabel = $name === 'custom' && is_string($options['custom_label'] ?? null) && trim($options['custom_label']) !== ''
                ? trim($options['custom_label'])
                : (string) ($p['label'] ?? $name);
            $list[] = new ChainEntry($provider, $billing, $price, $regions, $providerLabel . ' · ' . (string) ($m['label'] ?? $model));
        }
        return $list;
    }

    /**
     * v0.1 compatibility: entries() (all plans free, no owner prices, no custom endpoint) mapped
     * to providers, free entries only when $allowPaid is false. Entries with a regional
     * restriction are left out: a bare Provider can't carry it, so only entries() with the
     * Router's geo check may use them.
     *
     * @param list<array{provider: string, model: string, enabled?: bool}> $chain
     * @param array<string, array<string, string>> $credentials
     * @param list<string> $skipped filled with "slot: reason" for each entry not used
     * @return list<Provider>
     */
    public function build(array $chain, array $credentials, Transport $transport, bool $allowPaid, array &$skipped = []): array
    {
        $list = [];
        foreach ($this->entries($chain, $credentials, $transport, [], $skipped) as $entry) {
            if ($entry->restrictedRegions !== []) {
                $skipped[] = $entry->slot() . ': region-restricted free tier, needs geo routing';
                continue;
            }
            if ($entry->billing !== 'free' && !$allowPaid) {
                $skipped[] = $entry->slot() . ': not known to be free (paid AI is off)';
                continue;
            }
            $list[] = $entry->provider;
        }
        return $list;
    }

    /** v0.1 compatibility. */
    public function allowed(string $provider, string $model, bool $allowPaid, ?array $extra = null): bool
    {
        if ($allowPaid) {
            return $this->provider($provider) !== null;
        }
        return $this->isFree($provider, $model, $extra);
    }

    /**
     * OpenRouter paid entries: cap routing at the estimated price (USD per 1M tokens), so a
     * routing change can't bill above it. A cap already in the model's extra wins only if lower.
     *
     * @param array<string, mixed> $extra
     * @return array<string, mixed>
     */
    private static function capOpenRouter(array $extra, Price $price): array
    {
        $provider = is_array($extra['provider'] ?? null) ? $extra['provider'] : [];
        $existing = is_array($provider['max_price'] ?? null) ? $provider['max_price'] : [];
        $cap = ['prompt' => $price->input, 'completion' => $price->output];
        foreach ($cap as $k => $v) {
            $old = $existing[$k] ?? null;
            if ((is_int($old) || is_float($old)) && $old >= 0 && $old < $v) {
                $cap[$k] = $old;
            }
        }
        $provider['max_price'] = array_merge($existing, $cap);
        $extra['provider'] = $provider;
        return $extra;
    }

    /**
     * @param array<string, mixed> $p
     * @param array<string, mixed> $extra
     * @param list<string> $omit
     * @param array<string, mixed>|null $sendOptions
     * @param list<string> $secrets
     */
    private function adapter(string $name, array $p, string $type, string $baseUrl, string $key, string $model, Transport $transport,
        array $extra, array $omit, string $billing, ?array $sendOptions, array $secrets): Provider
    {
        $headers = array_map('strval', (array) ($p['headers'] ?? []));
        $maxTokens = (string) ($p['max_tokens_param'] ?? 'max_tokens');
        if ($type === 'anthropic') {
            return new AnthropicMessages($name, $baseUrl, $key, $model, $transport, $extra, $maxTokens, $headers, $omit, $secrets);
        }
        $auth = (string) ($p['auth'] ?? 'bearer');
        if (!in_array($auth, OpenAiCompatible::AUTH_MODES, true)) {
            $auth = 'bearer';
        }
        return new OpenAiCompatible($name, $baseUrl, $key, $model, $transport, $extra, $maxTokens, $headers, $auth, $omit, $billing, $sendOptions, $secrets);
    }

    private static function matches(string $pattern, string $value): bool
    {
        return $value !== '' && @preg_match('/' . str_replace('/', '\/', $pattern) . '/', $value) === 1;
    }
}
