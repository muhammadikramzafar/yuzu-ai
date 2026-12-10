<?php

declare(strict_types=1);

use Yuzu\Ai\BudgetGate;
use Yuzu\Ai\CallContext;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Hold;
use Yuzu\Ai\NoPaidGate;
use Yuzu\Ai\Price;
use Yuzu\Config\Defaults;
use Yuzu\Providers\MockProvider;
use Yuzu\Providers\Result;

// Step 0 of spec/v0.2.md: the value classes every package codes against.

T::test('CallContext keeps its fields and treats a bad country as unknown', function () {
    $c = new CallContext(42, 'ae', 'chat');
    T::same(42, $c->conversationId);
    T::same('AE', $c->country);
    T::same('chat', $c->purpose);
    $none = new CallContext(null, null, 'summary');
    T::same(null, $none->conversationId);
    T::same(null, $none->country);
    foreach (['', 'T1', 'UAE', ' ', '1A'] as $bad) {
        T::same(null, (new CallContext(1, $bad, 'chat'))->country, 'country ' . var_export($bad, true));
    }
    T::same('EU', (new CallContext(1, 'eu', 'chat'))->country, 'EU is kept (it counts as restricted)');
    T::throws(fn () => new CallContext(0, null, 'chat'), InvalidArgumentException::class);
    T::throws(fn () => new CallContext(-1, null, 'chat'), InvalidArgumentException::class);
    T::throws(fn () => new CallContext(1, null, ''), InvalidArgumentException::class);
    T::throws(fn () => new CallContext(1, null, 'Chat!'), InvalidArgumentException::class);
    T::throws(fn () => new CallContext(1, null, str_repeat('a', 21)), InvalidArgumentException::class);
    T::throws(fn () => (function (CallContext $c) { $c->country = 'AE'; })($none), Error::class);
});

T::test('Price validates and micros() rounds up without float noise', function () {
    $p = new Price(0.15, 0.6, 'catalog', '2026-12-01');
    T::same(0.15, $p->input);
    T::same(0.6, $p->output);
    T::same('catalog', $p->source);
    T::same('2026-12-01', $p->checked);
    T::same(null, (new Price(1, 2, 'owner'))->checked);
    // 1000 × 0.15 = 150.00000000000003 in floats: must be 150, not 151
    T::same(150, $p->micros(1000, 0));
    T::same(750, $p->micros(1000, 1000));
    T::same(0, $p->micros(0, 0));
    T::same(1, $p->micros(1, 0), '0.15 rounds up to 1');
    T::same(1, $p->micros(0, 1), '0.6 rounds up to 1');
    T::same(3, $p->micros(10, 1), '1.5 + 0.6 = 2.1 rounds up to 3');
});

T::test('Price micros() matches ceil(in × input + out × output)', function () {
    $cases = [
        [[3, 15], 1200, 1200, 21600],          // 3600 + 18000
        [[0.075, 0.3], 3, 7, 3],               // 0.225 + 2.1 = 2.325 → 3
        [[2.5, 10], 1_000_000, 0, 2_500_000],  // 1M tokens at $2.50 = $2.50
        [[0, 0], 5000, 5000, 0],
        [[0.0001, 0], 1, 0, 1],                // tiny but above 0 → 1 micro
        [[1000, 1000], 1200, 1200, 2_400_000],
    ];
    foreach ($cases as [[$in, $out], $ti, $to, $expected]) {
        T::same($expected, (new Price($in, $out, 'owner'))->micros($ti, $to), "$in/$out × $ti/$to");
    }
    $p = new Price(1, 1, 'provider');
    T::throws(fn () => $p->micros(-1, 0), InvalidArgumentException::class);
    T::throws(fn () => $p->micros(0, -1), InvalidArgumentException::class);
});

T::test('Price refuses bad values', function () {
    T::throws(fn () => new Price(-0.01, 1, 'catalog'), InvalidArgumentException::class);
    T::throws(fn () => new Price(1, -1, 'catalog'), InvalidArgumentException::class);
    T::throws(fn () => new Price(NAN, 1, 'catalog'), InvalidArgumentException::class);
    T::throws(fn () => new Price(1, INF, 'catalog'), InvalidArgumentException::class);
    T::throws(fn () => new Price(Price::MAX + 1, 1, 'catalog'), InvalidArgumentException::class);
    T::throws(fn () => new Price(1, 1, 'guess'), InvalidArgumentException::class);
    T::throws(fn () => new Price(1, 1, ''), InvalidArgumentException::class);
});

