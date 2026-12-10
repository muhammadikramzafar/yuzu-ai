<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/search.json from the PHP core's Knowledge\Tokens, Synonyms and Index
 * (spec/v0.3.md 9.3 and 21.2).
 *   php tools/fixtures/search.php           write spec/fixtures/search.json
 *   php tools/fixtures/search.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 *
 * Search scores are rounded to 4 places by Index::search(); a query is only kept when its
 * neighbouring scores are equal or more than 0.001 apart, so a last-bit difference in log() can't
 * reorder results in another core (the generator fails otherwise). Greek is left out of `terms`:
 * mb_strtolower('Σ') at a word end differs between PHP 8.2 and 8.3 (spec/v0.3.md 23).
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Knowledge\Index;
use Yuzu\Knowledge\Synonyms;
use Yuzu\Knowledge\Tokens;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;

if (version_compare(explode(' ', PCRE_VERSION)[0], '10.40', '<')) {
    fwrite(STDERR, 'search.php needs PCRE2 10.40 or later (this PHP has ' . PCRE_VERSION . ")\n");
    exit(1);
}

$root = dirname(__DIR__, 2);
$packs = [];
foreach (['real_estate', 'ecommerce'] as $p) {
    $packs[$p] = json_decode((string) file_get_contents("$root/spec/packs/$p.json"), true)['synonyms'];
}

$normalise = ['أحمد', 'إمارات', 'آمنة', 'ٱلله', 'مدينة', 'مستشفى', 'مؤسسة', 'رئيس', 'شـــقة', 'فِيلَّا', '٢٠٢٦', '۲۰۲۶', 'Villa فيلا 3',
    'سُؤَالٌ', 'هـٰذا', 'ABC ١٢٣ def', ''];
$terms = [
    'villas properties boxes glasses bus analysis', 'booking listed agreed seeing feed', 'the villa is in the marina and it has a pool',
    '2026 2026 1', 'والفلل بالشقة للبيع فللها مشاريعنا السيارات مهندسون', 'ذهبت إلى السوق في دبي', 'a b c 1 x',
    'a' . str_repeat('b', 63) . ' ' . str_repeat('c', 65) . ' ' . str_repeat('ب', 64) . ' ' . str_repeat('ب', 65),
    'I love 😀 emoji 👍🏽 dubai', '東京 タワー 𠀀𠀁 北京', "cafe\u{0301} café CAFÉ", 'İstanbul ISTANBUL istanbul', 'ΑΘΗΝΑ Αθήνα',
    'visit https://example.ae/villas?x=1 or mail sales@example.ae', 'Price: AED 1,250,000 (3BR) — 2,400 sq.ft!', 'وكالة عقارية في دبي مارينا',
    'الشقة الشقه الشقق شقق', 'أسعار اسعار إيجار', 'فيلا فيلّا الفلل فلل فلة', 'ready-to-move off_plan 24/7 e-mail', "tab\tnew\nline", '',
    'running runs ran cities city flies glasses passes buses', 'ROI rera DLD jvc JVC', 'مرحبا شكرا ممكن اريد',
];
$stems = ['villas', 'properties', 'boxes', 'glasses', 'churches', 'wishes', 'bus', 'analysis', 'booking', 'listed', 'agreed', 'cities',
    'flies', 'ties', 'pass', 'news', 'running', 'sing', 'used', 'feed', 'والفلل', 'بالشقة', 'للبيع', 'فللها', 'مشاريعنا', 'السيارات',
    'مهندسون', 'وطن', 'ولد', 'كتابهم', 'abc123', '2026', 'فلل', 'استوديو', 'Villas'];
