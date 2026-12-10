<?php

declare(strict_types=1);

use Yuzu\Http\PinnableTransport;
use Yuzu\Providers\Catalog;
use Yuzu\Providers\EndpointGuard;
use Yuzu\Providers\ModelLister;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\Store;

if (!class_exists('PinnedFakeTransport')) {
    final class PinnedFakeTransport implements PinnableTransport
    {
        public FakeTransport $inner;
        /** @var list<array{method: string, url: string, headers: array<string, string>, options: array<string, mixed>}> */
        public array $sent = [];

        public function __construct()
        {
            $this->inner = new FakeTransport();
        }

        public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
        {
            return $this->inner->post($url, $headers, $body, $connectTimeout, $timeout);
        }

        public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
        {
            return $this->inner->get($url, $headers, $connectTimeout, $timeout, $maxBytes);
        }

        public function send(string $method, string $url, array $headers, ?string $body, int $connectTimeout, int $timeout, array $options = []): array
        {
            $this->sent[] = ['method' => $method, 'url' => $url, 'headers' => $headers, 'options' => $options];
            return $method === 'GET'
                ? $this->inner->get($url, $headers, $connectTimeout, $timeout, (int) ($options['max_bytes'] ?? 2_000_000))
                : $this->inner->post($url, $headers, (string) $body, $connectTimeout, $timeout);
        }
    }
}

/** A FakeTransport that also records GET headers. */
final class P2HeaderTransport implements \Yuzu\Http\Transport
{
    public FakeTransport $inner;
    /** @var list<array<string, string>> */
    public array $headers = [];

    public function __construct()
    {
        $this->inner = new FakeTransport();
    }

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        return $this->inner->post($url, $headers, $body, $connectTimeout, $timeout);
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        $this->headers[] = $headers;
        return $this->inner->get($url, $headers, $connectTimeout, $timeout, $maxBytes);
    }
}

/** @return array{0: ModelLister, 1: P2HeaderTransport|PinnedFakeTransport, 2: Store} */
function p2_lister(?\Yuzu\Http\Transport $t = null, ?EndpointGuard $guard = null): array
{
    $t ??= new P2HeaderTransport();
    $yuzu = make_yuzu();
    $guard ??= new EndpointGuard(false, false, static fn (): array => ['93.184.216.34']);
    return [new ModelLister(new Catalog(), $t, $yuzu->store(), $guard), $t, $yuzu->store()];
}

/** Runs $fn with PHP's error_log sent nowhere, so expected failures don't clutter the test output. */
function p2_quiet(callable $fn): mixed
{
    $old = ini_set('error_log', PHP_OS_FAMILY === 'Windows' ? 'NUL' : '/dev/null');
    try {
        return $fn();
    } finally {
        ini_set('error_log', (string) $old);
    }
}

/** @return list<string> */
function p2_ids(array $list): array
{
    return array_map(static fn (array $i): string => $i['id'], $list['items']);
}

T::test('models: openai format, auth header, catalog models first', function () {
    [$l, $t] = p2_lister();
    $t->inner->page('https://api.openai.com/v1/models', (string) json_encode(['data' => [
        ['id' => 'o9-pro'], ['id' => 'gpt-4o-mini'], ['id' => 'gpt-5-nano'], ['id' => 'a-model'],
    ]]), 200, ['content-type' => 'application/json']);
    $r = $l->list('openai', ['key' => 'sk-test']);
    T::true($r['ok']);
    T::same('provider', $r['source']);
    T::same(['gpt-5-nano', 'gpt-4o-mini', 'a-model', 'o9-pro'], p2_ids($r));
    T::same('GPT-5 nano', $r['items'][0]['label']);
    T::same(['input' => 0.05, 'output' => 0.4], $r['items'][0]['price']);
    T::same(null, $r['items'][2]['price']);
    T::same('Bearer sk-test', $t->headers[0]['Authorization']);
    T::true(is_string($r['fetched_at']));
});

T::test('models: gemini strips models/ prefix', function () {
    [$l, $t] = p2_lister();
    $t->inner->page('https://generativelanguage.googleapis.com/v1beta/openai/models', (string) json_encode(['object' => 'list', 'data' => [
        ['id' => 'models/gemini-3.1-flash-lite'], ['id' => 'models/gemini-9-pro'],
    ]]));
    T::same(['gemini-3.1-flash-lite', 'gemini-9-pro'], p2_ids($l->list('gemini', ['key' => 'AIzaX'])));
});

T::test('models: anthropic format with x-api-key', function () {
    [$l, $t] = p2_lister();
    $t->inner->page('https://api.anthropic.com/v1/models?limit=1000', (string) json_encode(['data' => [
        ['id' => 'claude-opus-5-5', 'display_name' => 'Claude Opus 5.5', 'type' => 'model'],
        ['id' => 'claude-haiku-5-5', 'display_name' => 'Claude Haiku 5.5 (live)'],
    ]]));
    $r = $l->list('anthropic', ['key' => 'sk-ant-k']);
    T::same(['claude-haiku-5-5', 'claude-opus-5-5'], p2_ids($r));
    T::same('Claude Opus 5.5', $r['items'][1]['label']);
    T::same('sk-ant-k', $t->headers[0]['x-api-key']);
    T::same('2023-06-01', $t->headers[0]['anthropic-version']);
    T::false(isset($t->headers[0]['Authorization']));
});

