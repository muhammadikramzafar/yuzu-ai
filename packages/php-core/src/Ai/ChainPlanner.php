<?php

declare(strict_types=1);

namespace Yuzu\Ai;

/**
 * The order the Router tries chain entries in (spec/v0.2.md 2.2). Pure function, no I/O.
 *
 * | mode       | chat                  | translate, summary, test (helper calls) |
 * |------------|-----------------------|-----------------------------------------|
 * | free_only  | free                  | free                                    |
 * | free_first | free, then paid       | free, then paid                         |
 * | paid_first | paid, then free       | free, then paid (helper calls are small)|
 * | paid_only  | paid                  | paid                                    |
 *
 * Within each group the chain order is kept. An unknown mode is free_only.
 */
final class ChainPlanner
{
    public const MODES = ['free_only', 'free_first', 'paid_first', 'paid_only'];

    /** Any value that is not a known mode reads as free_only (the safe default). */
    public static function mode(mixed $mode): string
    {
        return is_string($mode) && in_array($mode, self::MODES, true) ? $mode : 'free_only';
    }

    /**
     * @param list<ChainEntry> $entries in chain order
     * @return list<ChainEntry>
     */
    public static function order(array $entries, string $mode, string $purpose): array
    {
        $free = [];
        $paid = [];
        foreach ($entries as $entry) {
            if (!$entry instanceof ChainEntry) {
                continue;
            }
            // Only an exact "free" is free; anything else can only be paid
            if ($entry->billing === 'free') {
                $free[] = $entry;
            } else {
                $paid[] = $entry;
            }
        }
        return match (self::mode($mode)) {
            'free_first' => array_merge($free, $paid),
            'paid_first' => $purpose === 'chat' ? array_merge($paid, $free) : array_merge($free, $paid),
            'paid_only' => $paid,
            default => $free,
        };
    }
}
