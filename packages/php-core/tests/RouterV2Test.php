<?php

declare(strict_types=1);

use Yuzu\Ai\CallContext;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Cost;
use Yuzu\Ai\Price;
use Yuzu\Ai\Router;
use Yuzu\Config\Defaults;
use Yuzu\Providers\Provider;
use Yuzu\Providers\Result;

/** @return array{0: Router, 1: Yuzu\Store\Store} */
function rv2_router(array $entries, ?FakeGate $gate, string $mode, array $limits = []): array
{
    $store = make_yuzu()->store();
    return [new Router($entries, $store, array_merge(Defaults::all()['limits'], $limits), $gate, $mode), $store];
}

function rv2_paid(Provider $p, float $in = 1.0, float $out = 2.0): ChainEntry
{
    return new ChainEntry($p, 'paid', new Price($in, $out, 'catalog'));
}

function rv2_free(Provider $p): ChainEntry
{
    return new ChainEntry($p);
}

/** A provider answering "ok" with an empty text and no token counts. */
function rv2_empty_answer(string $name): Provider
{
    return new class ($name) implements Provider {
        public int $calls = 0;
        public function __construct(private readonly string $name)
        {
        }
        public function generate(array $messages, array $options = []): Result
        {
            $this->calls++;
            $r = new Result();
            $r->ok = true;
            $r->status = 'ok';
            $r->httpStatus = 200;
            $r->provider = $this->name;
            $r->model = 'm';
            return $r;
        }
        public function slot(): string
        {
            return $this->name . ':m';
        }
        public function provider(): string
        {
            return $this->name;
        }
        public function model(): string
        {
            return 'm';
        }
    };
}

$rv2Messages = [['role' => 'system', 'content' => 'You help.'], ['role' => 'user', 'content' => 'hi']];

T::test('router v2: free_only never calls a paid entry', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['ok']);
    $free = new ScriptedProvider('free', ['rate_limited']);
    $gate = new FakeGate(true, true);
    [$router] = rv2_router([rv2_paid($paid), rv2_free($free)], $gate, 'free_only');
    $r = $router->generate($rv2Messages);
    T::same('rate_limited', $r->status, 'the free failure, not a paid answer');
    T::same(0, $paid->calls);
    T::same([], $gate->reserved, 'no reservation in free_only');
    // Default gate (null = NoPaidGate) and an unknown mode are free_only too
    foreach ([[null, 'paid_first'], [$gate, 'bogus'], [$gate, '']] as [$g, $mode]) {
        [$router] = rv2_router([rv2_paid($paid)], $g, $mode);
        $router->generate($rv2Messages);
    }
    T::same(0, $paid->calls, 'never called without a gate or in an unknown mode');
});

T::test('router v2: paid entry never called without a hold', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['ok']);
    $free = new ScriptedProvider('free', ['ok']);
    $gate = new FakeGate(true, false); // allows paid, but reserve() returns null
    foreach (['free_first', 'paid_first', 'paid_only'] as $mode) {
        [$router] = rv2_router([rv2_paid($paid), rv2_free($free)], $gate, $mode);
        $router->generate($rv2Messages);
    }
    T::same(0, $paid->calls);
    // free_first: the free entry answered first; paid_first and paid_only asked for a hold
    T::same(2, count($gate->reserved), 'asked for a hold when paid was reached');
    T::same([], $gate->settled, 'nothing to settle without a hold');
});

T::test('router v2: paidAllowed false skips paid, free answers (free_first)', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['ok']);
    $free = new ScriptedProvider('free', ['ok']);
    $gate = new FakeGate(false, true); // reserve() would hand out a hold: the Router must not even ask
    [$router] = rv2_router([rv2_paid($paid), rv2_free($free)], $gate, 'free_first');
    T::same('answer from free', $router->generate($rv2Messages)->text);

    $free2 = new ScriptedProvider('free2', ['server_error']);
    [$router] = rv2_router([rv2_free($free2), rv2_paid($paid)], $gate, 'free_first');
    $r = $router->generate($rv2Messages);
    T::same('server_error', $r->status, 'the free failure stands; paid is not tried');
    T::same(0, $paid->calls);
    T::same([], $gate->reserved);
});