T::test('models: openrouter prices per token × 1e6, bad live price ignored', function () {
    [$l, $t, $store] = p2_lister();
    $t->inner->page('https://openrouter.ai/api/v1/models', (string) json_encode(['data' => [
        ['id' => 'openai/gpt-5-nano', 'name' => 'OpenAI: GPT-5 Nano', 'pricing' => ['prompt' => '0.00000005', 'completion' => '0.0000004']],
        ['id' => 'acme/expensive', 'name' => 'Acme', 'pricing' => ['prompt' => '0.5', 'completion' => '0.5']],
        ['id' => 'acme/weird', 'name' => 'Weird', 'pricing' => ['prompt' => 'NaN', 'completion' => '0.000001']],
        ['id' => 'acme/negative', 'pricing' => ['prompt' => '-1', 'completion' => '0']],
    ]]));
    $r = $l->list('openrouter', ['key' => 'sk-or-k']);
    $byId = array_column($r['items'], null, 'id');
    T::same(['input' => 0.05, 'output' => 0.4], $byId['openai/gpt-5-nano']['price']);
    T::same('provider', $byId['openai/gpt-5-nano']['price_source']);
    T::same(null, $byId['acme/expensive']['price'], '500,000 USD per 1M is out of range');
    T::same(null, $byId['acme/weird']['price']);
    T::same(null, $byId['acme/negative']['price']);
    // Live prices feed Catalog::entries()
    T::same(['openrouter:openai/gpt-5-nano' => ['input' => 0.05, 'output' => 0.4]], $l->livePrices('openrouter'));
});

T::test('models: cloudflare, cohere and huggingface formats', function () {
    [$l, $t] = p2_lister();
    $acct = str_repeat('ab', 16);
    $t->inner->page("https://api.cloudflare.com/client/v4/accounts/$acct/ai/models/search?task=Text%20Generation&per_page=100",
        (string) json_encode(['success' => true, 'result' => [['name' => '@cf/openai/gpt-oss-120b'], ['name' => '@cf/meta/llama-9']]]));
    T::same(['@cf/openai/gpt-oss-120b', '@cf/meta/llama-9'], p2_ids($l->list('cloudflare', ['key' => 'k', 'account' => $acct])));

    $t->inner->page('https://api.cohere.com/v1/models?endpoint=chat&page_size=1000', (string) json_encode(['models' => [
        ['name' => 'command-a-03-2025'], ['name' => 'command-r7b-12-2024'], ['name' => 'embed-v4.0'],
    ]]));
    T::same(['command-r7b-12-2024', 'command-a-03-2025'], p2_ids($l->list('cohere', ['key' => 'k'])));

    $t->inner->page('https://router.huggingface.co/v1/models', (string) json_encode(['object' => 'list', 'data' => [
        ['id' => 'openai/gpt-oss-20b', 'providers' => [
            ['provider' => 'a', 'status' => 'live', 'pricing' => ['input' => 0.03, 'output' => 0.14]],
            ['provider' => 'b', 'status' => 'live', 'pricing' => ['input' => 0.17, 'output' => 0.36]],
            ['provider' => 'c', 'status' => 'staging', 'pricing' => ['input' => 9, 'output' => 9]],
        ]],
    ]]));
    $r = $l->list('huggingface', ['key' => 'hf_k']);
    T::same(['input' => 0.17, 'output' => 0.36], $r['items'][0]['price'], 'highest live provider price');
});

T::test('models: together answers a bare list', function () {
    [$l, $t] = p2_lister();
    $t->inner->page('https://api.together.xyz/v1/models', (string) json_encode([['id' => 'openai/gpt-oss-120b', 'type' => 'chat'], ['id' => 'acme/x']]));
    T::same(['openai/gpt-oss-120b', 'acme/x'], p2_ids($l->list('together', ['key' => 'k'])));
});

T::test('models: filters embeddings and audio; invalid ids dropped; at most 300', function () {
    [$l, $t] = p2_lister();
    $data = [['id' => 'text-embedding-3-small'], ['id' => 'whisper-1'], ['id' => 'gpt-4o-mini-tts'], ['id' => 'gpt-image-1'],
        ['id' => 'omni-moderation-latest'], ['id' => 'gpt-realtime'], ['id' => 'llama-guard-4'], ['id' => 'ok-model'],
        ['id' => 'bad id'], ['id' => str_repeat('a', 121)], ['id' => 'x<script>'], ['id' => 42], 'junk'];
    for ($i = 0; $i < 400; $i++) {
        $data[] = ['id' => sprintf('m-%03d', $i)];
    }
    $t->inner->page('https://api.openai.com/v1/models', (string) json_encode(['data' => $data]));
    $ids = p2_ids($l->list('openai', ['key' => 'k']));
    T::same(300, count($ids));
    T::same('m-000', $ids[0]);
    foreach (['text-embedding-3-small', 'whisper-1', 'gpt-4o-mini-tts', 'gpt-image-1', 'omni-moderation-latest', 'gpt-realtime', 'llama-guard-4', 'bad id', 'x<script>'] as $bad) {
        T::false(in_array($bad, $ids, true), $bad);
    }
});

