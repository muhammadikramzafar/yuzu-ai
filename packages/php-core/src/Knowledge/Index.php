<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

use Yuzu\Store\Database;

/**
 * The site's searchable knowledge: documents (pages) split into chunks, with a word
 * index scored by BM25. Works the same on SQLite and MySQL, and handles Arabic the
 * same way as English, because terms come from Tokens (normalised and stemmed).
 */
final class Index
{
    private const MAX_CHUNK_CHARS = 4000;

    public function __construct(private readonly Database $db, private ?Synonyms $synonyms = null)
    {
    }

    /** Search synonyms (from the business pack), applied to questions only. */
    public function setSynonyms(?Synonyms $synonyms): void
    {
        $this->synonyms = $synonyms;
    }

    /**
     * Adds or replaces a document. Unchanged content (same hash) is left alone.
     *
     * @param list<array{heading?: string, text: string}> $chunks
     * @return int document id
     */
    public function put(string $url, string $title, ?string $lang, array $chunks, string $source = 'crawl', ?string $description = null): int
    {
        $title = mb_substr(trim($title), 0, 255);
        $clean = [];
        foreach ($chunks as $c) {
            $text = trim((string) ($c['text'] ?? ''));
            if ($text !== '') {
                $clean[] = ['heading' => mb_substr(trim((string) ($c['heading'] ?? '')), 0, 255), 'text' => mb_substr($text, 0, self::MAX_CHUNK_CHARS)];
            }
        }
        $hash = hash('sha256', (string) json_encode([$title, $lang, $description, $clean], JSON_UNESCAPED_UNICODE));
        $now = Database::now();

        $existing = $this->db->one('SELECT id, content_hash FROM {documents} WHERE url = ?', [$url]);
        if ($existing !== null && $existing['content_hash'] === $hash) {
            $this->db->run("UPDATE {documents} SET fetched_at = ?, status = 'ok', error = NULL WHERE id = ?", [$now, $existing['id']]);
            return (int) $existing['id'];
        }

        return (int) $this->db->transaction(function (Database $db) use ($existing, $url, $title, $lang, $clean, $source, $description, $hash, $now) {
            if ($existing !== null) {
                $id = (int) $existing['id'];
                $db->run('DELETE FROM {chunks} WHERE document_id = ?', [$id]); // terms go with them (cascade)
                $db->run(
                    "UPDATE {documents} SET title = ?, description = ?, lang = ?, source = ?, content_hash = ?, status = 'ok', error = NULL, fetched_at = ? WHERE id = ?",
                    [$title, $description !== null ? mb_substr($description, 0, 500) : null, $lang, $source, $hash, $now, $id]
                );
            } else {
                $id = $db->insert('documents', [
                    'url' => mb_substr($url, 0, 500),
                    'title' => $title,
                    'description' => $description !== null ? mb_substr($description, 0, 500) : null,
                    'lang' => $lang,
                    'source' => $source,
                    'content_hash' => $hash,
                    'status' => 'ok',
                    'fetched_at' => $now,
                    'created_at' => $now,
                ]);
            }

            foreach ($clean as $seq => $c) {
                // The title and heading count towards every chunk of the page
                $terms = Tokens::terms($title . ' ' . $c['heading'] . ' ' . $c['text']);
                $chunkId = $db->insert('chunks', [
                    'document_id' => $id,
                    'seq' => $seq,
                    'heading' => $c['heading'],
                    'text' => $c['text'],
                    'length' => array_sum($terms),
                ]);
                if ($terms !== []) {
                    $this->insertTerms($db, $chunkId, $terms);
                }
            }
            return $id;
        });
    }

    public function remove(string $url): void
    {
        $this->db->run('DELETE FROM {documents} WHERE url = ?', [$url]);
    }