T::test('router v2: paid_first: paid answers first; on rate_limited falls back to free', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['ok', 'rate_limited']);
    $free = new ScriptedProvider('free', ['ok']);
    $gate = new FakeGate();
    [$router] = rv2_router([rv2_free($free), rv2_paid($paid)], $gate, 'paid_first');
    T::same('answer from paid', $router->generate($rv2Messages)->text);
    T::same(0, $free->calls);
    T::same('answer from free', $router->generate($rv2Messages)->text);
    T::true($router->restingFor($paid) > 0, 'the rate-limited paid entry rests');
    T::same(2, count($gate->settled), 'both paid calls settled');
    T::same(0, $gate->open());
    T::same('answer from free', $router->generate($rv2Messages)->text, 'resting paid entry skipped');
    T::same(2, $paid->calls);
});

T::test('router v2: paid_only with budget refused → unavailable with reason budget', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['ok']);
    $free = new ScriptedProvider('free', ['ok']);
    [$router] = rv2_router([rv2_free($free), rv2_paid($paid)], new FakeGate(true, false), 'paid_only');
    $r = $router->generate($rv2Messages);
    T::false($r->ok);
    T::same('unavailable', $r->status);
    T::same('budget', $r->error);
    T::same(0, $paid->calls + $free->calls);
    T::true($router->ready(), 'paid_only with a stopped budget still reports ready');

    // Not allowed at all: same answer
    [$router] = rv2_router([rv2_paid($paid)], new FakeGate(false), 'paid_only');
    T::same('budget', $router->generate($rv2Messages)->error);

    // A free entry tried and failed: its failure, not "budget"
    $failing = new ScriptedProvider('failing', ['server_error']);
    [$router] = rv2_router([rv2_paid($paid), rv2_free($failing)], new FakeGate(true, false), 'paid_first');
    T::same('server_error', $router->generate($rv2Messages)->status);
});

T::test('router v2: settle runs when the provider throws', function () use ($rv2Messages) {
    $thrower = new ThrowingProvider('boom');
    $gate = new FakeGate(true, true, 7777);
    [$router, $store] = rv2_router([rv2_paid($thrower)], $gate, 'paid_only');
    T::throws(fn () => $router->generate($rv2Messages), RuntimeException::class);
    T::same(1, $thrower->calls);
    T::same(1, count($gate->settled));
    T::same(0, $gate->open(), 'no hold left open');
    T::same(7777, $gate->settled[0]['cost'], 'no answer known: the full hold');
    T::same('paid', $gate->settled[0]['billing']);
});

T::test('router v2: settle uses Cost::of with the call\'s max output tokens', function () use ($rv2Messages) {
    // Answer with usage missing: input from messageTokens(), output = tokens(text)
    $paid = new ScriptedProvider('paid', ['ok']);
    $gate = new FakeGate();
    [$router] = rv2_router([rv2_paid($paid, 3.0, 15.0)], $gate, 'paid_only');
    $r = $router->generate($rv2Messages);
    $price = new Price(3.0, 15.0, 'catalog');
    T::same($price->micros(Cost::messageTokens($rv2Messages), Cost::tokens('answer from paid')), $gate->settled[0]['cost']);
    T::true($r->tokensEstimated);

    // Empty answer, no counts: output = the max_output_tokens of this call (override included)
    $empty = rv2_empty_answer('empty');
    $gate = new FakeGate(true, true, 999_999);
    [$router] = rv2_router([rv2_paid($empty, 3.0, 15.0)], $gate, 'paid_only');
    $router->generate($rv2Messages, 'translate', ['max_output_tokens' => 300]);
    T::same($price->micros(Cost::messageTokens($rv2Messages), 300), $gate->settled[0]['cost']);
    T::same(['slot' => 'empty:m', 'input' => Cost::messageTokens($rv2Messages), 'max_output' => 300], $gate->reserved[0], 'reserve gets messageTokens and the cap');

    // A failure without an HTTP answer costs the full hold; settled too
    $timeout = new ScriptedProvider('slow', ['timeout']);
    $gate = new FakeGate(true, true, 4321);
    [$router] = rv2_router([rv2_paid($timeout)], $gate, 'paid_only');
    $router->generate($rv2Messages);
    T::same(4321, $gate->settled[0]['cost']);
});