T::test('models: cache hit then refresh; the cache never holds keys', function () {
    [$l, $t, $store] = p2_lister();
    $t->inner->page('https://api.openai.com/v1/models', (string) json_encode(['data' => [['id' => 'one']]]));
    T::same(['one'], p2_ids($l->list('openai', ['key' => 'sk-cachetest-0123456789'])));
    $t->inner->page('https://api.openai.com/v1/models', (string) json_encode(['data' => [['id' => 'two']]]));
    T::same(['one'], p2_ids($l->list('openai', ['key' => 'sk-cachetest-0123456789'])), 'cached');
    T::same(1, count($t->inner->fetched));
    T::same(['two'], p2_ids($l->list('openai', ['key' => 'sk-cachetest-0123456789'], true)), 'refresh');
    T::same(2, count($t->inner->fetched));
    T::notContains('sk-cachetest', (string) $store->state('models:openai'));
});

T::test('models: failure falls back to catalog with status; nothing from the body is returned', function () {
    [$l, $t] = p2_lister();
    $t->inner->page('https://api.openai.com/v1/models', (string) json_encode(['error' => ['message' => 'Incorrect API key provided: sk-wrongkey-012345']]), 401);
    $r = p2_quiet(fn () => $l->list('openai', ['key' => 'sk-wrongkey-012345']));
    T::false($r['ok']);
    T::same('catalog', $r['source']);
    T::same('auth', $r['status']);
    T::same(['gpt-5-nano', 'gpt-4o-mini', 'gpt-5-mini', 'gpt-4.1-mini'], p2_ids($r));
    T::notContains('sk-wrongkey', (string) json_encode($r));

    [$l, $t] = p2_lister();
    $t->inner->page('https://api.openai.com/v1/models', 'not json');
    T::same('malformed', p2_quiet(fn () => $l->list('openai', ['key' => 'k']))['status']);

    [$l] = p2_lister();
    T::same('no_key', $l->list('openai', [])['status']);
    T::same('unknown_provider', $l->list('acme', ['key' => 'k'])['status']);
});

T::test('models: perplexity list missing falls back to the built-in list', function () {
    [$l, $t] = p2_lister();
    // No page queued: the fake answers 404, as a provider without a models endpoint would
    $r = p2_quiet(fn () => $l->list('perplexity', ['key' => 'pplx-k'], true));
    T::false($r['ok']);
    T::same('catalog', $r['source']);
    T::same('not_found', $r['status']);
    T::same(['openai/gpt-6-luna'], p2_ids($r));
    T::same(['input' => 0.1, 'output' => 0.5], $r['items'][0]['price']);
    T::same('https://api.perplexity.ai/orchestrator/v1/models', $t->inner->fetched[0]);
});

T::test('models: providers without a list (qwen) and azure key check', function () {
    [$l, $t] = p2_lister();
    $r = $l->list('qwen', ['key' => 'sk-q']);
    T::same('no_list', $r['status']);
    T::same('catalog', $r['source']);
    T::same([], $t->inner->fetched, 'no request');

    $t->inner->page('https://acme.openai.azure.com/openai/v1/models', (string) json_encode(['data' => [['id' => 'gpt-4o-mini']]]));
    $r = $l->list('azure', ['endpoint' => 'https://acme.openai.azure.com', 'key' => 'az'], true);
    T::true($r['ok'], 'key works');
    T::same('catalog', $r['source']);
    T::same([], $r['items']);
    T::same('az', $t->headers[0]['api-key']);
    T::same('endpoint', $l->list('azure', ['endpoint' => 'https://evil.example.com', 'key' => 'az'])['status']);
});

T::test('models: custom list is pinned', function () {
    $t = new PinnedFakeTransport();
    [$l] = p2_lister($t, new EndpointGuard(false, false, static fn (): array => ['93.184.216.34']));
    $t->inner->page('https://llm.example.com/v1/models', (string) json_encode(['data' => [['id' => 'llama3']]]));
    $r = $l->list('custom', ['base_url' => 'https://llm.example.com/v1']);
    T::same(['llama3'], p2_ids($r));
    T::same('GET', $t->sent[0]['method']);
    T::same(['llm.example.com:443:93.184.216.34'], $t->sent[0]['options']['pin']);
    T::true(is_callable($t->sent[0]['options']['check_ip']));
    T::false(isset($t->sent[0]['headers']['Authorization']), 'no key');

    // Unpinnable transport or a blocked address: never called
    [$l, $plain] = p2_lister();
    T::same('endpoint', $l->list('custom', ['base_url' => 'https://llm.example.com/v1'])['status']);
    T::same([], $plain->inner->fetched);
    [$l] = p2_lister(new PinnedFakeTransport(), new EndpointGuard(false, false, static fn (): array => ['10.0.0.1']));
    T::same('endpoint', $l->list('custom', ['base_url' => 'https://llm.example.com/v1'])['status']);
});
