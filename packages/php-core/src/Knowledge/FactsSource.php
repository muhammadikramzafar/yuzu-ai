<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

use Yuzu\Store\Store;

/**
 * The owner's facts and FAQ entries. "Always" facts go into every prompt; the rest
 * are ranked by word overlap with the question. (Week 2 replaces the ranking with
 * full-text search and Arabic normalisation shared with crawled pages.)
 */
final class FactsSource implements Source
{
    public function __construct(private readonly Store $store)
    {
    }

    public function search(string $query, ?string $page, string $lang, int $limit): array
    {
        $words = Tokens::of($query);
        $items = [];
        foreach ($this->store->activeFacts() as $f) {
            $always = (bool) $f['always_include'];
            $score = Tokens::overlap($words, Tokens::of($f['topic'] . ' ' . $f['fact']));
            if (!$always && $score <= 0) {
                continue;
            }
            $items[] = new Item(
                (string) $f['topic'],
                (string) $f['fact'],
                $f['url'] !== null && $f['url'] !== '' ? (string) $f['url'] : null,
                $score + ($always ? 0.5 : 0),
                $always,
                !$always,
            );
        }
        usort($items, static fn (Item $a, Item $b) => $b->score <=> $a->score);
        return array_slice($items, 0, max($limit, count(array_filter($items, static fn (Item $i) => $i->always))));
    }
}