T::test('router v2: daily cap applies to free only', function () use ($rv2Messages) {
    $free = new ScriptedProvider('free', ['ok']);
    $paid = new ScriptedProvider('paid', ['ok']);
    [$router] = rv2_router([rv2_free($free), rv2_paid($paid)], new FakeGate(), 'free_first', ['per_provider_day' => 1]);
    T::same('answer from free', $router->generate($rv2Messages)->text);
    T::same('answer from paid', $router->generate($rv2Messages)->text, 'free capped: paid answers');
    T::same('answer from paid', $router->generate($rv2Messages)->text, 'paid is not capped');
    T::same('answer from paid', $router->generate($rv2Messages)->text);
    T::same(1, $free->calls);
    T::same(3, $paid->calls);
});

T::test('router v2: billing status rests the entry', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['billing']);
    $free = new ScriptedProvider('free', ['ok']);
    $gate = new FakeGate();
    [$router] = rv2_router([rv2_paid($paid), rv2_free($free)], $gate, 'paid_first');
    T::same('answer from free', $router->generate($rv2Messages)->text);
    T::true($router->restingFor($paid) > 3000, 'rests like a broken key');
    $router->generate($rv2Messages);
    T::same(1, $paid->calls, 'skipped while resting');
    T::same(1, count($gate->reserved), 'no reservation for a resting entry');
});

T::test('router v2: within() context reaches nested generate() calls', function () use ($rv2Messages) {
    $free = new ScriptedProvider('free', ['ok']);
    [$router, $store] = rv2_router([rv2_free($free)], null, 'free_only');
    $out = $router->within(new CallContext(7, 'AE', 'chat'), function () use ($router, $rv2Messages) {
        $router->generate($rv2Messages, 'translate');
        // An explicit context wins over the default
        $router->generate($rv2Messages, 'summary', [], new CallContext(8, null, 'summary'));
        return 'done';
    });
    T::same('done', $out);
    $router->generate($rv2Messages, 'chat'); // outside: no context
    $rows = $store->db()->all('SELECT purpose, conversation_id FROM {ai_usage} ORDER BY id');
    T::same([['translate', 7], ['summary', 8], ['chat', null]], array_map(static fn ($r) => [$r['purpose'], $r['conversation_id'] === null ? null : (int) $r['conversation_id']], $rows));

    // Restored even when the callback throws
    T::throws(fn () => $router->within(new CallContext(9, null, 'chat'), function () {
        throw new LogicException('x');
    }), LogicException::class);
    $router->generate($rv2Messages);
    T::same(null, $store->db()->value('SELECT conversation_id FROM {ai_usage} ORDER BY id DESC LIMIT 1'));
});

T::test('router v2: bare Provider in constructor is a free entry', function () use ($rv2Messages) {
    $p = new ScriptedProvider('bare', ['ok']);
    [$router] = rv2_router([$p], new FakeGate(), 'paid_only');
    T::same('free', $router->entries()[0]->billing);
    T::same([], $router->entries()[0]->restrictedRegions);
    T::same(0, $router->count(), 'paid_only has nothing to try');
    $r = $router->generate($rv2Messages);
    T::same('unavailable', $r->status);
    T::true($r->error !== 'budget', 'no paid entry was skipped: not a budget refusal');
    T::same(0, $p->calls);
    [$router] = rv2_router([$p], null, 'free_only');
    T::true($router->generate($rv2Messages)->ok);
    T::throws(fn () => new Router(['nope'], make_yuzu()->store(), []), InvalidArgumentException::class);
});

