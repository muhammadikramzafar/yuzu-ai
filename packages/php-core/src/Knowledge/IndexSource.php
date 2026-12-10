<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

use Yuzu\Support\Text;

/**
 * Searches the site index (crawled pages). When the question is in one language and the
 * pages are mostly in the other, and the direct search finds little, the question is
 * translated and searched again.
 */
final class IndexSource implements Source
{
    /** Below this best score the direct search counts as "found little". */
    private const GOOD_ENOUGH = 0.6;

    public function __construct(private readonly Index $index, private readonly ?QueryTranslator $translator = null)
    {
    }

    public function search(string $query, ?string $page, string $lang, int $limit): array
    {
        $items = $this->index->search($query, $limit);
        $best = $items !== [] ? $items[0]->score : 0.0;

        if ($this->translator === null || $best >= self::GOOD_ENOUGH) {
            return $items;
        }

        $queryLang = Text::isArabic($query) ? 'ar' : 'en';
        $other = $queryLang === 'ar' ? 'en' : 'ar';
        if (!$this->hasPagesIn($other)) {
            return $items;
        }

        $translated = $this->translator->translate($query, $other);
        if ($translated === null) {
            return $items;
        }

        $seen = [];
        foreach ($items as $item) {
            $seen[$item->url . "\n" . $item->text] = true;
        }
        foreach ($this->index->search($translated, $limit) as $item) {
            $key = $item->url . "\n" . $item->text;
            if (!isset($seen[$key])) {
                $seen[$key] = true;
                $items[] = $item;
            }
        }
        usort($items, static fn (Item $a, Item $b) => $b->score <=> $a->score);
        return array_slice($items, 0, $limit);
    }

    private function hasPagesIn(string $lang): bool
    {
        foreach ($this->index->stats()['languages'] as $code => $count) {
            $code = substr(strtolower((string) $code), 0, 2);
            // Pages without a lang attribute are most often English
            if ($count > 0 && ($code === $lang || ($code === '' && $lang === 'en'))) {
                return true;
            }
        }
        return false;
    }
}
