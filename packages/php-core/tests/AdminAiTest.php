<?php

declare(strict_types=1);

use Yuzu\Ai\CallContext;
use Yuzu\Http\Request;
use Yuzu\Http\Response;
use Yuzu\Providers\Result;
use Yuzu\Yuzu;

/*
 * Package 4 (spec/v0.2.md 6.4): AI mode, budget confirmation, chain, model picker, paid key tests,
 * overview budget, usage cost and the policy text. Self-contained: AdminTest.php's helpers load
 * after this file.
 */

/** Minimal logged-in admin client for these tests (cookie + CSRF like the panel). */
final class AiAdmin
{
    public ?string $cookie = null;
    public ?string $csrf = null;
    public ?Response $last = null;

    public function __construct(public Yuzu $yuzu)
    {
        $this->json('POST', '/api/setup', ['code' => $yuzu->crypto()->setupCode(), 'password' => 'correct horse battery']);
    }

    /** @param array<string, ?string> $headers */
    public function call(string $method, string $path, ?array $body = null, array $headers = []): Response
    {
        $h = ['host' => 'admin.test', 'content-type' => 'application/json'];
        if ($method !== 'GET') {
            $h['origin'] = 'http://admin.test';
            if ($this->csrf !== null) {
                $h['x-yuzu-csrf'] = $this->csrf;
            }
        }
        if ($this->cookie !== null) {
            $h['cookie'] = $this->cookie;
        }
        foreach ($headers as $k => $v) {
            if ($v === null) {
                unset($h[$k]);
            } else {
                $h[$k] = $v;
            }
        }
        $r = $this->yuzu->admin()->handle(new Request($method, $path, $h, $body === null ? '' : (string) json_encode($body), '10.9.9.9'));
        if (isset($r->headers['Set-Cookie'])) {
            $this->cookie = explode(';', $r->headers['Set-Cookie'])[0];
        }
        $d = $r->data();
        if (is_array($d) && array_key_exists('csrf', $d)) {
            $this->csrf = $d['csrf'];
        }
        return $this->last = $r;
    }

    /** @return array<string, mixed> */
    public function json(string $method, string $path, ?array $body = null, int $status = 200): array
    {
        $r = $this->call($method, $path, $body);
        T::same($status, $r->status, "$method $path " . mb_substr($r->body, 0, 400));
        return (array) $r->data();
    }
}

/** @param array<string, mixed> $options */
function ai_admin(array $options = []): AiAdmin
{
    $yuzu = make_yuzu(array_merge(['transport' => new FakeTransport()], $options));
    return new AiAdmin($yuzu);
}

function ai_transport(AiAdmin $c): FakeTransport
{
    $t = $c->yuzu->transport();
    assert($t instanceof FakeTransport);
    return $t;
}

/** Turns on free_first with a confirmed budget of $usd. */
function ai_paid_on(AiAdmin $c, float $usd = 5): void
{
    $c->json('PUT', '/api/ai', ['mode' => 'free_first', 'budget' => ['monthly_usd' => $usd], 'confirm' => true]);
}

T::test('admin ai: GET ai defaults (free_only, budget 0, state off)', function () {
    $c = ai_admin();
    $d = $c->json('GET', '/api/ai');
    T::same('free_only', $d['mode']);
    T::same(['free_only', 'free_first', 'paid_first', 'paid_only'], $d['modes']);
    T::same([], $d['locked']);
    T::false($d['paid_allowed']);
    T::same(0, $d['budget']['monthly_usd']);
    T::false($d['budget']['confirmed']);
    T::same('off', $d['status']['state']);
    T::same(['groq' => 'free', 'cloudflare' => 'free', 'gemini' => 'free', 'sambanova' => 'free'], $d['plans']);
    T::same(['label' => 'Custom endpoint', 'self_hosted' => false], $d['custom']);
    T::same(['trust_cloudflare' => false, 'source' => 'none'], $d['geo']);
    T::same(['groq:openai/gpt-oss-20b', 'groq:openai/gpt-oss-120b', 'openrouter:nvidia/nemotron-3-ultra-550b-a55b:free', 'cloudflare:@cf/openai/gpt-oss-120b'],
        array_map(static fn (array $e) => $e['provider'] . ':' . $e['model'], $d['chain']));
    T::same('skipped', $d['chain'][0]['status']);
    T::same('no key', $d['chain'][0]['skip_reason']);
    T::false($d['chain'][0]['set_up']);
    T::same(3.6725, $d['aed_rate']);
    T::contains('spending limit', $d['advice']);
});