T::test('router v2: usage row carries cost, billing and conversation id', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['ok']);
    $free = new ScriptedProvider('free', ['ok']);
    $gate = new FakeGate();
    [$router, $store] = rv2_router([rv2_paid($paid), rv2_free($free)], $gate, 'paid_first');
    $router->generate($rv2Messages, 'chat', [], new CallContext(5, 'AE', 'chat'));
    $router->generate($rv2Messages, 'translate', [], new CallContext(5, 'AE', 'chat'));
    $rows = $store->db()->all('SELECT provider, purpose, billing, cost_micros, tokens_estimated, conversation_id FROM {ai_usage} ORDER BY id');
    T::same('paid', $rows[0]['provider']);
    T::same('paid', $rows[0]['billing']);
    T::same($gate->settled[0]['cost'], (int) $rows[0]['cost_micros']);
    T::true((int) $rows[0]['cost_micros'] > 0);
    T::same(1, (int) $rows[0]['tokens_estimated']);
    T::same(5, (int) $rows[0]['conversation_id']);
    // The helper call went to the free entry: cost 0, billing free
    T::same(['free', 'translate', 'free', 0, 0, 5], [$rows[1]['provider'], $rows[1]['purpose'], $rows[1]['billing'], (int) $rows[1]['cost_micros'], (int) $rows[1]['tokens_estimated'], (int) $rows[1]['conversation_id']]);
});

T::test('router v2: helper calls in paid_first try free models first', function () use ($rv2Messages) {
    $paid = new ScriptedProvider('paid', ['ok']);
    $free = new ScriptedProvider('free', ['ok']);
    $gate = new FakeGate();
    [$router] = rv2_router([rv2_paid($paid), rv2_free($free)], $gate, 'paid_first');
    foreach (['translate', 'summary', 'test'] as $purpose) {
        T::same('answer from free', $router->generate($rv2Messages, $purpose)->text, $purpose);
    }
    T::same(0, $paid->calls, 'helper calls answered by the free entry');
    T::same([], $gate->reserved, 'no money reserved for them');
    T::same(['paid', 'free'], array_map(static fn ($e) => $e->provider->provider(), $router->plan('chat')));
    T::same(['free', 'paid'], array_map(static fn ($e) => $e->provider->provider(), $router->plan('translate')));
    // The chat itself goes to paid first
    T::same('answer from paid', $router->generate($rv2Messages, 'chat')->text);
    // A helper call reaches paid only when the free entry can't answer
    $busy = new ScriptedProvider('busy', ['rate_limited']);
    [$router] = rv2_router([rv2_paid($paid), rv2_free($busy)], $gate, 'paid_first');
    T::same('answer from paid', $router->generate($rv2Messages, 'translate')->text);
    T::same(1, $busy->calls);
});

T::test('router v2: free_only behaves as v0.1 (order, caps, rows with cost 0)', function () use ($rv2Messages) {
    $a = new ScriptedProvider('a', ['rate_limited'], 90);
    $b = new ScriptedProvider('b', ['ok']);
    $p = new ScriptedProvider('p', ['ok']);
    [$router, $store] = rv2_router([rv2_paid($p), rv2_free($a), rv2_free($b)], new FakeGate(), 'free_only');
    T::same('answer from b', $router->generate($rv2Messages)->text);
    T::same(2, $router->count(), 'paid entries are not counted in free_only');
    T::same(['a', 'b'], array_map(static fn ($e) => $e->provider->provider(), $router->plan()));
    $rows = $store->db()->all('SELECT provider, status, fallback_used, billing, cost_micros FROM {ai_usage} ORDER BY id');
    T::same([['a', 'rate_limited', 0, 'free', 0], ['b', 'ok', 1, 'free', 0]], array_map(static fn ($r) => [$r['provider'], $r['status'], (int) $r['fallback_used'], $r['billing'], (int) $r['cost_micros']], $rows));
    T::same(0, $p->calls);
});