$expand = [
    ['real_estate', 'jvc villas'], ['real_estate', 'jumeirah village circle'], ['real_estate', 'dubai marina apartments'],
    ['real_estate', 'villas in dubai marina for sale'], ['real_estate', 'شقة في دبي مارينا'], ['real_estate', 'payment plan installments'],
    ['ecommerce', 'الدفع عند الاستلام'], ['ecommerce', 'cash on delivery cod'], ['ecommerce', 'track my order status'],
    ['ecommerce', 'same day delivery dubai'], ['real_estate', 'helicopter tours'], [null, 'jvc villas'],
];

$corpora = [
    'english' => [
        'synonyms' => 'real_estate',
        'documents' => [
            ['url' => 'https://palm.ae/dubai-hills', 'title' => 'Dubai Hills villas', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Villas for sale', 'text' => 'Four and five bedroom villas in Dubai Hills Estate, ready to move in, from AED 6.2 million.'],
                ['heading' => 'Payment plan', 'text' => '20% down payment and 80% on handover. Mortgage advice is available.'],
                ['heading' => 'Community', 'text' => 'Parks, schools and a golf course are a short walk from every villa.'],
            ]],
            ['url' => 'https://palm.ae/jvc', 'title' => 'JVC apartments', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Studios', 'text' => 'Studio and one bedroom apartments in Jumeirah Village Circle with a pool and gym.'],
                ['heading' => 'Rental yield', 'text' => 'Investors see a rental yield of seven percent in JVC.'],
            ]],
            ['url' => 'https://palm.ae/marina', 'title' => 'Dubai Marina flats', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Sea views', 'text' => 'Two bedroom flats with sea views in Dubai Marina, close to the tram.'],
                ['heading' => '', 'text' => 'Rent a furnished apartment by the month or by the year.'],
            ]],
            ['url' => 'https://palm.ae/contact', 'title' => 'Contact us', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Office', 'text' => 'Our office is in Business Bay. Open Monday to Saturday, 9am to 6pm.'],
            ]],
            ['url' => 'https://palm.ae/golden-visa', 'title' => 'Golden visa', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Who qualifies', 'text' => 'Buy property worth two million dirhams or more and apply for a golden visa.'],
                ['heading' => 'Documents', 'text' => 'Title deed, passport copy and a recent photo.'],
            ]],
            ['url' => 'https://palm.ae/palm', 'title' => 'Palm Jumeirah', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Signature villas', 'text' => 'Beachfront villas on the Palm with private pools.'],
                ['heading' => 'Signature villas', 'text' => 'Beachfront villas on the Palm with private pools.'],
            ]],
            ['url' => 'https://palm.ae/blog/handover', 'title' => 'What happens at handover', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Snagging', 'text' => 'Check every room before handover and list defects for the developer.'],
            ]],
            ['url' => 'https://palm.ae/off-plan', 'title' => 'Off-plan projects', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Launches', 'text' => 'New off plan launches in Dubai South and Dubailand with installments over five years.'],
            ]],
        ],
        'queries' => [
            'villas in Dubai Hills', 'payment plan', 'jvc studio', 'jumeirah village circle apartments', 'apartment with sea view in the marina',
            'golden visa documents', 'beachfront villas palm', 'helicopter', 'the and of is', 'office opening hours', 'rental yield JVC',
            'mortgage', 'handover snagging defects', 'off-plan installments', 'dubai', 'villa pool', 'furnished flat', 'two bedroom',
            'business bay office', 'buy property', 'schools near villas', 'dubai south', 'title deed passport', 'gym pool studio', 'villas',
        ],
    ],
    'arabic' => [
        'synonyms' => 'real_estate',
        'documents' => [
            ['url' => 'https://palm.ae/ar/marina', 'title' => 'شقق دبي مارينا', 'lang' => 'ar', 'chunks' => [
                ['heading' => 'شقق للبيع', 'text' => 'شقق بإطلالة على البحر في دبي مارينا، غرفة وغرفتان، تبدأ من مليون ونصف درهم.'],
                ['heading' => 'الإيجار', 'text' => 'إيجار شهري أو سنوي للشقق المفروشة.'],
            ]],
            ['url' => 'https://palm.ae/ar/villas', 'title' => 'الفلل في دبي هيلز', 'lang' => 'ar', 'chunks' => [
                ['heading' => 'فلل للبيع', 'text' => 'فيلّا من أربع غرف نوم مع حديقة خاصة في دبي هيلز استيت.'],
                ['heading' => 'خطة الدفع', 'text' => 'دفعة أولى عشرون بالمئة والباقي عند التسليم.'],
            ]],
            ['url' => 'https://palm.ae/ar/palm', 'title' => 'نخلة جميرا', 'lang' => 'ar', 'chunks' => [
                ['heading' => 'فيلا على الشاطئ', 'text' => 'فيلا فاخرة على الشاطئ مع مسبح خاص.'],
            ]],
            ['url' => 'https://palm.ae/ar/contact', 'title' => 'اتصل بنا', 'lang' => 'ar', 'chunks' => [
                ['heading' => 'المكتب', 'text' => 'مكتبنا في الخليج التجاري، مفتوح من الإثنين إلى السبت.'],
            ]],
            ['url' => 'https://palm.ae/ar/visa', 'title' => 'الإقامة الذهبية', 'lang' => 'ar', 'chunks' => [
                ['heading' => 'الشروط', 'text' => 'شراء عقار بقيمة مليوني درهم أو أكثر يؤهلك للإقامة الذهبية.'],
            ]],
            ['url' => 'https://palm.ae/ar/jvc', 'title' => 'قرية جميرا الدائرية', 'lang' => 'ar', 'chunks' => [
                ['heading' => 'استوديو', 'text' => 'شقق استوديو بأسعار مناسبة للمستثمرين في قرية جميرا الدائرية.'],
                ['heading' => 'العائد', 'text' => 'العائد على الاستثمار سبعة بالمئة سنوياً.'],
            ]],
        ],
        'queries' => [
            'هل عندكم شقة في دبي مارينا؟', 'فيلا', 'فيلّا', 'الفلل', 'فلل في دبي هيلز', 'خطة الدفع', 'الإقامة الذهبية', 'مكتب الخليج التجاري',
            'استوديو في قرية جميرا الدائرية', 'jvc', 'العائد على الاستثمار', 'إيجار شقة مفروشة', 'مسبح خاص', 'في من على', 'طائرة',
            'شقق للبيع', 'أسعار الشقق', 'الشاطئ', 'حديقة خاصة', 'التسليم', 'دبي', 'مليون درهم', 'نخلة جميرا', 'the palm', 'غرف نوم',
        ],
    ],
    'mixed' => [
        'synonyms' => 'ecommerce',
        'documents' => [
            ['url' => 'https://shop.ae/delivery', 'title' => 'Delivery', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Same day', 'text' => 'Same day delivery in Dubai for orders placed before 2pm.'],
                ['heading' => 'Cash on delivery', 'text' => 'Pay cash on delivery anywhere in the UAE.'],
            ]],
            ['url' => 'https://shop.ae/ar/delivery', 'title' => 'التوصيل', 'lang' => 'ar', 'chunks' => [
                ['heading' => 'الدفع عند الاستلام', 'text' => 'الدفع عند الاستلام متاح في جميع الإمارات.'],
                ['heading' => 'توصيل سريع', 'text' => 'توصيل في نفس اليوم داخل دبي.'],
            ]],
            ['url' => 'https://shop.ae/returns', 'title' => 'Returns and refunds', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Returns', 'text' => 'Return any item within 14 days for a full refund.'],
                ['heading' => 'Exchange', 'text' => 'Exchange sizes for free in store.'],
            ]],
            ['url' => 'https://shop.ae/track', 'title' => 'Track your order', 'lang' => '', 'chunks' => [
                ['heading' => '', 'text' => 'Enter your order number to see the order status. تتبع الطلب برقم الطلب.'],
            ]],
            ['url' => 'https://shop.ae/tabby', 'title' => 'Tabby and Tamara', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Pay later', 'text' => 'Split your payment into four installments with Tabby or Tamara.'],
            ]],
            ['url' => 'https://shop.ae/warranty', 'title' => 'Warranty', 'lang' => 'en', 'chunks' => [
                ['heading' => 'Two years', 'text' => 'Every device has a two year warranty. Damaged items are replaced.'],
            ]],
        ],
        'queries' => [
            'cash on delivery', 'cod', 'الدفع عند الاستلام', 'same day delivery', 'express shipping dubai', 'refund', 'return policy',
            'track order', 'order status', 'تتبع الطلب', 'pay later', 'bnpl', 'تقسيط', 'warranty', 'broken item', 'exchange size',
            'tabby', 'delivery', 'توصيل', 'dubai', 'free', 'order', 'nothing matches here', 'what is the', 'installments tamara',
        ],
    ],
];

