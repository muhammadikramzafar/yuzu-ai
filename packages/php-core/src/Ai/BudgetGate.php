<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Providers\Result;

/**
 * The Router's only way to a paid call (spec v0.2, sections 0 and 3.6): paidAllowed() checks
 * mode, host lock, budget and confirmation; reserve() takes the money atomically. A paid entry
 * is called only while the Router holds a Hold for it.
 */
interface BudgetGate
{
    public function paidAllowed(): bool;

    /** null = no room in the budget (or paid not allowed): the entry is skipped. */
    public function reserve(ChainEntry $entry, int $inputTokens, int $maxOutputTokens): ?Hold;

    /** Releases the hold and records the real cost. Called in `finally`, even when the provider threw. */
    public function settle(Hold $hold, Result $result, int $costMicros): void;

    /** @return array{month: string, budget_micros: int, spent_micros: int, reserved_micros: int, state: 'off'|'ok'|'warning'|'stopped', warned_at: ?string, stopped_at: ?string, resets_at: string} */
    public function status(): array;
}