T::test('admin ai: geo.source is host when the country option is set (even with Cloudflare trusted)', function () {
    $c = ai_admin(['country' => static fn (): ?string => null, 'config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae'], 'geo' => ['trust_cloudflare' => true]]]);
    T::same(['trust_cloudflare' => true, 'source' => 'host'], $c->json('GET', '/api/ai')['geo']);
    $c = ai_admin(['config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae'], 'geo' => ['trust_cloudflare' => true]]]);
    T::same(['trust_cloudflare' => true, 'source' => 'cloudflare'], $c->json('GET', '/api/ai')['geo']);
});

T::test('admin ai: PUT ai paid mode without budget → invalid', function () {
    $c = ai_admin();
    $d = $c->json('PUT', '/api/ai', ['mode' => 'free_first', 'confirm' => true], 422);
    T::same('invalid', $d['error']);
    T::same('Set a monthly budget above 0 to use paid AI.', $d['fields']['budget.monthly_usd']);
    T::same('free_only', $c->yuzu->settings()->get('ai.mode'));
    $bad = $c->json('PUT', '/api/ai', ['mode' => 'cheap', 'budget' => ['monthly_usd' => 5.555], 'nope' => 1], 422);
    T::true(isset($bad['fields']['mode'], $bad['fields']['budget.monthly_usd'], $bad['fields']['nope']));
    T::same(422, $c->call('PUT', '/api/ai', ['budget' => ['monthly_usd' => 10001]])->status);
    T::same(422, $c->call('PUT', '/api/ai', ['budget' => ['notify_email' => 'a@b.c, d@e.f']])->status);
});

T::test('admin ai: PUT ai paid mode without confirm → confirm_required', function () {
    $c = ai_admin();
    $d = $c->json('PUT', '/api/ai', ['mode' => 'paid_first', 'budget' => ['monthly_usd' => 5]], 422);
    T::same('confirm_required', $d['error']);
    T::contains('US$5.00', $d['fields']['confirm']);
    T::same('free_only', $c->yuzu->settings()->get('ai.mode'), 'nothing saved');
    T::same(0, $c->yuzu->settings()->get('ai.budget.monthly_usd'));
});

T::test('admin ai: PUT ai with confirm stores confirmation and budget', function () {
    $c = ai_admin();
    $d = $c->json('PUT', '/api/ai', ['mode' => 'free_first', 'budget' => ['monthly_usd' => 5, 'notify_email' => 'owner@example.ae'], 'confirm' => true]);
    T::same('free_first', $d['mode']);
    T::true($d['paid_allowed']);
    T::true($d['budget']['confirmed']);
    T::same(5, $d['budget']['confirmed_budget_usd']);
    T::same('owner@example.ae', $d['budget']['notify_email']);
    T::same('ok', $d['status']['state']);
    T::true($c->yuzu->settings()->strictTrue('ai.paid_confirmed'));
    T::true(preg_match('/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/', (string) $c->yuzu->store()->meta('ai_confirmed_at')) === 1);
    // Survives a new Yuzu on the same database
    $fresh = new Yuzu(['secret' => TEST_SECRET, 'database' => $c->yuzu->store()->db(), 'transport' => new FakeTransport()]);
    T::true($fresh->budget()->paidAllowed());
});

T::test('admin ai: raising budget needs confirm; lowering doesn\'t; reopen on raise', function () {
    $c = ai_admin();
    ai_paid_on($c, 5);
    $month = gmdate('Y-m');
    $c->yuzu->store()->db()->run('INSERT INTO {ai_budget} (month, spent_micros, reserved_micros, stopped_at, updated_at) VALUES (?, ?, 0, ?, ?)', [$month, 5_000_000, gmdate('Y-m-d H:i:s'), gmdate('Y-m-d H:i:s')]);
    T::same('stopped', $c->json('GET', '/api/ai')['status']['state']);

    T::same('confirm_required', $c->json('PUT', '/api/ai', ['budget' => ['monthly_usd' => 8]], 422)['error']);
    $low = $c->json('PUT', '/api/ai', ['budget' => ['monthly_usd' => 3]]);
    T::same(3, $low['budget']['monthly_usd']);
    T::true($low['budget']['confirmed'], 'a lower budget stays confirmed');
    T::same(4, $c->json('PUT', '/api/ai', ['budget' => ['monthly_usd' => 4]])['budget']['monthly_usd'], 'back up to the confirmed 5 needs no new confirmation');
    $up = $c->json('PUT', '/api/ai', ['budget' => ['monthly_usd' => 8], 'confirm' => true]);
    T::same(8, $up['budget']['confirmed_budget_usd']);
    T::same('ok', $up['status']['state'], 'Budget::reopen() cleared the stop');
    T::same(null, $c->yuzu->store()->db()->value('SELECT stopped_at FROM {ai_budget} WHERE month = ?', [$month]));
    // Switching between paid modes keeps the confirmation
    T::same('paid_only', $c->json('PUT', '/api/ai', ['mode' => 'paid_only'])['mode']);
});

