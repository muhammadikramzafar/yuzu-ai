<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Providers\Result;

/** The default gate: paid calls are never allowed and no money is ever reserved. */
final class NoPaidGate implements BudgetGate
{
    public function paidAllowed(): bool
    {
        return false;
    }

    public function reserve(ChainEntry $entry, int $inputTokens, int $maxOutputTokens): ?Hold
    {
        return null;
    }

    /** Nothing to settle: this gate never hands out a hold. Never throws (it runs in `finally`). */
    public function settle(Hold $hold, Result $result, int $costMicros): void
    {
    }

    public function status(): array
    {
        return [
            'month' => gmdate('Y-m'),
            'budget_micros' => 0,
            'spent_micros' => 0,
            'reserved_micros' => 0,
            'state' => 'off',
            'warned_at' => null,
            'stopped_at' => null,
            'resets_at' => gmdate('Y-m-d H:i:s', gmmktime(0, 0, 0, (int) gmdate('n') + 1, 1, (int) gmdate('Y'))),
        ];
    }
}