    /**
     * Deletes documents of a source that were not seen in the latest crawl.
     *
     * @param list<string> $keepUrls
     */
    public function removeExcept(array $keepUrls, string $source = 'crawl'): int
    {
        $keep = array_flip($keepUrls);
        $removed = 0;
        foreach ($this->db->all('SELECT id, url FROM {documents} WHERE source = ?', [$source]) as $row) {
            if (!isset($keep[$row['url']])) {
                $this->db->run('DELETE FROM {documents} WHERE id = ?', [$row['id']]);
                $removed++;
            }
        }
        return $removed;
    }

    /**
     * Best chunks for a question, at most $perDocument per page.
     *
     * Each question term is a group; with synonyms, a group has alternatives ("jvc" or
     * "jumeirah village circle"), and a chunk covers the group when it has every term of one
     * alternative. The group's BM25 share is its best alternative's.
     *
     * @return list<Item> score = 0.7 x share of question groups matched + 0.3 x relative BM25
     */
    public function search(string $query, int $limit = 8, int $perDocument = 2): array
    {
        $groups = $this->groups(Tokens::of($query));
        if ($groups === []) {
            return [];
        }
        $qTerms = [];
        foreach ($groups as $alternatives) {
            foreach ($alternatives as $alt) {
                foreach ($alt as $t) {
                    $qTerms[$t] = true;
                }
            }
        }
        $qTerms = array_map('strval', array_keys($qTerms));
        $total = (int) $this->db->value('SELECT COUNT(*) FROM {chunks}');
        if ($total === 0) {
            return [];
        }
        $avgLen = max(1.0, (float) $this->db->value('SELECT AVG(length) FROM {chunks}'));

        $in = implode(',', array_fill(0, count($qTerms), '?'));
        $df = [];
        foreach ($this->db->all("SELECT term, COUNT(*) AS n FROM {terms} WHERE term IN ($in) GROUP BY term", $qTerms) as $row) {
            $df[(string) $row['term']] = (int) $row['n'];
        }
        if ($df === []) {
            return [];
        }

        // Terms in more than half of all chunks say little; skip them when others matched
        $useful = array_filter($df, static fn (int $n) => $n <= max(1, intdiv($total, 2)));
        $searchTerms = $useful !== [] ? array_keys($useful) : array_keys($df);

        $in = implode(',', array_fill(0, count($searchTerms), '?'));
        $rows = $this->db->all(
            "SELECT t.chunk_id, t.term, t.tf, c.length FROM {terms} t JOIN {chunks} c ON c.id = t.chunk_id WHERE t.term IN ($in) ORDER BY t.chunk_id, t.term",
            $searchTerms
        );

        $k1 = 1.2;
        $b = 0.75;
        $parts = []; // chunk => term => BM25 part
        foreach ($rows as $row) {
            $id = (int) $row['chunk_id'];
            $term = (string) $row['term'];
            $n = $df[$term];
            $idf = log(1 + ($total - $n + 0.5) / ($n + 0.5));
            $tf = (int) $row['tf'];
            $len = (int) $row['length'];
            $parts[$id][$term] = $idf * ($tf * ($k1 + 1)) / ($tf + $k1 * (1 - $b + $b * $len / $avgLen));
        }
        if ($parts === []) {
            return [];
        }
        $scores = [];
        $matched = []; // chunk => number of groups covered
        foreach ($parts as $id => $terms) {
            $score = 0.0;
            $covered = 0;
            foreach ($groups as $alternatives) {
                $best = 0.0;
                $whole = false;
                foreach ($alternatives as $alt) {
                    $sum = 0.0;
                    $all = true;
                    foreach ($alt as $t) {
                        if (isset($terms[$t])) {
                            $sum += $terms[$t];
                        } else {
                            $all = false;
                        }
                    }
                    $best = max($best, $sum);
                    $whole = $whole || $all;
                }
                $score += $best;
                $covered += $whole ? 1 : 0;
            }
            $scores[$id] = $score;
            $matched[$id] = $covered;
        }
        // Score descending, then chunk id ascending: exact ties no longer depend on database row order
        uksort($scores, static fn (int $a, int $b) => [$scores[$b], $a] <=> [$scores[$a], $b]);
        $best = max($scores);

        $candidates = array_slice(array_keys($scores), 0, $limit * 4);
        $in = implode(',', array_fill(0, count($candidates), '?'));
        $chunks = [];
        foreach ($this->db->all(
            "SELECT c.id, c.document_id, c.heading, c.text, d.url, d.title FROM {chunks} c JOIN {documents} d ON d.id = c.document_id WHERE c.id IN ($in) AND d.status = 'ok'",
            $candidates
        ) as $row) {
            $chunks[(int) $row['id']] = $row;
        }

        $items = [];
        $perDoc = [];
        foreach ($candidates as $id) {
            if (!isset($chunks[$id])) {
                continue;
            }
            $c = $chunks[$id];
            $doc = (int) $c['document_id'];
            if (($perDoc[$doc] ?? 0) >= $perDocument) {
                continue;
            }
            $perDoc[$doc] = ($perDoc[$doc] ?? 0) + 1;
            $coverage = $matched[$id] / count($groups);
            $title = (string) $c['title'];
            if ($c['heading'] !== '' && $c['heading'] !== $title) {
                $title = $title !== '' ? $title . ' — ' . $c['heading'] : (string) $c['heading'];
            }
            $items[] = new Item(
                $title !== '' ? $title : (string) $c['url'],
                (string) $c['text'],
                (string) $c['url'],
                round(0.7 * $coverage + 0.3 * ($scores[$id] / $best), 4),
                heading: (string) $c['heading'],
            );
            if (count($items) >= $limit) {
                break;
            }
        }
        usort($items, static fn (Item $a, Item $b) => $b->score <=> $a->score);
        return $items;
    }