T::test('ChainEntry: bare provider is free and unrestricted; paid needs a price', function () {
    $provider = new MockProvider();
    $e = new ChainEntry($provider);
    T::same('free', $e->billing);
    T::same(null, $e->price);
    T::same([], $e->restrictedRegions);
    T::same($provider->slot(), $e->slot());
    T::same($provider->slot(), $e->label, 'empty label = slot');
    T::true($e->provider === $provider);

    $price = new Price(3, 15, 'catalog');
    $paid = new ChainEntry($provider, 'paid', $price, [], 'Claude Sonnet');
    T::same('paid', $paid->billing);
    T::true($paid->price === $price);
    T::same('Claude Sonnet', $paid->label);

    $geo = new ChainEntry($provider, 'free', null, ['de', 'FR', 'DE', ' gb ']);
    T::same(['DE', 'FR', 'GB'], $geo->restrictedRegions, 'upper-cased, trimmed, unique, a list');

    T::throws(fn () => new ChainEntry($provider, 'paid'), InvalidArgumentException::class);
    T::throws(fn () => new ChainEntry($provider, 'mixed', $price), InvalidArgumentException::class);
    T::throws(fn () => new ChainEntry($provider, 'free', null, ['DEU']), InvalidArgumentException::class);
    T::throws(fn () => new ChainEntry($provider, 'free', null, [49]), InvalidArgumentException::class);
    T::throws(fn () => (function (ChainEntry $c) { $c->billing = 'paid'; })($e), Error::class);
});

T::test('Hold keeps its fields and refuses bad values', function () {
    $h = new Hold(7, '2026-12', 4200, 'openai:gpt-5-mini');
    T::same(7, $h->id);
    T::same('2026-12', $h->month);
    T::same(4200, $h->micros);
    T::same('openai:gpt-5-mini', $h->slot);
    T::same(0, (new Hold(1, '2027-01', 0, 'x:y'))->micros);
    T::throws(fn () => new Hold(0, '2026-12', 1, 'x:y'), InvalidArgumentException::class);
    T::throws(fn () => new Hold(1, '2026-13', 1, 'x:y'), InvalidArgumentException::class);
    T::throws(fn () => new Hold(1, '2026-12-01', 1, 'x:y'), InvalidArgumentException::class);
    T::throws(fn () => new Hold(1, '2026-12', -1, 'x:y'), InvalidArgumentException::class);
    T::throws(fn () => (function (Hold $x) { $x->micros = 0; })($h), Error::class);
});

T::test('NoPaidGate refuses everything', function () {
    $gate = new NoPaidGate();
    T::true($gate instanceof BudgetGate);
    T::false($gate->paidAllowed());
    $entry = new ChainEntry(new MockProvider(), 'paid', new Price(1, 1, 'owner'));
    T::same(null, $gate->reserve($entry, 100, 1200));
    T::same(null, $gate->reserve(new ChainEntry(new MockProvider()), 0, 0));
    $gate->settle(new Hold(1, gmdate('Y-m'), 10, $entry->slot()), new Result(), 10); // no-op, never throws
    $s = $gate->status();
    T::same('off', $s['state']);
    T::same(0, $s['budget_micros']);
    T::same(0, $s['spent_micros']);
    T::same(0, $s['reserved_micros']);
    T::same(gmdate('Y-m'), $s['month']);
    T::same(null, $s['warned_at']);
    T::same(null, $s['stopped_at']);
    T::same(gmdate('Y-m-d H:i:s', gmmktime(0, 0, 0, (int) gmdate('n') + 1, 1, (int) gmdate('Y'))), $s['resets_at']);
    T::same(1, preg_match('/^\d{4}-\d{2}-01 00:00:00$/', $s['resets_at']));
});

T::test('Result: new fields default to a free, uncosted call; billing status is broken', function () {
    $r = new Result();
    T::same(0, $r->costMicros);
    T::false($r->tokensEstimated);
    T::same('free', $r->billing);
    $r->status = 'billing';
    T::true($r->broken());
    T::false($r->transient());
    $u = Result::unavailable('budget');
    T::same('unavailable', $u->status);
    T::same('budget', $u->error);
    T::same(0, $u->costMicros);
});

T::test('Defaults: v0.2 ai and geo tree, no allow_paid default', function () {
    $d = Defaults::all();
    T::false(array_key_exists('allow_paid', $d));
    T::same('free_only', $d['ai']['mode']);
    T::same(['monthly_usd' => 0, 'notify_email' => ''], $d['ai']['budget']);
    T::same(false, $d['ai']['paid_confirmed']);
    T::same(0, $d['ai']['paid_confirmed_budget']);
    T::same(['groq' => 'free', 'cloudflare' => 'free', 'gemini' => 'free', 'sambanova' => 'free'], $d['ai']['plans']);
    T::same([], $d['ai']['prices']);
    T::same(['label' => 'Custom endpoint', 'self_hosted' => false, 'allow_private' => false], $d['ai']['custom']);
    T::same(['trust_cloudflare' => false], $d['geo']);
});

T::test('Free-only guard unchanged without an allow_paid default', function () {
    $yuzu = make_yuzu();
    T::false($yuzu->settings()->strictTrue('allow_paid'), 'unset reads as off');
    T::same(null, $yuzu->settings()->get('allow_paid'));
    foreach ([false, 'true', 1] as $value) {
        T::false(make_yuzu(['config' => ['allow_paid' => $value]])->settings()->strictTrue('allow_paid'), var_export($value, true));
    }
});
