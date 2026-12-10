<?php

declare(strict_types=1);

namespace Yuzu\Providers;

use Throwable;
use Yuzu\Http\PinnableTransport;
use Yuzu\Http\Transport;
use Yuzu\Store\Store;
use Yuzu\Support\Scrub;

/**
 * Loads and normalises a provider's model list (spec v0.2, 1.6). A successful list also
 * proves the key works, which is how paid providers are tested: a free GET, never a completion.
 * Nothing from the provider's body is returned except ids, labels and validated prices.
 */
final class ModelLister
{
    public const TIMEOUT = 10;
    public const MAX_BYTES = 2_000_000;
    public const MAX_ITEMS = 300;
    public const CACHE_SECONDS = 86_400;
    public const FORMATS = ['openai', 'anthropic', 'openrouter', 'cloudflare', 'cohere', 'huggingface'];

    /** Model ids that are not chat models. */
    private const NOT_CHAT = '/(embed|whisper|tts|dall-e|image|audio|moderation|realtime|transcri|guard|rerank|vision-only)/i';

    public function __construct(
        private readonly Catalog $catalog,
        private readonly Transport $transport,
        private readonly Store $store,
        private readonly EndpointGuard $guard,
    ) {
    }

    /**
     * @param array<string, string> $credentials this provider's fields (key, account, endpoint, base_url)
     * @return array{ok: bool, source: 'provider'|'catalog', status: string,
     *   items: list<array{id: string, label: string, price: ?array{input: float, output: float}, price_source: ?string}>,
     *   fetched_at: ?string}
     *   status: ok, or why the provider list wasn't used: no_key, no_list, endpoint, unknown_provider,
     *   auth, not_found, rate_limited, billing, server_error, bad_request, timeout, network, malformed
     */
    public function list(string $provider, array $credentials, bool $refresh = false): array
    {
        $p = $this->catalog->provider($provider);
        if ($p === null) {
            return ['ok' => false, 'source' => 'catalog', 'status' => 'unknown_provider', 'items' => [], 'fetched_at' => null];
        }
        $creds = [];
        foreach ($credentials as $field => $value) {
            $creds[(string) $field] = trim((string) $value);
        }
        $fallback = fn (string $status): array => [
            'ok' => false, 'source' => 'catalog', 'status' => $status, 'items' => $this->catalogItems($provider), 'fetched_at' => null,
        ];

        $endpoint = $p['models_endpoint'] ?? null;
        $keyCheck = $p['key_check_endpoint'] ?? null;
        if ((!is_string($endpoint) || $endpoint === '') && (!is_string($keyCheck) || $keyCheck === '')) {
            return $fallback('no_list');
        }
        if (!$this->catalog->isSetUp($provider, $creds)) {
            return $fallback('no_key');
        }

        $cacheKey = $this->cacheKey($provider, $creds);
        $listable = is_string($endpoint) && $endpoint !== '';
        if ($listable && !$refresh) {
            $cached = $this->cached($cacheKey);
            if ($cached !== null) {
                return ['ok' => true, 'source' => 'provider', 'status' => 'ok', 'items' => $cached['items'], 'fetched_at' => $cached['fetched_at']];
            }
        }

        $base = $this->catalog->baseUrl($provider, $creds, $this->guard);
        if ($base['url'] === null) {
            return $fallback('endpoint');
        }
        $path = $listable ? $endpoint : (string) $keyCheck;
        $url = str_starts_with($path, 'https://')
            ? str_replace('{account}', rawurlencode($creds['account'] ?? ''), $path)
            : rtrim($base['url'], '/') . '/' . ltrim($path, '/');
        if (str_contains($url, '{')) {
            return $fallback('endpoint');
        }

        $headers = array_merge(
            array_map('strval', (array) ($p['headers'] ?? [])),
            ['Accept' => 'application/json'],
            OpenAiCompatible::authHeaders((string) ($p['auth'] ?? 'bearer'), $creds['key'] ?? ''),
        );

        try {
            if (in_array('base_url', (array) ($p['credentials'] ?? []), true)) {
                // Custom endpoint: pinned to the checked addresses, or not called at all
                if (!$this->transport instanceof PinnableTransport) {
                    return $fallback('endpoint');
                }
                $options = $this->guard->pin($base['url']);
                $options['max_bytes'] = self::MAX_BYTES;
                $response = $this->transport->send('GET', $url, $headers, null, self::TIMEOUT, self::TIMEOUT, $options);
            } else {
                $response = $this->transport->get($url, $headers, self::TIMEOUT, self::TIMEOUT, self::MAX_BYTES);
            }
        } catch (Throwable $e) {
            $this->log($provider, 'network', $e->getMessage(), $creds);
            return $fallback('network');
        }

        $code = (int) ($response['status'] ?? 0);
        if ($code !== 200) {
            $status = match (true) {
                $code === 0 => !empty($response['timed_out']) ? 'timeout' : 'network',
                $code === 401, $code === 403 => 'auth',
                $code === 402 => 'billing',
                $code === 404 => 'not_found',
                $code === 429 => 'rate_limited',
                $code >= 500 => 'server_error',
                default => 'bad_request',
            };
            $this->log($provider, $status, (string) ($response['error'] ?? '') . ' ' . mb_substr((string) ($response['body'] ?? ''), 0, 300), $creds);
            return $fallback($status);
        }

        if (!$listable) {
            // Key check only (Azure): the key works, the owner types the deployment name
            return ['ok' => true, 'source' => 'catalog', 'status' => 'ok', 'items' => $this->catalogItems($provider), 'fetched_at' => null];
        }

        $json = json_decode((string) ($response['body'] ?? ''), true);
        $items = is_array($json) ? $this->parse($provider, (string) ($p['models_format'] ?? 'openai'), $json) : null;
        if ($items === null) {
            $this->log($provider, 'malformed', 'unreadable model list', $creds);
            return $fallback('malformed');
        }

        $fetchedAt = gmdate('Y-m-d H:i:s');
        $this->store->setState($cacheKey, (string) json_encode(['items' => $items, 'fetched_at' => $fetchedAt], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), self::CACHE_SECONDS);
        return ['ok' => true, 'source' => 'provider', 'status' => 'ok', 'items' => $items, 'fetched_at' => $fetchedAt];
    }

