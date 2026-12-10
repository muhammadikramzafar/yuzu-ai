<?php

declare(strict_types=1);

use Yuzu\Knowledge\Index;
use Yuzu\Knowledge\Synonyms;
use Yuzu\Knowledge\Tokens;
use Yuzu\Store\Database;

/** spec/fixtures/search.json (spec/v0.3.md 9.3, 21.2): the cases the Node core's search port is tested with. */
function search_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/search.json'), true);
}

function search_pack(?string $name): array
{
    return $name === null ? [] : json_decode((string) file_get_contents(dirname(__DIR__, 3) . "/spec/packs/$name.json"), true)['synonyms'];
}

T::test('search.json: normalise_arabic, terms, stem, synonyms_expand (PCRE2 10.40+)', function () {
    if (version_compare(explode(' ', PCRE_VERSION)[0], '10.40', '<')) {
        return; // \p{Arabic} by Script only on older PCRE2 (spec/v0.3-notes/F.md)
    }
    $d = search_fixtures();
    foreach ($d['normalise_arabic'] as $c) {
        T::same($c['normalised'], Tokens::normaliseArabic($c['input']), $c['input']);
    }
    foreach ($d['terms'] as $c) {
        $pairs = [];
        foreach (Tokens::terms($c['text']) as $t => $n) {
            $pairs[] = [(string) $t, $n];
        }
        T::same($c['terms'], $pairs, $c['text']);
    }
    foreach ($d['stem'] as $c) {
        T::same($c['stem'], Tokens::stem($c['word']), $c['word']);
    }
    foreach ($d['synonyms_expand'] as $c) {
        T::same($c['groups'], (new Synonyms(search_pack($c['pack'])))->expand(Tokens::of($c['query'])), $c['query']);
    }
});

T::test('search.json: same order and scores on SQLite', function () {
    foreach (search_fixtures()['search'] as $corpus) {
        $db = make_yuzu()->store()->db();
        $index = new Index($db, $corpus['synonyms'] !== null ? new Synonyms(search_pack($corpus['synonyms'])) : null);
        foreach ($corpus['documents'] as $doc) {
            $index->put($doc['url'], $doc['title'], $doc['lang'] !== '' ? $doc['lang'] : null, $doc['chunks']);
        }
        foreach ($corpus['cases'] as $c) {
            $got = array_map(fn ($i) => ['url' => $i->url, 'heading' => $i->heading, 'score' => $i->score], $index->search($c['query'], 8, 2));
            T::same(array_map(fn ($e) => [$e['url'], $e['heading']], $c['expected']), array_map(fn ($e) => [$e['url'], $e['heading']], $got), $corpus['name'] . ': ' . $c['query']);
            foreach ($got as $k => $g) {
                T::true(abs($g['score'] - $c['expected'][$k]['score']) <= 0.0001, $corpus['name'] . ': ' . $c['query'] . " #$k");
            }
        }
    }
});

T::test('search: exact ties are broken by chunk id, whatever order the database returns rows in', function () {
    $db = make_yuzu()->store()->db();
    $index = new Index($db);
    $index->put('https://x.ae/b', 'Same', 'en', [['heading' => 'H', 'text' => 'pool villa garden']]);
    $index->put('https://x.ae/a', 'Same', 'en', [['heading' => 'H', 'text' => 'pool villa garden']]);
    $index->put('https://x.ae/c', 'Other', 'en', [['heading' => 'H', 'text' => 'office desk chair']]);
    T::same(['https://x.ae/b', 'https://x.ae/a'], array_map(fn ($i) => $i->url, $index->search('pool villa')));
    // Re-number so that row order on disk differs from chunk id order: the result must not change
    $db->run('UPDATE {chunks} SET seq = 9');
    T::same(['https://x.ae/b', 'https://x.ae/a'], array_map(fn ($i) => $i->url, $index->search('villa garden pool')));
});