T::test('admin ai: free_only clears confirmation', function () {
    $c = ai_admin();
    ai_paid_on($c);
    $d = $c->json('PUT', '/api/ai', ['mode' => 'free_only']);
    T::same('free_only', $d['mode']);
    T::false($d['budget']['confirmed']);
    T::false($c->yuzu->settings()->strictTrue('ai.paid_confirmed'));
    T::false($d['paid_allowed']);
    T::same('confirm_required', $c->json('PUT', '/api/ai', ['mode' => 'free_first'], 422)['error'], 'turning paid on again needs a new confirmation');
});

T::test('admin ai: ai.* not accepted by PUT settings', function () {
    $c = ai_admin();
    foreach ([['ai' => ['mode' => 'paid_only']], ['ai' => ['paid_confirmed' => true]], ['chain' => []], ['geo' => ['trust_cloudflare' => true]], ['allow_paid' => true]] as $body) {
        $d = $c->json('PUT', '/api/settings', $body, 422);
        T::same('invalid', $d['error']);
    }
    T::same('free_only', $c->yuzu->settings()->get('ai.mode'));
    T::false($c->yuzu->settings()->strictTrue('ai.paid_confirmed'));
    T::false($c->yuzu->settings()->strictTrue('geo.trust_cloudflare'));
    // and the confirmation flag can't be sent to PUT api/ai either
    T::same(422, $c->call('PUT', '/api/ai', ['paid_confirmed' => true])->status);
});

T::test('admin ai: host allow_paid false locks mode', function () {
    $c = ai_admin(['config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae'], 'allow_paid' => false]]);
    $d = $c->json('GET', '/api/ai');
    T::same(['mode'], $d['locked']);
    $e = $c->json('PUT', '/api/ai', ['mode' => 'free_first', 'budget' => ['monthly_usd' => 5], 'confirm' => true], 422);
    T::same('Set in the site configuration; change it there.', $e['fields']['mode']);
    T::same('free_only', $c->json('GET', '/api/ai')['mode']);
    // Other host-set paths are locked too
    $h = ai_admin(['config' => ['ai' => ['budget' => ['monthly_usd' => 3]], 'geo' => ['trust_cloudflare' => false]]]);
    T::same(['budget.monthly_usd', 'geo.trust_cloudflare'], $h->json('GET', '/api/ai')['locked']);
    T::same(422, $h->call('PUT', '/api/ai', ['geo' => ['trust_cloudflare' => true]])->status);
});

T::test('admin ai: plans only for plan providers', function () {
    $c = ai_admin();
    $d = $c->json('PUT', '/api/ai', ['plans' => ['gemini' => 'paid', 'sambanova' => 'paid']]);
    T::same('paid', $d['plans']['gemini']);
    T::same('paid', $d['plans']['sambanova']);
    $e = $c->json('PUT', '/api/ai', ['plans' => ['openai' => 'paid', 'groq' => 'pro']], 422);
    T::true(isset($e['fields']['plans.openai'], $e['fields']['plans.groq']));
    $keys = array_column($c->json('GET', '/api/keys')['providers'], null, 'provider');
    T::same('paid', $keys['gemini']['plan']);
    T::same([], $keys['gemini']['geo_restricted'], 'paid plan: no region limit');
    T::same('free', $keys['groq']['plan']);
    T::same(null, $keys['openai']['plan']);
});