    /** @return array{documents: int, chunks: int, languages: array<string, int>, last_fetched: ?string} */
    public function stats(): array
    {
        $langs = [];
        foreach ($this->db->all("SELECT COALESCE(lang, '') AS lang, COUNT(*) AS n FROM {documents} WHERE status = 'ok' GROUP BY lang") as $row) {
            $langs[(string) $row['lang']] = (int) $row['n'];
        }
        return [
            'documents' => (int) $this->db->value("SELECT COUNT(*) FROM {documents} WHERE status = 'ok'"),
            'chunks' => (int) $this->db->value('SELECT COUNT(*) FROM {chunks}'),
            'languages' => $langs,
            'last_fetched' => ($v = $this->db->value('SELECT MAX(fetched_at) FROM {documents}')) !== null ? (string) $v : null,
        ];
    }

    /** Main language of the indexed pages ('ar', 'en', ...), or null when empty. */
    public function mainLanguage(): ?string
    {
        $langs = $this->stats()['languages'];
        if ($langs === []) {
            return null;
        }
        arsort($langs);
        $lang = (string) array_key_first($langs);
        return $lang !== '' ? substr(strtolower($lang), 0, 2) : null;
    }

    /** @param list<string> $terms @return list<list<list<string>>> */
    private function groups(array $terms): array
    {
        if ($terms === []) {
            return [];
        }
        return $this->synonyms !== null ? $this->synonyms->expand($terms) : array_map(static fn (string $t) => [[$t]], $terms);
    }

    /** @param array<string, int> $terms */
    private function insertTerms(Database $db, int $chunkId, array $terms): void
    {
        // Batched multi-row insert: much faster than one statement per term
        foreach (array_chunk($terms, 200, true) as $batch) {
            $values = [];
            $params = [];
            foreach ($batch as $term => $tf) {
                $values[] = '(?, ?, ?)';
                array_push($params, (string) $term, $chunkId, min($tf, 32767));
            }
            $db->run('INSERT INTO {terms} (term, chunk_id, tf) VALUES ' . implode(', ', $values), $params);
        }
    }
}