// ---- Yuzu wiring: the free-only guard end to end, legacy allow_paid, P4 hooks

const RV2_FREE = ['provider' => 'groq', 'model' => 'openai/gpt-oss-20b'];
const RV2_PAID = ['provider' => 'openai', 'model' => 'gpt-5-nano'];

/** A Yuzu with a groq (free) and an openai (paid) key, chain [paid, free]. @return array{0: Yuzu\Yuzu, 1: FakeTransport} */
function rv2_yuzu(array $config = [], array $options = []): array
{
    $t = new FakeTransport();
    $yuzu = make_yuzu(array_merge([
        'transport' => $t,
        'keys' => ['groq' => ['key' => 'groq-test-key'], 'openai' => ['key' => 'sk-test-openai-key']],
        'config' => Yuzu\Config\Settings::merge([
            'site' => ['name' => 'Test Site', 'url' => 'https://example.ae'],
            'chain' => [RV2_PAID, RV2_FREE],
        ], $config),
    ], $options));
    return [$yuzu, $t];
}

/** Paid mode fully set up in host config: mode, budget and confirmation. */
function rv2_paid_config(string $mode = 'paid_first', array $extra = []): array
{
    return Yuzu\Config\Settings::merge(['ai' => ['mode' => $mode, 'paid_confirmed' => true, 'budget' => ['monthly_usd' => 5]]], $extra);
}

/** @return list<string> */
function rv2_hosts(FakeTransport $t): array
{
    return array_map(static fn (array $r): string => str_contains($r['url'], 'openai.com') ? 'openai' : (str_contains($r['url'], 'groq') ? 'groq' : $r['url']), $t->requests);
}

T::test('yuzu wiring: default free_only is the v0.1 chain; paid entries listed but never called', function () use ($rv2Messages) {
    [$yuzu, $t] = rv2_yuzu();
    T::same('free_only', $yuzu->aiMode());
    $entries = $yuzu->chainEntries();
    T::same(['openai:gpt-5-nano' => 'paid', 'groq:openai/gpt-oss-20b' => 'free'], array_combine(array_map(static fn ($e) => $e->slot(), $entries), array_map(static fn ($e) => $e->billing, $entries)));
    // The same providers and order v0.1's build() gave (free only)
    $v01 = (new Yuzu\Providers\Catalog())->build([RV2_PAID, RV2_FREE], ['groq' => ['key' => 'k'], 'openai' => ['key' => 'k']], $t, false);
    T::same(array_map(static fn ($p) => $p->slot(), $v01), array_map(static fn ($p) => $p->slot(), $yuzu->providers()));
    T::same(1, $yuzu->router()->count());
    $t->push(200, FakeTransport::ok('free answer'));
    T::same('free answer', $yuzu->router()->generate($rv2Messages)->text);
    T::same(['groq'], rv2_hosts($t));
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {ai_holds}'));
});