T::test('admin ai: prices validation and null removes', function () {
    $c = ai_admin();
    $d = $c->json('PUT', '/api/ai', ['prices' => ['azure:my-gpt-deploy' => ['input' => 0.05, 'output' => 0.4], 'custom:llama' => ['input' => 0, 'output' => 0]]]);
    T::same(['input' => 0.05, 'output' => 0.4], $d['prices']['azure:my-gpt-deploy']);
    T::same(2, count($d['prices']));
    $e = $c->json('PUT', '/api/ai', ['prices' => ['nope:x' => ['input' => 1, 'output' => 1], 'openai:gpt-5' => ['input' => -1, 'output' => 1001], 'openai:a' => ['input' => 0.12345, 'output' => 1], 'openai:bad id' => null]], 422);
    T::true(isset($e['fields']['prices.nope:x'], $e['fields']['prices.openai:gpt-5.input'], $e['fields']['prices.openai:gpt-5.output'], $e['fields']['prices.openai:a.input'], $e['fields']['prices.openai:bad id']));
    $r = $c->json('PUT', '/api/ai', ['prices' => ['custom:llama' => null]]);
    T::same(['azure:my-gpt-deploy'], array_keys($r['prices']), 'null removed it, also in this same request');
    $fresh = new Yuzu(['secret' => TEST_SECRET, 'database' => $c->yuzu->store()->db(), 'transport' => new FakeTransport()]);
    T::same(['azure:my-gpt-deploy'], array_keys((array) $fresh->settings()->get('ai.prices')));
    $many = [];
    for ($i = 0; $i < 51; $i++) {
        $many['openai:m' . $i] = ['input' => 1, 'output' => 1];
    }
    T::same('Use at most 50 prices.', $c->json('PUT', '/api/ai', ['prices' => $many], 422)['fields']['prices']);
});

T::test('admin ai: chain: unique slots, ≤ 20, unknown provider invalid, refused entry warned', function () {
    $c = ai_admin();
    $d = $c->json('PUT', '/api/ai/chain', ['chain' => [
        ['provider' => 'anthropic', 'model' => 'claude-haiku-5-5', 'enabled' => true],
        ['provider' => 'groq', 'model' => 'openai/gpt-oss-20b'],
        ['provider' => 'groq', 'model' => 'some/paid-model', 'enabled' => false],
    ]]);
    T::same(['anthropic', 'groq', 'groq'], array_column($d['chain'], 'provider'));
    T::same(['paid', 'free', 'refused'], array_column($d['chain'], 'billing'));
    T::same([true, true, false], array_column($d['chain'], 'enabled'));
    T::same('disabled', $d['chain'][2]['status']);
    T::same(['groq:some/paid-model: Not known to be free on the free plan: it will be skipped'], $d['warnings']);
    T::same(0.0006, $d['chain'][0]['est_answer_usd']);
    T::same('catalog', $d['chain'][0]['price']['source']);

    $dup = $c->json('PUT', '/api/ai/chain', ['chain' => [['provider' => 'groq', 'model' => 'a'], ['provider' => 'groq', 'model' => 'a']]], 422);
    T::true(isset($dup['fields']['chain.1.model']));
    T::true(isset($c->json('PUT', '/api/ai/chain', ['chain' => [['provider' => 'nope', 'model' => 'a']]], 422)['fields']['chain.0.provider']));
    T::true(isset($c->json('PUT', '/api/ai/chain', ['chain' => [['provider' => 'groq', 'model' => 'bad model']]], 422)['fields']['chain.0.model']));
    $long = array_map(static fn (int $i) => ['provider' => 'openai', 'model' => 'm' . $i], range(1, 21));
    T::same(422, $c->call('PUT', '/api/ai/chain', ['chain' => $long])->status);
    T::same(3, count((array) $c->yuzu->settings()->get('chain')), 'nothing saved on errors');

    $reset = $c->json('PUT', '/api/ai/chain', ['chain' => []]);
    T::same(4, count($reset['chain']), '[] restores the default chain');
    T::same([], $c->yuzu->settings()->get('chain'));
});

T::test('admin ai: chain locked by host', function () {
    $c = ai_admin(['config' => ['chain' => [['provider' => 'groq', 'model' => 'openai/gpt-oss-20b']]]]);
    T::true(in_array('chain', $c->json('GET', '/api/ai')['locked'], true));
    $e = $c->json('PUT', '/api/ai/chain', ['chain' => []], 422);
    T::same('Set in the site configuration; change it there.', $e['fields']['chain']);
});

