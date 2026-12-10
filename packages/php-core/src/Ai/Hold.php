<?php

declare(strict_types=1);

namespace Yuzu\Ai;

/** Money reserved in the budget for one paid call ({ai_holds} row); settled after the call. */
final class Hold
{
    public function __construct(
        public readonly int $id,
        public readonly string $month,
        public readonly int $micros,
        public readonly string $slot,
    ) {
        if ($id < 1) {
            throw new \InvalidArgumentException('Yuzu: hold id must be positive');
        }
        if (preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $month) !== 1) {
            throw new \InvalidArgumentException('Yuzu: hold month must be YYYY-MM');
        }
        if ($micros < 0) {
            throw new \InvalidArgumentException('Yuzu: hold amount must be >= 0');
        }
    }
}
