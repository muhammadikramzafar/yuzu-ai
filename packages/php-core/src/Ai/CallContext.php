<?php

declare(strict_types=1);

namespace Yuzu\Ai;

/**
 * Who a generate() call is for: the conversation (for usage rows), the visitor's country (for
 * geo routing only: never stored, never sent to a provider) and the purpose.
 */
final class CallContext
{
    public readonly ?int $conversationId;
    /** ISO 3166-1 alpha-2, upper case, or null when unknown (unknown counts as restricted). */
    public readonly ?string $country;
    public readonly string $purpose;

    public function __construct(?int $conversationId, ?string $country, string $purpose)
    {
        if ($conversationId !== null && $conversationId < 1) {
            throw new \InvalidArgumentException('Yuzu: conversation id must be positive or null');
        }
        if (preg_match('/^[a-z][a-z_]{0,19}$/', $purpose) !== 1) {
            throw new \InvalidArgumentException('Yuzu: invalid call purpose');
        }
        // Anything that is not two letters is "unknown", the safe default (Geo::normalise() does the full job).
        $code = $country === null ? '' : strtoupper(trim($country));
        $this->conversationId = $conversationId;
        $this->country = preg_match('/^[A-Z]{2}$/', $code) === 1 ? $code : null;
        $this->purpose = $purpose;
    }
}
