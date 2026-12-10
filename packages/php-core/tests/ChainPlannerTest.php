<?php

declare(strict_types=1);

use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\ChainPlanner;
use Yuzu\Ai\Price;
use Yuzu\Providers\MockProvider;

/** Entries from [slot, billing] pairs (slot "name:model"). @return list<ChainEntry> */
function planner_entries(array $pairs): array
{
    $out = [];
    foreach ($pairs as [$slot, $billing]) {
        [$name] = explode(':', $slot, 2);
        $provider = new ScriptedProvider($name, ['ok']);
        $out[] = new ChainEntry($provider, $billing, $billing === 'paid' ? new Price(1.0, 2.0, 'catalog') : null);
    }
    return $out;
}

/** @param list<ChainEntry> $entries @return list<string> */
function planner_slots(array $entries): array
{
    return array_map(static fn (ChainEntry $e): string => explode(':', $e->slot(), 2)[0] . ':a', $entries);
}

T::test('chain planner: every routing.json chain_order case', function () {
    $cases = routing_fixtures()['chain_order'];
    T::true(count($cases) >= 10, 'fixture cases present');
    foreach ($cases as $case) {
        $entries = planner_entries($case['entries']);
        T::same($case['expected'], planner_slots(ChainPlanner::order($entries, (string) $case['mode'], (string) $case['purpose'])), $case['name']);
    }
});

T::test('chain planner: one case per mode for chat and translate', function () {
    $entries = planner_entries([['p1:a', 'paid'], ['f1:a', 'free'], ['p2:a', 'paid'], ['f2:a', 'free']]);
    $expect = [
        'free_only' => ['chat' => ['f1:a', 'f2:a'], 'translate' => ['f1:a', 'f2:a']],
        'free_first' => ['chat' => ['f1:a', 'f2:a', 'p1:a', 'p2:a'], 'translate' => ['f1:a', 'f2:a', 'p1:a', 'p2:a']],
        'paid_first' => ['chat' => ['p1:a', 'p2:a', 'f1:a', 'f2:a'], 'translate' => ['f1:a', 'f2:a', 'p1:a', 'p2:a']],
        'paid_only' => ['chat' => ['p1:a', 'p2:a'], 'translate' => ['p1:a', 'p2:a']],
    ];
    foreach ($expect as $mode => $byPurpose) {
        foreach ($byPurpose as $purpose => $slots) {
            T::same($slots, planner_slots(ChainPlanner::order($entries, $mode, $purpose)), "$mode / $purpose");
        }
    }
});

T::test('chain planner: stable order within groups', function () {
    $entries = planner_entries([['f3:a', 'free'], ['p3:a', 'paid'], ['f1:a', 'free'], ['p1:a', 'paid'], ['f2:a', 'free'], ['p2:a', 'paid']]);
    T::same(['p3:a', 'p1:a', 'p2:a', 'f3:a', 'f1:a', 'f2:a'], planner_slots(ChainPlanner::order($entries, 'paid_first', 'chat')));
    T::same(['f3:a', 'f1:a', 'f2:a', 'p3:a', 'p1:a', 'p2:a'], planner_slots(ChainPlanner::order($entries, 'paid_first', 'summary')));
});

T::test('chain planner: unknown mode → free_only', function () {
    $entries = planner_entries([['p1:a', 'paid'], ['f1:a', 'free']]);
    foreach (['', 'FREE_FIRST', 'paid', 'paid_only ', 'unknown'] as $mode) {
        T::same(['f1:a'], planner_slots(ChainPlanner::order($entries, $mode, 'chat')), var_export($mode, true));
    }
    T::same('free_only', ChainPlanner::mode(null));
    T::same('free_only', ChainPlanner::mode(true));
    T::same('paid_first', ChainPlanner::mode('paid_first'));
});

T::test('chain planner: pure function, non-entries ignored, mock entries are free', function () {
    $entries = [new ChainEntry(new MockProvider('mock')), 'junk', null];
    $order = ChainPlanner::order($entries, 'paid_only', 'chat');
    T::same([], $order);
    T::same(1, count(ChainPlanner::order($entries, 'free_only', 'chat')));
});