T::test('admin ai: keys/models returns catalog fallback with warning on 401', function () {
    $c = ai_admin();
    $c->json('PUT', '/api/keys', ['provider' => 'openai', 'field' => 'key', 'value' => 'sk-BADKEY000000000001']);
    ai_transport($c)->page('https://api.openai.com/v1/models', '{"error":{"message":"bad key sk-BADKEY000000000001"}}', 401, ['content-type' => 'application/json']);
    $d = $c->json('POST', '/api/keys/models', ['provider' => 'openai', 'refresh' => true]);
    T::same('catalog', $d['source']);
    T::same('auth', $d['status']);
    T::same("Couldn't load the list (bad key). Showing Yuzu's built-in list.", $d['warning']);
    T::same(['gpt-5-nano', 'gpt-4o-mini', 'gpt-5-mini', 'gpt-4.1-mini'], array_column($d['items'], 'id'));
    T::notContains('BADKEY', $c->last->body);
    T::same(422, $c->call('POST', '/api/keys/models', ['provider' => 'nope'])->status);
});

T::test('admin ai: keys/models est_answer_usd, recommended, notes and live list', function () {
    $c = ai_admin();
    $c->json('PUT', '/api/keys', ['provider' => 'openai', 'field' => 'key', 'value' => 'sk-GOODKEY00000000001']);
    ai_transport($c)->page('https://api.openai.com/v1/models', (string) json_encode(['data' => [['id' => 'gpt-5-nano'], ['id' => 'gpt-new-thing'], ['id' => 'text-embedding-3-small']]]), 200, ['content-type' => 'application/json']);
    $d = $c->json('POST', '/api/keys/models', ['provider' => 'openai']);
    T::same('provider', $d['source']);
    T::same(null, $d['warning']);
    T::same(['input_tokens' => 3500, 'output_tokens' => 500], $d['answer_assumption']);
    T::same('2026-12-08', $d['prices_checked']);
    $items = array_column($d['items'], null, 'id');
    T::same(['gpt-5-nano', 'gpt-new-thing'], array_keys($items), 'embeddings dropped');
    // 3500 × 0.05 + 500 × 0.40 = 375 micro-dollars
    T::same(0.000375, $items['gpt-5-nano']['est_answer_usd']);
    T::true($items['gpt-5-nano']['recommended']);
    T::same(null, $items['gpt-new-thing']['price']);
    T::same(null, $items['gpt-new-thing']['est_answer_usd']);

    $s = $c->json('POST', '/api/keys/models', ['provider' => 'sambanova']);
    T::same('no_key', $s['status']);
    T::contains('Preview', (string) $s['items'][0]['note']);
    T::same('free', $s['items'][0]['billing']);
    T::same(0, $s['items'][0]['est_answer_usd']);
    $az = $c->json('POST', '/api/keys/models', ['provider' => 'azure']);
    T::same([], $az['items']);
    T::true(count($az['based_on']) >= 1);
});

