<?php

declare(strict_types=1);

namespace Yuzu\Ai;

/** A model's price in USD per 1 million tokens, input and output. */
final class Price
{
    public const SOURCES = ['catalog', 'provider', 'owner'];

    /** Sanity cap (USD per 1M tokens), far above any real price; keeps micros() in integer range. */
    public const MAX = 1_000_000.0;

    /**
     * @param 'catalog'|'provider'|'owner' $source
     * @param ?string $checked when the price was last checked (catalog), e.g. "2026-12-01"
     */
    public function __construct(
        public readonly float $input,
        public readonly float $output,
        public readonly string $source,
        public readonly ?string $checked = null,
    ) {
        foreach (['input' => $input, 'output' => $output] as $name => $value) {
            if (!is_finite($value) || $value < 0 || $value > self::MAX) {
                // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- exception messages are never echoed to visitors (the API returns generic errors)
                throw new \InvalidArgumentException('Yuzu: price ' . $name . ' must be a number from 0 to ' . self::MAX);
            }
        }
        if (!in_array($source, self::SOURCES, true)) {
            throw new \InvalidArgumentException('Yuzu: price source must be catalog, provider or owner');
        }
    }

    /**
     * Micro-dollars for $in input and $out output tokens: ceil(in × input + out × output)
     * (USD per 1M tokens × tokens = micro-dollars). Prices are taken to 6 decimals and summed as
     * integers, so float noise (e.g. 1000 × 0.15 = 150.00000000000003) never adds a micro.
     */
    public function micros(int $in, int $out): int
    {
        if ($in < 0 || $out < 0) {
            throw new \InvalidArgumentException('Yuzu: token counts must be >= 0');
        }
        // Units of 1e-6 micro-dollars per token.
        $total = $in * (int) round($this->input * 1_000_000) + $out * (int) round($this->output * 1_000_000);
        if (!is_int($total)) {
            throw new \OverflowException('Yuzu: cost out of range');
        }
        return intdiv($total, 1_000_000) + ($total % 1_000_000 > 0 ? 1 : 0);
    }
}
