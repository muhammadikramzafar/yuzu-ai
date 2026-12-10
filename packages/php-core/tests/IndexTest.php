<?php

declare(strict_types=1);

use Yuzu\Ai\Router;
use Yuzu\Config\Defaults;
use Yuzu\Knowledge\Index;
use Yuzu\Knowledge\IndexSource;
use Yuzu\Knowledge\QueryTranslator;
use Yuzu\Knowledge\Tokens;
use Yuzu\Providers\Provider;
use Yuzu\Providers\Result;

function demo_index(): Index
{
    $index = new Index(make_yuzu()->store()->db());
    $index->put('https://palm.ae/dubai-hills', 'Dubai Hills villas', 'en', [
        ['heading' => 'Villas for sale', 'text' => 'Four and five bedroom villas in Dubai Hills Estate, ready to move in, from AED 6.2 million.'],
        ['heading' => 'Payment plan', 'text' => '20% down payment and 80% on handover. Mortgage advice is available.'],
    ]);
    $index->put('https://palm.ae/jvc', 'JVC apartments', 'en', [
        ['heading' => 'Studios', 'text' => 'Studio and one bedroom apartments in Jumeirah Village Circle with a pool and gym.'],
    ]);
    $index->put('https://palm.ae/contact', 'Contact us', 'en', [
        ['heading' => 'Office', 'text' => 'Our office is in Business Bay. Open Monday to Saturday, 9am to 6pm.'],
    ]);
    $index->put('https://palm.ae/ar/marina', 'شقق دبي مارينا', 'ar', [
        ['heading' => 'شقق للبيع', 'text' => 'شقق بإطلالة على البحر في دبي مارينا، غرفة وغرفتان، تبدأ من مليون ونصف درهم.'],
    ]);
    return $index;
}

/** Answers every call with a fixed text and counts calls. */
final class FixedProvider implements Provider
{
    public int $calls = 0;

    public function __construct(private readonly string $text)
    {
    }

    public function generate(array $messages, array $options = []): Result
    {
        $this->calls++;
        $r = new Result();
        $r->ok = true;
        $r->status = 'ok';
        $r->text = $this->text;
        $r->provider = 'fixed';
        $r->model = 'm';
        return $r;
    }

    public function slot(): string
    {
        return 'fixed:m';
    }

    public function provider(): string
    {
        return 'fixed';
    }

    public function model(): string
    {
        return 'm';
    }
}

T::test('stemming: plurals and Arabic prefixes/suffixes meet', function () {
    T::same(Tokens::of('villas apartments'), Tokens::of('villa apartment'));
    T::same(Tokens::of('الشقق'), Tokens::of('شقق'));
    T::same(Tokens::of('والفلل'), Tokens::of('فلل'));
    T::same(['2026'], Tokens::of('٢٠٢٦'));
});

T::test('search ranks the right page first, in English and Arabic', function () {
    $index = demo_index();
    $hits = $index->search('villas in Dubai Hills');
    T::same('https://palm.ae/dubai-hills', $hits[0]->url);
    T::true($hits[0]->score > 0.6);

    $hits = $index->search('payment plan');
    T::contains('20% down payment', $hits[0]->text);

    $hits = $index->search('هل عندكم شقة في دبي مارينا؟');
    T::same('https://palm.ae/ar/marina', $hits[0]->url);

    T::same([], $index->search('helicopter'));
});

T::test('at most two chunks per page, and unchanged pages are not re-indexed', function () {
    $index = demo_index();
    $hits = $index->search('villas Dubai Hills payment plan mortgage', 8, 1);
    T::same(1, count(array_filter($hits, fn ($i) => $i->url === 'https://palm.ae/dubai-hills')));

    $db = make_yuzu()->store()->db();
    $i = new Index($db);
    $id = $i->put('https://x.ae/a', 'A', 'en', [['text' => 'alpha beta gamma']]);
    $chunk = $db->value('SELECT id FROM {chunks}');
    T::same($id, $i->put('https://x.ae/a', 'A', 'en', [['text' => 'alpha beta gamma']]));
    T::same($chunk, $db->value('SELECT id FROM {chunks}'), 'same content keeps its chunks');
    $i->put('https://x.ae/a', 'A', 'en', [['text' => 'delta epsilon']]);
    T::same([], $i->search('alpha'));
    T::same('https://x.ae/a', $i->search('delta')[0]->url);
});

T::test('removeExcept drops pages missing from the latest crawl, terms included', function () {
    $index = demo_index();
    T::same(3, $index->removeExcept(['https://palm.ae/contact']));
    T::same(1, $index->stats()['documents']);
    T::same([], $index->search('villas'));
});

T::test('stats and main language', function () {
    $s = demo_index()->stats();
    T::same(4, $s['documents']);
    T::same(['ar' => 1, 'en' => 3], array_intersect_key($s['languages'], ['ar' => 1, 'en' => 1]) + []);
});

T::test('arabic question on english pages is translated and finds the page', function () {
    $store = make_yuzu()->store();
    $provider = new FixedProvider('Do you have villas in Dubai Hills?');
    $router = new Router([$provider], $store, Defaults::all()['limits']);
    $source = new IndexSource(demo_index(), new QueryTranslator($router, $store));

    $items = $source->search('عندكم فلل في دبي هيلز؟', null, 'ar', 5);
    T::same('https://palm.ae/dubai-hills', $items[0]->url);
    T::same(1, $provider->calls);

    $source->search('عندكم فلل في دبي هيلز؟', null, 'ar', 5);
    T::same(1, $provider->calls, 'the translation is cached');
});

T::test('no translation when the direct search is already good', function () {
    $store = make_yuzu()->store();
    $provider = new FixedProvider('unused');
    $source = new IndexSource(demo_index(), new QueryTranslator(new Router([$provider], $store, Defaults::all()['limits']), $store));
    $source->search('villas in Dubai Hills', null, 'en', 5);
    T::same(0, $provider->calls);
});

T::test('crawled pages reach the chat as site facts with links', function () {
    $yuzu = make_yuzu(['providers' => [new Yuzu\Providers\MockProvider('mock')], 'dev' => true]);
    $yuzu->index()->put('https://example.ae/dubai-hills', 'Dubai Hills villas', 'en', [['heading' => 'Prices', 'text' => 'Villas in Dubai Hills from AED 6.2 million.']]);
    $r = $yuzu->api()->handle(new Yuzu\Http\Request('POST', '/chat', ['origin' => 'https://example.ae'], (string) json_encode(['message' => 'Price of villas in Dubai Hills?'])));
    $d = $r->data();
    T::contains('AED 6.2 million', $d['reply']);
    T::same('https://example.ae/dubai-hills', $d['links'][0]['url']);
});