/** @return array{0: Index, 1: Database} */
function corpus_index(array $corpus, array $packs): array
{
    $db = Database::sqlite(':memory:');
    (new Schema($db))->migrate();
    $syn = $corpus['synonyms'] !== null ? new Synonyms($packs[$corpus['synonyms']]) : null;
    $index = new Index($db, $syn);
    foreach ($corpus['documents'] as $d) {
        $index->put($d['url'], $d['title'], $d['lang'] !== '' ? $d['lang'] : null, $d['chunks']);
    }
    return [$index, $db];
}

$data = ['$comment' => 'Knowledge\Tokens, Synonyms and Index::search() cases (spec/v0.3.md 9.3, 21.2), generated from the PHP core by tools/fixtures/search.php. Do not edit by hand. Search: limit 8, perDocument 2; compare (url, heading) order exactly and each score within 0.0001.'];
$data['normalise_arabic'] = array_map(fn ($s) => ['input' => $s, 'normalised' => Tokens::normaliseArabic($s)], $normalise);
$data['terms'] = array_map(function (string $s) {
    $pairs = [];
    foreach (Tokens::terms($s) as $t => $n) {
        $pairs[] = [(string) $t, $n];
    }
    return ['text' => $s, 'terms' => $pairs];
}, $terms);
$data['stem'] = array_map(fn ($w) => ['word' => $w, 'stem' => Tokens::stem($w)], $stems);
$data['synonyms_expand'] = array_map(fn ($c) => [
    'pack' => $c[0], 'query' => $c[1], 'groups' => ($c[0] !== null ? new Synonyms($packs[$c[0]]) : new Synonyms([]))->expand(Tokens::of($c[1])),
], $expand);

$problems = [];
$data['search'] = [];
foreach ($corpora as $name => $corpus) {
    [$index] = corpus_index($corpus, $packs);
    $cases = [];
    foreach ($corpus['queries'] as $q) {
        $hits = array_map(fn ($i) => ['url' => $i->url, 'heading' => $i->heading, 'score' => $i->score], $index->search($q, 8, 2));
        for ($k = 1; $k < count($hits); $k++) {
            $gap = abs($hits[$k - 1]['score'] - $hits[$k]['score']);
            if ($gap > 0 && $gap <= 0.001) {
                $problems[] = "$name: \"$q\" has neighbouring scores $gap apart";
            }
        }
        $cases[] = ['query' => $q, 'expected' => $hits];
    }
    $data['search'][] = ['name' => $name, 'synonyms' => $corpus['synonyms'], 'documents' => $corpus['documents'], 'cases' => $cases];
}
if ($problems !== []) {
    fwrite(STDERR, "search.php: pick other queries:\n - " . implode("\n - ", $problems) . "\n");
    exit(1);
}

$json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents($root . '/spec/fixtures/search.json', $json);
    echo "Wrote spec/fixtures/search.json\n";
}
