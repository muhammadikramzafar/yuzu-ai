<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

/**
 * Search synonyms (from the business pack): "jvc" = "jumeirah village circle" = "قرية جميرا الدائرية".
 * Used on the query side only. A query term (or a run of terms such as "dubai marina") that
 * matches one entry becomes one query *group* whose alternatives are all the group's entries,
 * so expanding a query never dilutes how much of the question a page covers.
 */
final class Synonyms
{
    /** @var list<list<list<string>>>|null groups => alternatives => terms */
    private ?array $groups = null;

    /** @param list<list<string>> $raw groups of equivalent phrases, any language */
    public function __construct(private readonly array $raw = [])
    {
    }

    /**
     * Query terms grouped: each group is a list of alternatives, each alternative a list of terms
     * that must all be present. Without synonyms every term is its own group: [[[term]], ...].
     *
     * @param list<string> $queryTerms unique terms in question order (Tokens::of)
     * @return list<list<list<string>>>
     */
    public function expand(array $queryTerms): array
    {
        $groups = $this->groups();
        $n = count($queryTerms);
        $taken = array_fill(0, $n, false);
        $found = []; // start position => group alternatives

        // Every (group, entry) that matches a run of query terms; longest entries win
        $candidates = [];
        foreach ($groups as $g => $alternatives) {
            foreach ($alternatives as $alt) {
                $len = count($alt);
                for ($i = 0; $i + $len <= $n; $i++) {
                    if (array_slice($queryTerms, $i, $len) === $alt) {
                        $candidates[] = [$len, $i, $g];
                    }
                }
            }
        }
        usort($candidates, static fn (array $a, array $b) => [$b[0], $a[1]] <=> [$a[0], $b[1]]);
        foreach ($candidates as [$len, $start, $g]) {
            for ($k = $start; $k < $start + $len; $k++) {
                if ($taken[$k]) {
                    continue 2;
                }
            }
            for ($k = $start; $k < $start + $len; $k++) {
                $taken[$k] = true;
            }
            $found[$start] = $groups[$g];
        }

        $out = [];
        for ($i = 0; $i < $n; $i++) {
            if (isset($found[$i])) {
                $out[] = $found[$i];
            } elseif (!$taken[$i]) {
                $out[] = [[$queryTerms[$i]]];
            }
        }
        return $out;
    }

    /** @return list<list<list<string>>> */
    private function groups(): array
    {
        if ($this->groups !== null) {
            return $this->groups;
        }
        $groups = [];
        foreach ($this->raw as $entries) {
            $alternatives = [];
            foreach ((array) $entries as $entry) {
                $terms = is_string($entry) ? Tokens::of($entry) : [];
                if ($terms !== [] && !in_array($terms, $alternatives, true)) {
                    $alternatives[] = $terms;
                }
            }
            if (count($alternatives) >= 2) {
                $groups[] = $alternatives;
            }
        }
        return $this->groups = $groups;
    }
}
