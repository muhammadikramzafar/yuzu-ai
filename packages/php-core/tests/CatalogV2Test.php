<?php

declare(strict_types=1);

use Yuzu\Ai\ChainEntry;
use Yuzu\Http\PinnableTransport;
use Yuzu\Providers\AnthropicMessages;
use Yuzu\Providers\Catalog;
use Yuzu\Providers\EndpointGuard;
use Yuzu\Support\Scrub;

if (!class_exists('PinnedFakeTransport')) {
    /** FakeTransport behaviour plus PinnableTransport::send(); records the options of each send. */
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

/** @param list<ChainEntry> $entries @return list<string> */
function p2_slots(array $entries): array
{
    return array_map(static fn (ChainEntry $e): string => $e->slot(), $entries);
}

T::test('v2: v1 free entries still free (free_guard fixtures)', function () {
    $catalog = new Catalog();
    foreach (fixtures()['free_guard'] as $case) {
        $extra = $case['extra'] ?? (($catalog->model($case['provider'], $case['model']) ?? [])['extra'] ?? null);
        T::same($case['allowed'], $catalog->allowed($case['provider'], $case['model'], $case['allow_paid'], $extra), $case['name']);
        if (!$case['allow_paid'] && !$case['allowed']) {
            T::true($catalog->classify($case['provider'], $case['model'], [], false, $extra) !== 'free', 'never free: ' . $case['name']);
        }
    }
});

T::test('v2: classify follows the spec fixtures', function () {
    $catalog = new Catalog();
    foreach (fixtures()['classify'] as $case) {
        T::same($case['billing'], $catalog->classify($case['provider'], $case['model'], (array) $case['plans'], $case['custom_self_hosted']), $case['name']);
    }
});

T::test('v2: classify: groq free plan → free, unknown → refused, paid plan → paid', function () {
    $c = new Catalog();
    T::same('free', $c->classify('groq', 'openai/gpt-oss-20b', []));
    T::same('refused', $c->classify('groq', 'llama-9-400b', ['groq' => 'free']));
    T::same('paid', $c->classify('groq', 'openai/gpt-oss-20b', ['groq' => 'paid']));
});

T::test('v2: classify: openrouter :free with zero max_price → free; openai/gpt-5 → paid', function () {
    $c = new Catalog();
    T::same('free', $c->classify('openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free', []));
    T::same('paid', $c->classify('openrouter', 'openai/gpt-5', []));
    // A :free id with a price cap that isn't zero is not provably free: paid
    T::same('paid', $c->classify('openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free', [], false, ['provider' => ['allow_fallbacks' => false, 'max_price' => ['prompt' => 1, 'completion' => 1]]]));
});

T::test('v2: classify: custom → paid; custom self_hosted → free; unknown provider → refused', function () {
    $c = new Catalog();
    T::same('paid', $c->classify('custom', 'llama3', []));
    T::same('free', $c->classify('custom', 'llama3', [], true));
    T::same('refused', $c->classify('nope', 'x', [], true));
});

T::test('v2: classify: cerebras and sambanova under both plans', function () {
    $c = new Catalog();
    // Cerebras has only a trial credit, no lasting free tier: paid whatever the plan setting says
    T::same('paid', $c->classify('cerebras', 'gpt-oss-120b', ['cerebras' => 'free']));
    T::same('paid', $c->classify('cerebras', 'gpt-oss-120b', ['cerebras' => 'paid']));
    T::same('paid', $c->classify('cerebras', 'unknown-model', []));
    T::false($c->isFree('cerebras', 'gpt-oss-120b'));
    // SambaNova: free tier models free on the free plan; everything paid on the paid plan
    T::same('free', $c->classify('sambanova', 'gpt-oss-120b', []));
    T::same('free', $c->classify('sambanova', 'gemma-4-31B-it', ['sambanova' => 'free']));
    T::same('refused', $c->classify('sambanova', 'MiniMax-M3.1-Flash', ['sambanova' => 'free']));
    T::same('refused', $c->classify('sambanova', 'unknown-model', []));
    T::same('paid', $c->classify('sambanova', 'gpt-oss-120b', ['sambanova' => 'paid']));
    T::same('paid', $c->classify('sambanova', 'unknown-model', ['sambanova' => 'paid']));
});

T::test('v2: an unknown model on together counts as paid and needs a price', function () {
    $c = new Catalog();
    T::same('paid', $c->classify('together', 'acme/brand-new-model', []));
    T::false($c->isFree('together', 'acme/brand-new-model'));
    $skipped = [];
    $chain = [['provider' => 'together', 'model' => 'acme/brand-new-model']];
    T::same([], $c->entries($chain, ['together' => ['key' => 'k']], new FakeTransport(), [], $skipped));
    T::same(['together:acme/brand-new-model: no price set'], $skipped);
    $list = $c->entries($chain, ['together' => ['key' => 'k']], new FakeTransport(), ['prices' => ['together:acme/brand-new-model' => ['input' => 1, 'output' => 2]]]);
    T::same('paid', $list[0]->billing);
    T::same('owner', $list[0]->price->source);
});

T::test('v2: price follows the spec fixtures (owner beats live beats catalog; owner 0 accepted)', function () {
    $c = new Catalog();
    foreach (fixtures()['price'] as $case) {
        $p = $c->price($case['provider'], $case['model'], (array) $case['owner'], $case['live']);
        if ($case['expected'] === null) {
            T::same(null, $p, $case['name']);
            continue;
        }
        T::true($p !== null, $case['name']);
        T::same((float) $case['expected']['input'], $p->input, $case['name']);
        T::same((float) $case['expected']['output'], $p->output, $case['name']);
        T::same($case['expected']['source'], $p->source, $case['name']);
    }
    T::same('2026-12-08', $c->price('openai', 'gpt-5-nano', [])->checked);
});

T::test('v2: price {0,0} from the catalog on a paid model → no price set', function () {
    $file = tempnam(sys_get_temp_dir(), 'yzc');
    $data = json_decode((string) file_get_contents(dirname(__DIR__) . '/resources/providers.json'), true);
    $data['providers']['openai']['models'][] = ['id' => 'zero-model', 'free' => false, 'price' => ['input' => 0, 'output' => 0]];
    file_put_contents($file, json_encode($data));
    try {
        $c = new Catalog($file);
        T::same(null, $c->price('openai', 'zero-model', []));
        $skipped = [];
        T::same([], $c->entries([['provider' => 'openai', 'model' => 'zero-model']], ['openai' => ['key' => 'sk-x']], new FakeTransport(), [], $skipped));
        T::contains('no price set', $skipped[0]);
        // The owner may enter 0 on purpose (credits, flat rate)
        $list = $c->entries([['provider' => 'openai', 'model' => 'zero-model']], ['openai' => ['key' => 'sk-x']], new FakeTransport(),
            ['prices' => ['openai:zero-model' => ['input' => 0, 'output' => 0]]]);
        T::same(0, $list[0]->price->micros(1000, 1000));
    } finally {
        @unlink($file);
    }
});

T::test('v2: entries: paid without price skipped with "no price set"', function () {
    $c = new Catalog();
    $skipped = [];
    $list = $c->entries([['provider' => 'azure', 'model' => 'my-deploy']], ['azure' => ['endpoint' => 'https://acme.openai.azure.com', 'key' => 'k']], new FakeTransport(), [], $skipped);
    T::same([], $list);
    T::same(['azure:my-deploy: no price set'], $skipped);
});

T::test('v2: entries: free and paid in chain order, free entries carry no price', function () {
    $c = new Catalog();
    $chain = [
        ['provider' => 'anthropic', 'model' => 'claude-haiku-5-5'],
        ['provider' => 'groq', 'model' => 'openai/gpt-oss-20b'],
        ['provider' => 'openai', 'model' => 'gpt-5-nano'],
        ['provider' => 'mistral', 'model' => 'mistral-small-latest'], // no key: silent
    ];
    $skipped = [];
    $list = $c->entries($chain, ['groq' => ['key' => 'gsk_k'], 'openai' => ['key' => 'sk-k'], 'anthropic' => ['key' => 'sk-ant-k']], new FakeTransport(), [], $skipped);
    T::same(['anthropic:claude-haiku-5-5', 'groq:openai/gpt-oss-20b', 'openai:gpt-5-nano'], p2_slots($list));
    T::same([], $skipped);
    T::same(['paid', 'free', 'paid'], array_map(static fn ($e) => $e->billing, $list));
    T::true($list[0]->provider instanceof AnthropicMessages);
    T::same(null, $list[1]->price);
    T::same('catalog', $list[2]->price->source);
    T::same('Anthropic Claude · Claude Haiku 5.5', $list[0]->label);
});

T::test('v2: entries: gemini free plan built with restrictedRegions; paid plan built without', function () {
    $c = new Catalog();
    $chain = [['provider' => 'gemini', 'model' => 'gemini-3.5-flash-lite']];
    $free = $c->entries($chain, ['gemini' => ['key' => 'k']], new FakeTransport(), []);
    T::same('free', $free[0]->billing);
    foreach (['DE', 'GB', 'CH', 'NO', 'EU', 'UK', 'GI'] as $code) {
        T::true(in_array($code, $free[0]->restrictedRegions, true), $code . ' restricted');
    }
    T::false(in_array('AE', $free[0]->restrictedRegions, true));
    $paid = $c->entries($chain, ['gemini' => ['key' => 'k']], new FakeTransport(), ['plans' => ['gemini' => 'paid']]);
    T::same('paid', $paid[0]->billing);
    T::same([], $paid[0]->restrictedRegions);
    T::same(0.30, $paid[0]->price->input);
});

T::test('v2: entries: azure endpoint not matching pattern → endpoint not allowed', function () {
    $c = new Catalog();
    $chain = [['provider' => 'azure', 'model' => 'my-deploy']];
    $opts = ['prices' => ['azure:my-deploy' => ['input' => 0.05, 'output' => 0.4]]];
    foreach (['https://evil.example.com', 'http://acme.openai.azure.com', 'https://acme.openai.azure.com.evil.com', 'https://a.openai.azure.com/x'] as $bad) {
        $skipped = [];
        T::same([], $c->entries($chain, ['azure' => ['endpoint' => $bad, 'key' => 'k']], new FakeTransport(), $opts, $skipped));
        T::same(['azure:my-deploy: endpoint not allowed'], $skipped, $bad);
    }
    $t = new FakeTransport();
    $t->push(200, FakeTransport::ok('hi'));
    $list = $c->entries($chain, ['azure' => ['endpoint' => 'https://acme.openai.azure.com/', 'key' => 'az-key']], $t, $opts);
    $list[0]->provider->generate([['role' => 'user', 'content' => 'x']]);
    T::same('https://acme.openai.azure.com/openai/v1/chat/completions', $t->requests[0]['url']);
    T::same('az-key', $t->requests[0]['headers']['api-key']);
    T::false(isset($t->requests[0]['headers']['Authorization']));
    T::same('my-deploy', $t->requests[0]['body']['model']);
});

T::test('v2: entries: openrouter paid gets max_price from price', function () {
    $c = new Catalog();
    $t = new FakeTransport();
    $t->push(200, FakeTransport::ok('hi'));
    $list = $c->entries([['provider' => 'openrouter', 'model' => 'openai/gpt-5-nano']], ['openrouter' => ['key' => 'sk-or-k']], $t,
        ['live_prices' => ['openrouter:openai/gpt-5-nano' => ['input' => 0.06, 'output' => 0.45]]]);
    T::same('paid', $list[0]->billing);
    T::same('provider', $list[0]->price->source);
    $list[0]->provider->generate([['role' => 'user', 'content' => 'x']]);
    T::same(['prompt' => 0.06, 'completion' => 0.45], $t->requests[0]['body']['provider']['max_price']);
    T::false(isset($t->requests[0]['body']['temperature']), 'omit_params temperature');
});

T::test('v2: entries: custom endpoint needs the guard and a pinnable transport', function () {
    $c = new Catalog();
    $chain = [['provider' => 'custom', 'model' => 'llama3']];
    $creds = ['custom' => ['base_url' => 'https://llm.example.com/v1']];
    $guard = new EndpointGuard(false, false, static fn (): array => ['93.184.216.34']);
    $opts = ['endpoint_guard' => $guard, 'custom_self_hosted' => true, 'custom_label' => 'Our server'];

    $skipped = [];
    T::same([], $c->entries($chain, $creds, new FakeTransport(), $opts, $skipped));
    T::same(['custom:llama3: endpoint not allowed'], $skipped, 'never unpinned');

    $skipped = [];
    T::same([], $c->entries($chain, $creds, new PinnedFakeTransport(), ['custom_self_hosted' => true], $skipped));
    T::same(['custom:llama3: endpoint not allowed'], $skipped, 'no guard');

    $skipped = [];
    $private = ['endpoint_guard' => new EndpointGuard(false, false, static fn (): array => ['10.0.0.5'])] + $opts;
    T::same([], $c->entries($chain, $creds, new PinnedFakeTransport(), $private, $skipped));
    T::same(['custom:llama3: endpoint not allowed'], $skipped, 'private address');

    $t = new PinnedFakeTransport();
    $t->inner->push(200, FakeTransport::ok('hi'));
    $list = $c->entries($chain, $creds, $t, $opts);
    T::same('free', $list[0]->billing);
    T::same('Our server · llama3', $list[0]->label);
    $r = $list[0]->provider->generate([['role' => 'user', 'content' => 'x']]);
    T::same('ok', $r->status);
    T::same('https://llm.example.com/v1/chat/completions', $t->sent[0]['url']);
    T::same(['llm.example.com:443:93.184.216.34'], $t->sent[0]['options']['pin']);
    T::false(isset($t->sent[0]['headers']['Authorization']), 'no key, no auth header');

    // Not self-hosted: paid, so it needs a price
    $skipped = [];
    T::same([], $c->entries($chain, $creds, new PinnedFakeTransport(), ['custom_self_hosted' => false] + $opts, $skipped));
    T::same(['custom:llama3: no price set'], $skipped);
});

T::test('v2: entries: refused models, unknown providers and bad ids are skipped with a reason', function () {
    $c = new Catalog();
    $skipped = [];
    $list = $c->entries([
        ['provider' => 'groq', 'model' => 'llama-9-400b'],
        ['provider' => 'acme', 'model' => 'x'],
        ['provider' => 'openai', 'model' => 'bad id with spaces'],
    ], ['groq' => ['key' => 'k'], 'openai' => ['key' => 'k']], new FakeTransport(), [], $skipped);
    T::same([], $list);
    T::same(['groq:llama-9-400b: not known to be free (free plan)', 'acme:x: unknown provider', 'openai:bad id with spaces: invalid model id'], $skipped);
});

T::test('v2: build() keeps v0.1 behaviour: paid only when allowed, no region-restricted entries', function () {
    $c = new Catalog();
    $chain = [['provider' => 'openai', 'model' => 'gpt-5-nano'], ['provider' => 'groq', 'model' => 'openai/gpt-oss-20b'], ['provider' => 'gemini', 'model' => 'gemini-3.5-flash-lite']];
    $creds = ['openai' => ['key' => 'k'], 'groq' => ['key' => 'k'], 'gemini' => ['key' => 'k']];
    $skipped = [];
    $list = $c->build($chain, $creds, new FakeTransport(), false, $skipped);
    T::same(['groq:openai/gpt-oss-20b'], array_map(fn ($p) => $p->slot(), $list));
    T::contains('not known to be free', $skipped[0]);
    T::contains('region-restricted', $skipped[1]);
});

T::test('v2: providers.json v2 validates: every paid model has a price or the provider has no models', function () {
    $root = dirname(__DIR__, 3);
    $data = json_decode((string) file_get_contents("$root/spec/providers.json"), true);
    T::same(2, $data['version']);
    T::same('2026-12-08', $data['prices_checked']);
    T::contains('estimates', $data['prices_note']);
    $c = new Catalog("$root/spec/providers.json");
    foreach ($data['providers'] as $name => $p) {
        $billing = $c->billing($name);
        T::true(in_array($p['billing'] ?? null, Catalog::BILLING, true), "$name billing");
        T::true(in_array($p['type'] ?? 'openai', Catalog::TYPES, true), "$name type");
        T::true(in_array($p['models_format'] ?? 'openai', \Yuzu\Providers\ModelLister::FORMATS, true), "$name models_format");
        T::true(in_array($p['auth'] ?? 'bearer', \Yuzu\Providers\OpenAiCompatible::AUTH_MODES, true), "$name auth");
        T::true(str_starts_with((string) $p['base_url'], 'https://') || str_starts_with((string) $p['base_url'], '{'), "$name base_url");
        if ($billing === 'paid') {
            T::false((bool) ($p['free'] ?? false), "$name: a paid provider must not say free");
            T::true(is_string($p['data_note'] ?? null) && is_string($p['billed_note'] ?? null), "$name notes");
        }
        foreach ($p['models'] ?? [] as $m) {
            T::true(preg_match(Catalog::MODEL_ID, $m['id']) === 1, "$name:{$m['id']} id");
            $class = $c->classify($name, $m['id'], [$name => 'paid']);
            if ($class === 'paid') {
                $price = $c->price($name, $m['id'], []);
                T::true($price !== null && $price->source === 'catalog', "$name:{$m['id']} needs a catalog price");
            }
            if ($billing === 'paid' || $billing === 'mixed' && empty($m['free'])) {
                T::true(($m['free'] ?? null) === false, "$name:{$m['id']} must be free: false");
            }
            foreach ((array) ($m['omit_params'] ?? []) as $o) {
                T::same('temperature', $o, "$name:{$m['id']} omit_params");
            }
        }
        foreach ((array) ($p['recommended'] ?? []) as $plan => $id) {
            T::true($c->model($name, $id) !== null, "$name recommended $plan model is in the catalog");
        }
        if ($billing === 'plan') {
            T::same('free', $c->classify($name, (string) $p['recommended']['free'], []), "$name recommended free model is free");
        }
    }
    // The default chain only holds free entries, on every plan setting that is the default
    foreach ($c->defaultChain() as $e) {
        T::same('free', $c->classify($e['provider'], $e['model'], []), $e['provider'] . ':' . $e['model']);
    }
    // Step 0: ai.plans defaults name the plan providers; each one there must be billing plan
    foreach (['groq', 'cloudflare', 'gemini'] as $name) {
        T::same('plan', $c->billing($name));
    }
});

T::test('v2: providerFields lists every credential field', function () {
    $f = (new Catalog())->providerFields();
    T::same(['key'], $f['groq']);
    T::same(['account', 'key'], $f['cloudflare']);
    T::same(['endpoint', 'key'], $f['azure']);
    T::same(['base_url', 'key'], $f['custom']);
    $c = new Catalog();
    T::true($c->isSetUp('custom', ['base_url' => 'https://x.example/v1/']));
    T::false($c->isSetUp('azure', ['key' => 'k']));
});

T::test('v2: scrub follows the spec fixtures', function () {
    foreach (fixtures()['scrub'] as $case) {
        T::same($case['expected'], Scrub::secrets($case['text'], $case['secrets']), $case['name']);
    }
    T::same(255, mb_strlen(Scrub::secrets(str_repeat('é', 400))));
});