T::test('admin ai: keys/test paid uses models list (no completion request seen by the fake transport)', function () {
    // Even with paid AI fully on and legacy allow_paid true, a key test never sends a completion
    $c = ai_admin(['config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae'], 'allow_paid' => true]]);
    ai_paid_on($c);
    $t = ai_transport($c);
    $t->page('https://api.openai.com/v1/models', (string) json_encode(['data' => [['id' => 'gpt-5-nano'], ['id' => 'gpt-4o-mini']]]), 200, ['content-type' => 'application/json']);
    $t->page('https://api.anthropic.com/v1/models?limit=1000', (string) json_encode(['data' => [['id' => 'claude-haiku-5-5', 'display_name' => 'Claude Haiku 5.5']]]), 200, ['content-type' => 'application/json']);
    $c->json('PUT', '/api/keys', ['provider' => 'openai', 'field' => 'key', 'value' => 'sk-PAIDKEY0000000001']);
    $c->json('PUT', '/api/keys', ['provider' => 'anthropic', 'field' => 'key', 'value' => 'sk-ant-PAIDKEY000001']);
    $c->json('PUT', '/api/keys', ['provider' => 'qwen', 'field' => 'key', 'value' => 'sk-QWENKEY00000000001']);
    $c->json('PUT', '/api/ai/chain', ['chain' => [['provider' => 'openai', 'model' => 'gpt-5-nano'], ['provider' => 'anthropic', 'model' => 'claude-haiku-5-5'], ['provider' => 'qwen', 'model' => 'qwen3.7-flash']]]);
    $t->queue = [];
    $t->requests = [];
    $t->fetched = [];

    $o = $c->json('POST', '/api/keys/test', ['provider' => 'openai']);
    T::true($o['result']['ok']);
    T::same('models', $o['result']['checked_via']);
    T::same(2, $o['result']['models']);
    T::same('OpenAI accepted the key (2 models).', $o['result']['message']);
    $a = $c->json('POST', '/api/keys/test', ['provider' => 'anthropic']);
    T::true($a['result']['ok']);
    $q = $c->json('POST', '/api/keys/test', ['provider' => 'qwen']);
    T::false($q['result']['ok']);
    T::same('no_list', $q['result']['status']);
    T::contains('never makes a paid call', $q['result']['message']);

    T::same([], $t->requests, 'no POST (chat/completions or messages) at all');
    T::same(['https://api.openai.com/v1/models', 'https://api.anthropic.com/v1/models?limit=1000'], $t->fetched);
    foreach ($t->fetched as $url) {
        T::notContains('completions', $url);
        T::notContains('messages', $url);
    }
    T::same(0, (int) $c->yuzu->store()->db()->value('SELECT COUNT(*) FROM {ai_usage}'));
    T::same(0, (int) $c->yuzu->store()->db()->value('SELECT COUNT(*) FROM {ai_holds}'));

    // A plan provider on its paid plan and Gemini's region-limited free tier: models list too
    $c->json('PUT', '/api/ai', ['plans' => ['groq' => 'paid']]);
    $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_PLANKEY000000001']);
    $c->json('PUT', '/api/keys', ['provider' => 'gemini', 'field' => 'key', 'value' => 'AIzaGEMINIKEY0000000001']);
    $t->page('https://api.groq.com/openai/v1/models', '{"data":[{"id":"openai/gpt-oss-20b"}]}', 200, ['content-type' => 'application/json']);
    T::same('models', $c->json('POST', '/api/keys/test', ['provider' => 'groq'])['result']['checked_via']);
    $c->json('POST', '/api/keys/test', ['provider' => 'gemini']);
    T::same([], $t->requests, 'still no completion');
});

T::test('admin ai: keys/test answer:true while paid off → paid_off', function () {
    $c = ai_admin();
    $c->json('PUT', '/api/keys', ['provider' => 'openai', 'field' => 'key', 'value' => 'sk-PAIDKEY0000000001']);
    $d = $c->json('POST', '/api/keys/test', ['provider' => 'openai', 'answer' => true], 409);
    T::same('paid_off', $d['error']);
    T::same([], ai_transport($c)->requests);
    T::same(422, $c->call('POST', '/api/keys/test', ['provider' => 'openai', 'answer' => 'yes'])->status);
});

T::test('admin ai: PUT keys custom base_url http refused; azure endpoint pattern; addresses shown in full', function () {
    $c = ai_admin();
    $e = $c->json('PUT', '/api/keys', ['provider' => 'custom', 'field' => 'base_url', 'value' => 'http://llm.example.com/v1'], 422);
    T::same('Use an https:// address', $e['fields']['value']);
    $p = $c->json('PUT', '/api/keys', ['provider' => 'custom', 'field' => 'base_url', 'value' => 'https://10.0.0.5/v1/'], 422);
    T::contains('private network', $p['fields']['value']);
    T::same(null, $c->yuzu->store()->setting('keys.custom.base_url'));

    T::same('Use your Azure endpoint, like https://my-resource.openai.azure.com', $c->json('PUT', '/api/keys', ['provider' => 'azure', 'field' => 'endpoint', 'value' => 'https://evil.example.com'], 422)['fields']['value']);
    $ok = $c->json('PUT', '/api/keys', ['provider' => 'azure', 'field' => 'endpoint', 'value' => 'https://my-resource.openai.azure.com/']);
    T::same('https://my-resource.openai.azure.com', $ok['credential']['masked'], 'stored without the slash and shown in full');

    // dev mode allows a local server; stored normalised with a trailing slash
    $dev = ai_admin(['dev' => true]);
    $d = $dev->json('PUT', '/api/keys', ['provider' => 'custom', 'field' => 'base_url', 'value' => 'http://127.0.0.1:11434/v1']);
    T::same('http://127.0.0.1:11434/v1/', $d['credential']['masked']);
    $keys = array_column($dev->json('GET', '/api/keys')['providers'], null, 'provider');
    T::true($keys['custom']['set_up'], 'custom without a key is set up');
    T::true($keys['custom']['credentials'][1]['optional']);
});

