<?php

declare(strict_types=1);

use Yuzu\Providers\Catalog;

T::test('spec copies in resources/ match spec/', function () {
    $root = dirname(__DIR__, 3);
    foreach (['providers.json', 'prompts/system.txt'] as $f) {
        T::same(file_get_contents("$root/spec/$f"), file_get_contents(dirname(__DIR__) . "/resources/$f"), "$f is out of date, run php tools/sync-spec.php");
    }
});

T::test('free guard follows the spec fixtures', function () {
    $catalog = new Catalog();
    foreach (fixtures()['free_guard'] as $case) {
        $extra = $case['extra'] ?? (($catalog->model($case['provider'], $case['model']) ?? [])['extra'] ?? null);
        T::same($case['allowed'], $catalog->allowed($case['provider'], $case['model'], $case['allow_paid'], $extra), $case['name']);
    }
});

T::test('every model in the default chain is free', function () {
    $catalog = new Catalog();
    foreach ($catalog->defaultChain() as $e) {
        T::true($catalog->isFree($e['provider'], $e['model']), $e['provider'] . ':' . $e['model'] . ' must be free');
    }
});

T::test('build skips providers without keys, quietly', function () {
    $catalog = new Catalog();
    $skipped = [];
    $list = $catalog->build($catalog->defaultChain(), [], new FakeTransport(), false, $skipped);
    T::same([], $list);
    T::same([], $skipped);
});

T::test('build uses groq twice with one key, in chain order', function () {
    $catalog = new Catalog();
    $list = $catalog->build($catalog->defaultChain(), ['groq' => ['key' => 'gsk_test']], new FakeTransport(), false);
    T::same(['groq:openai/gpt-oss-20b', 'groq:openai/gpt-oss-120b'], array_map(fn ($p) => $p->slot(), $list));
});

T::test('cloudflare needs a valid 32-hex account id', function () {
    $catalog = new Catalog();
    $chain = [['provider' => 'cloudflare', 'model' => '@cf/openai/gpt-oss-120b']];
    $skipped = [];
    T::same([], $catalog->build($chain, ['cloudflare' => ['key' => 'k', 'account' => '../../evil']], new FakeTransport(), false, $skipped));
    T::contains('account ID', $skipped[0]);

    $t = new FakeTransport();
    $t->push(200, FakeTransport::ok('hi'));
    $list = $catalog->build($chain, ['cloudflare' => ['key' => 'k', 'account' => str_repeat('a1', 16)]], $t, false);
    T::same(1, count($list));
    $list[0]->generate([['role' => 'user', 'content' => 'x']]);
    T::same('https://api.cloudflare.com/client/v4/accounts/' . str_repeat('a1', 16) . '/ai/v1/chat/completions', $t->requests[0]['url']);
});

T::test('gemini (region-restricted free tier) is never used without geo routing', function () {
    $catalog = new Catalog();
    $skipped = [];
    $list = $catalog->build([['provider' => 'gemini', 'model' => 'gemini-3.5-flash-lite']], ['gemini' => ['key' => 'k']], new FakeTransport(), false, $skipped);
    T::same([], $list);
    T::contains('region-restricted', $skipped[0]);
});

T::test('a disabled chain entry and duplicates are skipped', function () {
    $catalog = new Catalog();
    $chain = [
        ['provider' => 'groq', 'model' => 'openai/gpt-oss-20b', 'enabled' => false],
        ['provider' => 'groq', 'model' => 'openai/gpt-oss-120b'],
        ['provider' => 'groq', 'model' => 'openai/gpt-oss-120b'],
    ];
    $list = $catalog->build($chain, ['groq' => ['key' => 'k']], new FakeTransport(), false);
    T::same(['groq:openai/gpt-oss-120b'], array_map(fn ($p) => $p->slot(), $list));
});

T::test('a paid model in the chain is refused while paid AI is off', function () {
    $catalog = new Catalog();
    $skipped = [];
    $list = $catalog->build([['provider' => 'groq', 'model' => 'some-paid-model']], ['groq' => ['key' => 'k']], new FakeTransport(), false, $skipped);
    T::same([], $list);
    T::contains('not known to be free', $skipped[0]);
});