    /**
     * Live prices from the cached provider list (OpenRouter, Hugging Face), for
     * Catalog::entries()'s live_prices option. Never calls the network.
     *
     * @param array<string, string> $credentials
     * @return array<string, array{input: float, output: float}> slot => price
     */
    public function livePrices(string $provider, array $credentials = []): array
    {
        $creds = [];
        foreach ($credentials as $field => $value) {
            $creds[(string) $field] = trim((string) $value);
        }
        $cached = $this->cached($this->cacheKey($provider, $creds));
        $out = [];
        foreach ($cached['items'] ?? [] as $item) {
            if (($item['price_source'] ?? null) === 'provider' && is_array($item['price'] ?? null)) {
                $out[$provider . ':' . $item['id']] = $item['price'];
            }
        }
        return $out;
    }

    /**
     * The catalog's own models for a provider, in catalog order.
     *
     * @return list<array{id: string, label: string, price: ?array{input: float, output: float}, price_source: ?string}>
     */
    public function catalogItems(string $provider): array
    {
        $items = [];
        foreach ((array) ($this->catalog->provider($provider)['models'] ?? []) as $m) {
            if (!is_array($m) || !is_string($m['id'] ?? null)) {
                continue;
            }
            $price = Catalog::readPrice($m['price'] ?? null);
            $items[] = [
                'id' => $m['id'],
                'label' => (string) ($m['label'] ?? $m['id']),
                'price' => $price !== null ? ['input' => $price[0], 'output' => $price[1]] : null,
                'price_source' => $price !== null ? 'catalog' : null,
            ];
        }
        return $items;
    }