T::test('admin ai: GET keys gallery fields', function () {
    $c = ai_admin();
    $k = $c->json('GET', '/api/keys');
    $by = array_column($k['providers'], null, 'provider');
    T::same(['paid'], $by['anthropic']['tags']);
    T::same(['free', 'paid'], $by['groq']['tags']);
    T::same(['free', 'paid'], $by['openrouter']['tags']);
    T::same('Billed to your Anthropic account.', $by['anthropic']['billed_note']);
    T::same('https://www.anthropic.com/legal/commercial-terms', $by['anthropic']['terms_url']);
    T::same(['paid' => 'claude-haiku-5-5'], $by['anthropic']['recommended']);
    T::same(['EEA', 'UK', 'CH'], $by['gemini']['geo_restricted']);
    T::false($by['qwen']['models_loadable']);
    T::false($by['azure']['models_loadable']);
    T::same(['plan', 'plan', 'plan', 'plan'], [$by['groq']['billing'], $by['cloudflare']['billing'], $by['gemini']['billing'], $by['sambanova']['billing']]);
    T::contains('outside sources', $by['perplexity']['data_note']);
});

T::test('admin ai: overview budget block', function () {
    $c = ai_admin();
    T::same('off', $c->json('GET', '/api/overview')['budget']['state']);
    ai_paid_on($c, 5);
    $c->yuzu->store()->db()->run('INSERT INTO {ai_budget} (month, spent_micros, reserved_micros, updated_at) VALUES (?, ?, 0, ?)', [gmdate('Y-m'), 4_100_000, gmdate('Y-m-d H:i:s')]);
    $fresh = new Yuzu(['secret' => TEST_SECRET, 'database' => $c->yuzu->store()->db(), 'transport' => new FakeTransport(), 'config' => ['hours' => ['timezone' => 'Asia/Dubai']]]);
    $c->yuzu = $fresh;
    $b = $c->json('GET', '/api/overview')['budget'];
    T::same('free_first', $b['mode']);
    T::same('warning', $b['state']);
    T::same(5, $b['monthly_usd']);
    T::same(4.1, $b['spent_usd']);
    T::same(82, $b['percent']);
    T::true($b['confirmed']);
    T::same(gmdate('Y-m-d 00:00:00', gmmktime(0, 0, 0, (int) gmdate('n') + 1, 1)), $b['resets_at']);
    T::contains('04:00 Asia/Dubai', (string) $b['resets_local']);
    // a paid mode without a valid confirmation: state ignores it, the block says so
    $fresh->settings()->save('ai.paid_confirmed', false);
    $b2 = $c->json('GET', '/api/overview')['budget'];
    T::same('warning', $b2['state']);
    T::false($b2['confirmed']);
    T::false($b2['paid_allowed']);
});

T::test('admin ai: usage cost fields and conversations_cost', function () {
    $c = ai_admin();
    $s = $c->yuzu->store();
    $conv = (int) $s->createConversation('ip1', '/', 'en')['id'];
    $s->addMessage($conv, 'user', 'How much is <b>delivery</b>?');
    $mk = function (string $provider, string $billing, int $micros, string $purpose, ?int $conversation, bool $estimated = false) use ($s) {
        $r = new Result();
        $r->provider = $provider;
        $r->model = 'm1';
        $r->status = 'ok';
        $r->ok = true;
        $r->totalTokens = 100;
        $r->billing = $billing;
        $r->costMicros = $micros;
        $r->tokensEstimated = $estimated;
        $s->logUsage($r, $purpose, false, new CallContext($conversation, null, $purpose));
    };
    $mk('anthropic', 'paid', 1500, 'chat', $conv, true);
    $mk('anthropic', 'paid', 500, 'translate', $conv);
    $mk('groq', 'free', 0, 'chat', $conv);

    $d = $c->json('GET', '/api/usage?days=7');
    T::same('USD', $d['currency']);
    T::same(3.6725, $d['aed_rate']);
    T::same('free_only', $d['mode']);
    T::same(0.002, $d['cost']);
    T::same(0.002, $d['totals']['cost_usd']);
    T::same(0.002, $d['days'][6]['cost_usd']);
    $p = array_column($d['providers'], null, 'provider');
    T::same('paid', $p['anthropic']['billing']);
    T::same(0.002, $p['anthropic']['cost_usd']);
    T::same(1, $p['anthropic']['estimated']);
    T::same(0, $p['groq']['cost_usd']);
    $cc = $d['conversations_cost'];
    T::same(1, $cc['conversations']);
    T::same(0.002, $cc['chat_cost_usd']);
    T::same(0.002, $cc['avg_cost_usd']);
    T::same($conv, $cc['top'][0]['id']);
    T::same('How much is <b>delivery</b>?', $cc['top'][0]['first_question'], 'plain text, the panel never parses it');
    T::same(3, $cc['top'][0]['calls']);
    T::same(gmdate('Y-m'), $d['month']['month']);
});