T::test('yuzu wiring: allow_paid true alone does not enable paid', function () use ($rv2Messages) {
    $log = tempnam(sys_get_temp_dir(), 'yuzu');
    $saved = ini_set('error_log', $log);
    try {
        [$yuzu, $t] = rv2_yuzu(['allow_paid' => true]);
        T::same('free_only', $yuzu->aiMode());
        T::false($yuzu->budget()->paidAllowed());
        $t->push(200, FakeTransport::ok('free answer'));
        $yuzu->router()->generate($rv2Messages);
        T::same(['groq'], rv2_hosts($t));
        // With a paid mode but no budget or confirmation: still never called
        [$yuzu, $t] = rv2_yuzu(['allow_paid' => true, 'ai' => ['mode' => 'paid_only']]);
        T::same('paid_only', $yuzu->aiMode());
        $r = $yuzu->router()->generate($rv2Messages);
        T::same('budget', $r->error);
        T::same([], $t->requests);
        // Said once (a month) per site, not on every request
        $said = substr_count((string) file_get_contents($log), 'allow_paid is replaced by ai.mode');
        T::true($said >= 1, 'the notice was logged');
        $again = new Yuzu\Yuzu(['secret' => TEST_SECRET, 'database' => $yuzu->store()->db(), 'config' => ['allow_paid' => true]]);
        $again->router();
        T::same($said, substr_count((string) file_get_contents($log), 'allow_paid is replaced by ai.mode'), 'not again for the same site');
    } finally {
        ini_set('error_log', (string) $saved);
        @unlink($log);
    }
});

T::test('yuzu wiring: allow_paid false locks free_only', function () use ($rv2Messages) {
    foreach ([false, 'false', 0] as $lock) {
        [$yuzu, $t] = rv2_yuzu(rv2_paid_config('paid_only', ['allow_paid' => $lock]));
        T::same('free_only', $yuzu->aiMode(), var_export($lock, true));
        T::same('free_only', $yuzu->router()->mode());
        $t->push(200, FakeTransport::ok('free answer'));
        T::same('free answer', $yuzu->router()->generate($rv2Messages)->text);
        T::same(['groq'], rv2_hosts($t));
    }
    // Saved in the panel, a false locks too
    [$yuzu] = rv2_yuzu(rv2_paid_config('paid_only'));
    $yuzu->settings()->save('allow_paid', false);
    T::same('free_only', $yuzu->settings()->aiMode());
});