    /**
     * @param array<mixed> $json
     * @return list<array{id: string, label: string, price: ?array{input: float, output: float}, price_source: ?string}>|null
     */
    private function parse(string $provider, string $format, array $json): ?array
    {
        $rows = match ($format) {
            'cloudflare' => $json['result'] ?? null,
            'cohere' => $json['models'] ?? null,
            // OpenAI shape is {data: [...]}; some compatible servers (Together) answer a bare list
            default => array_is_list($json) ? $json : ($json['data'] ?? null),
        };
        if (!is_array($rows)) {
            return null;
        }

        $catalog = [];
        foreach ($this->catalogItems($provider) as $i => $item) {
            $catalog[$item['id']] = ['order' => $i, 'item' => $item];
        }

        $found = [];
        foreach ($rows as $row) {
            if (!is_array($row)) {
                continue;
            }
            [$id, $label, $live] = match ($format) {
                'anthropic' => [$row['id'] ?? null, $row['display_name'] ?? null, null],
                'openrouter' => [$row['id'] ?? null, $row['name'] ?? null, self::perToken($row['pricing'] ?? null)],
                'cloudflare', 'cohere' => [$row['name'] ?? null, null, null],
                'huggingface' => [$row['id'] ?? null, null, self::highestProviderPrice($row['providers'] ?? null)],
                default => [$row['id'] ?? null, null, null],
            };
            if (!is_string($id)) {
                continue;
            }
            if (str_starts_with($id, 'models/')) {
                $id = substr($id, 7); // Gemini
            }
            if (preg_match(Catalog::MODEL_ID, $id) !== 1 || preg_match(self::NOT_CHAT, $id) === 1 || isset($found[$id])) {
                continue;
            }
            $known = $catalog[$id]['item'] ?? null;
            $labelText = is_string($label) ? trim((string) preg_replace('/[\x00-\x1f\x7f]+/', ' ', $label)) : '';
            $price = $live !== null ? $live : ($known['price'] ?? null);
            $found[$id] = [
                'id' => $id,
                'label' => $known['label'] ?? ($labelText !== '' ? mb_substr($labelText, 0, 80) : $id),
                'price' => $price,
                'price_source' => $live !== null ? 'provider' : ($known['price_source'] ?? null),
            ];
        }

        $items = array_values($found);
        usort($items, static function (array $a, array $b) use ($catalog): int {
            $ca = $catalog[$a['id']]['order'] ?? null;
            $cb = $catalog[$b['id']]['order'] ?? null;
            if ($ca !== null || $cb !== null) {
                return $ca === null ? 1 : ($cb === null ? -1 : $ca <=> $cb);
            }
            return strcmp($a['id'], $b['id']);
        });
        return array_slice($items, 0, self::MAX_ITEMS);
    }

    /**
     * OpenRouter: USD per token (strings) to USD per 1M tokens; null unless both parse as finite 0–1000.
     *
     * @return array{input: float, output: float}|null
     */
    private static function perToken(mixed $pricing): ?array
    {
        if (!is_array($pricing)) {
            return null;
        }
        $values = [];
        foreach (['prompt', 'completion'] as $k) {
            $v = $pricing[$k] ?? null;
            if (!is_numeric($v)) {
                return null;
            }
            $values[] = round((float) $v * 1_000_000, 6);
        }
        $p = Catalog::readPrice(['input' => $values[0], 'output' => $values[1]]);
        return $p !== null ? ['input' => $p[0], 'output' => $p[1]] : null;
    }

    /**
     * Hugging Face router: each model lists its inference providers with prices (USD per 1M
     * tokens). The router may pick any of them, so the highest is used (estimates err high).
     *
     * @return array{input: float, output: float}|null
     */
    private static function highestProviderPrice(mixed $providers): ?array
    {
        if (!is_array($providers)) {
            return null;
        }
        $best = null;
        foreach ($providers as $p) {
            if (!is_array($p) || (isset($p['status']) && $p['status'] !== 'live')) {
                continue;
            }
            $price = Catalog::readPrice($p['pricing'] ?? null);
            if ($price === null) {
                continue;
            }
            $best = $best === null ? $price : [max($best[0], $price[0]), max($best[1], $price[1])];
        }
        return $best !== null ? ['input' => $best[0], 'output' => $best[1]] : null;
    }

    /** @return array{items: list<array<string, mixed>>, fetched_at: ?string}|null */
    private function cached(string $key): ?array
    {
        $raw = $this->store->state($key);
        $data = $raw !== null ? json_decode($raw, true) : null;
        if (!is_array($data) || !is_array($data['items'] ?? null)) {
            return null;
        }
        return ['items' => array_values($data['items']), 'fetched_at' => is_string($data['fetched_at'] ?? null) ? $data['fetched_at'] : null];
    }

    /**
     * "models:<provider>", plus a short hash of the address fields (account, endpoint,
     * base_url) when the provider has any, so a changed address doesn't show an old list.
     * Never derived from the key.
     *
     * @param array<string, string> $creds
     */
    private function cacheKey(string $provider, array $creds): string
    {
        $address = [];
        foreach (['account', 'endpoint', 'base_url'] as $field) {
            if (($creds[$field] ?? '') !== '') {
                $address[] = $field . '=' . $creds[$field];
            }
        }
        return 'models:' . $provider . ($address !== [] ? ':' . substr(hash('sha256', implode("\n", $address)), 0, 16) : '');
    }

    /** @param array<string, string> $creds */
    private function log(string $provider, string $status, string $detail, array $creds): void
    {
        // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
        error_log('Yuzu: model list for ' . $provider . ' failed (' . $status . ')'
            . (trim($detail) !== '' ? ': ' . Scrub::secrets(trim($detail), array_values($creds)) : ''));
    }
}