T::test('admin ai: policy text lists paid providers only in paid modes and Gemini with the region note', function () {
    $c = ai_admin();
    $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_POLICYKEY00000001']);
    $c->json('PUT', '/api/keys', ['provider' => 'gemini', 'field' => 'key', 'value' => 'AIzaPOLICYKEY0000000001']);
    $c->json('PUT', '/api/keys', ['provider' => 'deepseek', 'field' => 'key', 'value' => 'sk-POLICYKEY00000001']);
    $c->json('PUT', '/api/ai/chain', ['chain' => [
        ['provider' => 'groq', 'model' => 'openai/gpt-oss-20b'],
        ['provider' => 'gemini', 'model' => 'gemini-3.5-flash-lite'],
        ['provider' => 'deepseek', 'model' => 'deepseek-flash'],
    ]]);
    $free = $c->json('GET', '/api/privacy/policy-text');
    T::contains('Groq', $free['en']);
    T::contains('Google Gemini (only for visitors outside the EEA, the UK and Switzerland)', $free['en']);
    T::notContains('DeepSeek', $free['en']);
    T::contains('process data outside the UAE', $free['en'], 'every provider runs outside the UAE, free ones too');
    T::notContains('DeepSeek', $free['ar']);

    ai_paid_on($c);
    $paid = $c->json('GET', '/api/privacy/policy-text');
    T::contains('DeepSeek', $paid['en']);
    T::contains('Some of these services process data outside the UAE (for example in the United States or China).', $paid['en']);
    T::contains('DeepSeek', $paid['ar']);
    T::contains('خارج دولة الإمارات', $paid['ar']);
    T::same(['Groq', 'Google Gemini', 'DeepSeek'], $c->json('GET', '/api/ai')['providers_used']);
});

T::test('admin ai: CSRF required on PUT ai and PUT ai/chain', function () {
    $c = ai_admin();
    foreach (['/api/ai' => ['mode' => 'free_only'], '/api/ai/chain' => ['chain' => []], '/api/keys/models' => ['provider' => 'openai']] as $path => $body) {
        $method = $path === '/api/keys/models' ? 'POST' : 'PUT';
        T::same(403, $c->call($method, $path, $body, ['x-yuzu-csrf' => null])->status, $path);
        T::same(403, $c->call($method, $path, $body, ['x-yuzu-csrf' => str_repeat('0', 64)])->status, $path);
        T::same(403, $c->call($method, $path, $body, ['origin' => 'https://evil.example'])->status, $path);
    }
    $out = new AiAdmin(make_yuzu(['transport' => new FakeTransport()]));
    $out->cookie = null;
    T::same(401, $out->call('GET', '/api/ai')->status);
    T::same(405, $c->call('POST', '/api/ai', [])->status);
});

T::test('admin ai: keys never returned raw in any new route', function () {
    $c = ai_admin();
    $c->json('PUT', '/api/keys', ['provider' => 'anthropic', 'field' => 'key', 'value' => 'sk-ant-NEVERSHOWNKEY0042']);
    $c->json('PUT', '/api/keys', ['provider' => 'cloudflare', 'field' => 'account', 'value' => str_repeat('cd', 16)]);
    $all = '';
    foreach ([['GET', '/api/keys', null], ['GET', '/api/ai', null], ['POST', '/api/keys/models', ['provider' => 'anthropic']], ['POST', '/api/keys/test', ['provider' => 'anthropic']], ['GET', '/api/overview', null]] as [$m, $p, $b]) {
        $all .= $c->call($m, $p, $b)->body;
    }
    T::notContains('NEVERSHOWNKEY', $all);
    T::notContains(str_repeat('cd', 16), $all);
    T::contains('…0042', $all);
});
