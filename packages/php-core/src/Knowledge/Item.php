<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

/** One piece of site knowledge offered to the AI. */
final class Item
{
    public function __construct(
        public readonly string $title,
        public readonly string $text,
        public readonly ?string $url = null,
        /** Higher is more relevant; items with always=true are included first regardless. */
        public readonly float $score = 0.0,
        public readonly bool $always = false,
        /** Offer the URL as a link chip under the answer. */
        public readonly bool $linkable = true,
        /** The section heading inside the page, when known (shown in the admin search preview). */
        public readonly string $heading = '',
    ) {
    }
}
