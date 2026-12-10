<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

/**
 * Anything that can supply knowledge: the facts list, crawled pages, or a host
 * platform's own data (WordPress posts, Eloquent models, ...).
 */
interface Source
{
    /** @return list<Item> best matches for the question, any order */
    public function search(string $query, ?string $page, string $lang, int $limit): array;
}