T::test('yuzu wiring: a paid call runs only under a budget hold, settled after', function () use ($rv2Messages) {
    [$yuzu, $t] = rv2_yuzu(rv2_paid_config('paid_first'));
    T::true($yuzu->budget()->paidAllowed());
    $t->push(200, ['choices' => [['message' => ['content' => 'paid answer'], 'finish_reason' => 'stop']], 'usage' => ['prompt_tokens' => 1000, 'completion_tokens' => 1000]]);
    $r = $yuzu->router()->generate($rv2Messages, 'chat', [], new Yuzu\Ai\CallContext(3, 'AE', 'chat'));
    T::same('paid answer', $r->text);
    T::same(['openai'], rv2_hosts($t));
    $db = $yuzu->store()->db();
    T::same(0, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'), 'hold settled');
    $micros = (new Yuzu\Ai\Price(0.05, 0.4, 'catalog'))->micros(1000, 1000);
    T::same($micros, (int) $db->value('SELECT spent_micros FROM {ai_budget}'));
    T::same(0, (int) $db->value('SELECT reserved_micros FROM {ai_budget}'));
    T::same(['paid', $micros, 3], array_values(array_map('intval_or_string', $db->all('SELECT billing, cost_micros, conversation_id FROM {ai_usage}')[0])));
    // The paid request body carries no country either
    T::notContains('country', strtolower((string) json_encode($t->requests)));

    // Budget used up: no hold, no call; free answers in paid_first
    $db->run('UPDATE {ai_budget} SET spent_micros = 5000000');
    $t->requests = [];
    $t->push(200, FakeTransport::ok('free answer'));
    $yuzu2 = new Yuzu\Yuzu(['secret' => TEST_SECRET, 'database' => $db, 'transport' => $t, 'keys' => ['groq' => ['key' => 'g'], 'openai' => ['key' => 'sk-o']], 'config' => ['chain' => [RV2_PAID, RV2_FREE]] + rv2_paid_config('paid_first')]);
    T::same('free answer', $yuzu2->router()->generate($rv2Messages)->text);
    T::same(['groq'], rv2_hosts($t));
});

function intval_or_string(mixed $v): int|string
{
    return is_numeric($v) ? (int) $v : (string) $v;
}

T::test('yuzu wiring: hooks for the panel', function () {
    [$yuzu] = rv2_yuzu(rv2_paid_config('free_first', ['ai' => ['custom' => ['label' => 'Office AI']]]));
    T::true($yuzu->router() === $yuzu->router(), 'router is built once');
    T::same('free_first', $yuzu->router()->mode());
    T::true($yuzu->budget() instanceof Yuzu\Ai\BudgetGate);
    T::true($yuzu->budget() === $yuzu->budget());
    T::same('ok', $yuzu->budget()->status()['state']);
    T::true($yuzu->modelLister() instanceof Yuzu\Providers\ModelLister);
    T::true($yuzu->endpointGuard() instanceof Yuzu\Providers\EndpointGuard);
    T::same(['groq:openai/gpt-oss-20b', 'openai:gpt-5-nano'], array_map(static fn ($e) => $e->slot(), $yuzu->router()->plan()));
    $labels = $yuzu->enabledProviderLabels();
    T::same(2, count($labels));
    T::same((string) $yuzu->catalog()->provider('openai')['label'], $labels[1]);
    // free_only: paid providers are not "enabled"
    [$free] = rv2_yuzu();
    T::same([(string) $free->catalog()->provider('groq')['label']], $free->enabledProviderLabels());
    // paid_only: only paid
    [$paidOnly] = rv2_yuzu(rv2_paid_config('paid_only'));
    T::same([(string) $paidOnly->catalog()->provider('openai')['label']], $paidOnly->enabledProviderLabels());
    T::same(['openai:gpt-5-nano'], array_map(static fn ($p) => $p->slot(), $paidOnly->providers()));
});

T::test('yuzu wiring: credentials by catalog field list', function () {
    putenv('YUZU_AZURE_ENDPOINT=https://acme.openai.azure.com/');
    try {
        [$yuzu] = rv2_yuzu([], ['keys' => ['azure' => ['key' => 'az-key', 'nope' => 'x'], 'groq' => ['key' => 'g', 'account' => 'not-a-field']]]);
        $creds = $yuzu->settings()->credentials($yuzu->catalog()->providerFields());
        T::same('az-key', $creds['azure']['key']);
        T::same('https://acme.openai.azure.com/', $creds['azure']['endpoint']);
        T::false(isset($creds['azure']['nope']));
        T::false(isset($creds['groq']['account']), 'only the catalog fields');
        // v0.1 form: a list of names reads key and account
        T::same(['key' => 'g', 'account' => 'not-a-field'], $yuzu->settings()->credentials(['groq'])['groq']);
    } finally {
        putenv('YUZU_AZURE_ENDPOINT');
    }
});

T::test('yuzu wiring: cleanup sweeps stale holds', function () {
    [$yuzu] = rv2_yuzu(rv2_paid_config('paid_first', ['limits' => ['total_timeout' => 40]]));
    $db = $yuzu->store()->db();
    $month = gmdate('Y-m');
    $db->insert('ai_budget', ['month' => $month, 'spent_micros' => 0, 'reserved_micros' => 900, 'updated_at' => Yuzu\Store\Database::now()]);
    $db->insert('ai_holds', ['month' => $month, 'slot' => 'openai:gpt-5-nano', 'micros' => 900, 'created_at' => time() - 600]);
    $db->insert('ai_holds', ['month' => $month, 'slot' => 'openai:gpt-5-nano', 'micros' => 50, 'created_at' => time()]);
    $db->run('UPDATE {ai_budget} SET reserved_micros = 950');
    $yuzu->cleanup();
    T::same(1, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'), 'the fresh hold stays');
    T::same(900, (int) $db->value('SELECT spent_micros FROM {ai_budget}'), 'stale hold counted as spent in full');
    T::same(50, (int) $db->value('SELECT reserved_micros FROM {ai_budget}'));
});
