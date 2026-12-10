<?php

declare(strict_types=1);

use Yuzu\Admin\AdminApi;
use Yuzu\Chat\PromptBuilder;
use Yuzu\Http\Request;
use Yuzu\Http\Transport;
use Yuzu\Knowledge\Index;
use Yuzu\Knowledge\Synonyms;
use Yuzu\Leads\Notifier;
use Yuzu\Leads\Phone;
use Yuzu\Packs\Packs;
use Yuzu\Providers\MockProvider;
use Yuzu\Providers\Provider;
use Yuzu\Providers\Result;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\Store;
use Yuzu\Support\Hours;
use Yuzu\Yuzu;

// Helpers from the API and admin tests (api_request, AdminClient), also when run alone: php tests/run.php Lead
if (!function_exists('api_request')) {
    require_once __DIR__ . '/ApiTest.php';
}
if (!class_exists('AdminClient', false)) {
    require_once __DIR__ . '/AdminTest.php';
}

/** Answers every call with a fixed text; records the messages it was given. */
final class LeadTextProvider implements Provider
{
    /** @var list<array{messages: list<array{role: string, content: string}>, options: array<string, mixed>}> */
    public array $calls = [];

    public function __construct(private readonly string $text)
    {
    }

    public function generate(array $messages, array $options = []): Result
    {
        $this->calls[] = ['messages' => $messages, 'options' => $options];
        $r = new Result();
        $r->ok = true;
        $r->status = 'ok';
        $r->text = $this->text;
        $r->provider = 'text';
        $r->model = 'm';
        return $r;
    }

    public function slot(): string
    {
        return 'text:m';
    }

    public function provider(): string
    {
        return 'text';
    }

    public function model(): string
    {
        return 'm';
    }
}

/** Records the exact bytes posted (to check webhook signatures). */
final class RecordingTransport implements Transport
{
    /** @var list<array{url: string, headers: array<string, string>, body: string, timeout: int}> */
    public array $posts = [];

    public function __construct(private readonly int $status = 200)
    {
    }

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        $this->posts[] = ['url' => $url, 'headers' => $headers, 'body' => $body, 'timeout' => $timeout];
        return ['status' => $this->status, 'headers' => [], 'body' => '', 'error' => null, 'timed_out' => false];
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        return ['status' => 404, 'headers' => [], 'body' => '', 'error' => null, 'timed_out' => false];
    }
}

/** @var list<array{to: string, subject: string, body: string, headers: array<string, string>}> */
$GLOBALS['lead_mails'] = [];

function lead_yuzu(array $config = [], array $options = []): Yuzu
{
    $GLOBALS['lead_mails'] = [];
    return make_yuzu(array_merge([
        'providers' => [new MockProvider('mock')],
        'transport' => new RecordingTransport(),
        'mailer' => static function (string $to, string $subject, string $body, array $headers): bool {
            $GLOBALS['lead_mails'][] = compact('to', 'subject', 'body', 'headers');
            return true;
        },
        'webhook_resolver' => static fn (string $host) => ['93.184.216.34'],
        'config' => array_replace_recursive([
            'site' => ['name' => 'Palm Homes', 'url' => 'https://example.ae'],
            'assistant' => ['whatsapp' => 'https://wa.me/971500000000'],
        ], $config),
    ], $options));
}

/** @param array<string, mixed> $fields */
function lead_body(array $fields = [], array $extra = []): array
{
    return array_merge([
        'lang' => 'en',
        'page' => '/listings/123',
        'fields' => array_merge(['name' => 'Sara', 'phone' => '050 123 4567', 'email' => 'Sara@Example.com'], $fields),
        'consent' => true,
        'website' => '',
    ], $extra);
}

function dubai(string $time): DateTimeImmutable
{
    return new DateTimeImmutable($time, new DateTimeZone('Asia/Dubai'));
}

// ------------------------------------------------------------------ phone numbers

T::test('phone: UAE and international formats become E.164', function () {
    $cases = [
        '050 123 4567' => '+971501234567',
        '0501234567' => '+971501234567',
        '50 123 4567' => '+971501234567',
        '+971 50 123 4567' => '+971501234567',
        '+971-50-123-4567' => '+971501234567',
        '(050) 123-4567' => '+971501234567',
        '00971501234567' => '+971501234567',
        '971501234567' => '+971501234567',
        '٠٥٠١٢٣٤٥٦٧' => '+971501234567',
        '058 999 0000' => '+971589990000',
        '04 123 4567' => '+97141234567',
        '+971 4 123 4567' => '+97141234567',
        '97141234567' => '+97141234567',
        '+44 7700 900123' => '+447700900123',
        '0044 7700 900123' => '+447700900123',
        '+1 (415) 555-0100' => '+14155550100',
        '+91 98765 43210' => '+919876543210',
    ];
    foreach ($cases as $in => $out) {
        T::same($out, Phone::normalise((string) $in), (string) $in);
    }
});

T::test('phone: invalid numbers are refused', function () {
    $bad = [
        '', 'call me', '+971 59 123 4567', '059 123 4567', '+971 50 123 456', '+971 50 123 45678', '050 123 456',
        '+12345', '1234567', '+1234567890123456', '0123', '01 123 4567', '+971 1 123 4567', '+0 501234567',
        '050 123 4567 ext 2', '++971501234567', '+971 50 123 4567; DROP', str_repeat('5', 50),
    ];
    foreach ($bad as $in) {
        T::same(null, Phone::normalise($in), $in);
    }
});

// ------------------------------------------------------------------ hours

function office_hours(array $extra = []): Hours
{
    return new Hours(array_replace([
        'enabled' => true,
        'timezone' => 'Asia/Dubai',
        'week' => [
            'mon' => [['09:00', '13:00'], ['16:00', '20:00']], 'tue' => [['09:00', '18:00']], 'wed' => [['09:00', '18:00']],
            'thu' => [['09:00', '18:00']], 'fri' => [], 'sat' => [], 'sun' => [['09:00', '18:00']],
        ],
        'closed_dates' => [],
        'closed_note' => ['en' => 'Closed for Eid.', 'ar' => 'مغلق للعيد.'],
    ], $extra));
}

T::test('hours: open now, split days, today label and next opening', function () {
    $h = office_hours();
    // 2026-12-07 is a Monday
    T::true($h->openNow(dubai('2026-12-07 10:00')));
    T::false($h->openNow(dubai('2026-12-07 14:00')), 'lunch break');
    T::true($h->openNow(dubai('2026-12-07 16:00')), 'start is inclusive');
    T::false($h->openNow(dubai('2026-12-07 20:00')), 'end is exclusive');
    T::same('09:00–13:00, 16:00–20:00', $h->today(dubai('2026-12-07 08:00')));
    T::same('2026-12-07T16:00:00+04:00', $h->status(dubai('2026-12-07 14:00'))['next_open']);
    T::same(null, $h->status(dubai('2026-12-07 10:00'))['next_open'], 'no next opening while open');
    // Thursday evening: Friday and Saturday closed, Sunday opens
    $s = $h->status(dubai('2026-12-10 19:00'));
    T::false($s['open_now']);
    T::same('2026-12-13T09:00:00+04:00', $s['next_open']);
    T::same('Sun 9:00', $h->nextOpenLabel('en', dubai('2026-12-10 19:00')));
    T::same('الأحد 9:00', $h->nextOpenLabel('ar', dubai('2026-12-10 19:00')));
    T::same('', $h->today(dubai('2026-12-11 12:00')), 'closed on Friday');
    T::same(['en' => 'Closed for Eid.', 'ar' => 'مغلق للعيد.'], $s['closed_note']);
});

T::test('hours: closed dates, time zone, 14-day search and disabled hours', function () {
    $h = office_hours(['closed_dates' => ['2026-12-13', '2026-12-14']]);
    T::same('2026-12-15T09:00:00+04:00', $h->status(dubai('2026-12-10 19:00'))['next_open'], 'closed dates are skipped');
    T::same('', $h->today(dubai('2026-12-14 10:00')));
    T::false($h->openNow(dubai('2026-12-14 10:00')));

    // The same instant given in UTC: 05:30 UTC = 09:30 in Dubai on a Tuesday
    T::true($h->openNow(new DateTimeImmutable('2026-12-08 05:30', new DateTimeZone('UTC'))));
    $london = office_hours(['timezone' => 'Europe/London']);
    T::false($london->openNow(new DateTimeImmutable('2026-12-08 05:30', new DateTimeZone('UTC'))));
    T::same('2026-12-08T09:00:00+00:00', $london->status(new DateTimeImmutable('2026-12-08 05:30', new DateTimeZone('UTC')))['next_open']);
    // Across a DST change (London, 29 March 2026): still 09:00 local
    $weekdays = ['mon' => [['09:00', '17:00']], 'tue' => [], 'wed' => [], 'thu' => [], 'fri' => [], 'sat' => [], 'sun' => []];
    $dst = new Hours(['enabled' => true, 'timezone' => 'Europe/London', 'week' => $weekdays]);
    T::same('2026-03-30T09:00:00+01:00', $dst->status(new DateTimeImmutable('2026-03-27 12:00', new DateTimeZone('UTC')))['next_open']);

    $never = new Hours(['enabled' => true, 'week' => []]);
    T::same(null, $never->status(dubai('2026-12-07 10:00'))['next_open'], 'nothing within 14 days');
    T::false($never->openNow(dubai('2026-12-07 10:00')));

    $off = new Hours(['enabled' => false]);
    T::true($off->openNow());
    T::same(['enabled' => false, 'open_now' => true, 'today' => '', 'next_open' => null], array_slice($off->status(), 0, 4));
    T::same('', $off->promptLine());
});

T::test('hours: week validation refuses overnight, overlapping and malformed ranges', function () {
    $error = null;
    T::same(null, Hours::validateWeek(['fri' => [['22:00', '02:00']]], $error), 'overnight');
    T::contains('end after it starts', (string) $error);
    T::same(null, Hours::validateWeek(['mon' => [['09:00', '13:00'], ['12:00', '18:00']]]), 'overlap');
    T::same(null, Hours::validateWeek(['mon' => [['9:00', '13:00']]]), 'H:MM');
    T::same(null, Hours::validateWeek(['mon' => [['09:00', '24:00']]]), '24:00');
    T::same(null, Hours::validateWeek(['mon' => [['09:00', '10:00'], ['11:00', '12:00'], ['13:00', '14:00']]]), '3 ranges');
    T::same(null, Hours::validateWeek(['funday' => []]));
    T::same(null, Hours::validateWeek([['09:00', '10:00']]), 'a list, not days');
    $ok = Hours::validateWeek(['mon' => [['16:00', '20:00'], ['09:00', '13:00']]]);
    T::same([['09:00', '13:00'], ['16:00', '20:00']], $ok['mon'], 'sorted');
    T::same([], $ok['sun'], 'missing days are closed');
    T::same(7, count($ok));
});

T::test('hours: prompt line summarises the week and says open or closed', function () {
    $h = office_hours(['closed_dates' => ['2026-12-25', '2020-01-01']]);
    $line = $h->promptLine(dubai('2026-12-10 19:00'));
    T::contains('Opening hours (Asia/Dubai time): Mon 09:00–13:00, 16:00–20:00; Tue–Thu 09:00–18:00; Fri, Sat closed; Sun 09:00–18:00.', $line);
    T::contains('Also closed on 2026-12-25.', $line);
    T::notContains('2020-01-01', $line, 'past dates left out');
    T::contains('Right now: closed, opens Sun 13 Dec 9:00.', $line);
    T::contains('Closed for Eid.', $line);
    T::contains('Right now: open.', $h->promptLine(dubai('2026-12-08 10:00')));
});

// ------------------------------------------------------------------ packs and synonyms

T::test('packs: general and real estate load; real estate is complete', function () {
    $packs = new Packs();
    T::same(['general', 'ecommerce', 'real_estate'], $packs->ids());
    $general = $packs->get('general');
    T::same('', $general['prompt']);
    T::same([], $general['lead_fields']);
    T::same('general', $packs->get('nope')['id'], 'unknown falls back to general');

    $re = $packs->get('real_estate');
    T::same(['interest', 'property_type', 'area', 'bedrooms', 'budget', 'timeframe'], array_column($re['lead_fields'], 'id'));
    T::same(['buy', 'rent', 'sell', 'invest', 'off_plan'], array_column($re['lead_fields'][0]['options'], 'value'));
    T::true($re['lead_fields'][0]['required']);
    T::same(['studio', '1', '2', '3', '4', '5+'], array_column($re['lead_fields'][3]['options'], 'value'));
    T::same(4, count($re['starters']['en']));
    T::same(4, count($re['starters']['ar']));
    T::true(count($re['synonyms']) >= 40, 'about 40 synonym groups');
    foreach (['RERA', 'Trakheesi', 'Golden Visa', 'mortgage', 'viewing or a callback'] as $needle) {
        T::contains($needle, $re['prompt']);
    }
    foreach ($re['lead_fields'] as $f) {
        T::true(\Yuzu\Support\Text::isArabic($f['label']['ar']), $f['id'] . ' has an Arabic label');
    }
});

T::test('packs: malformed fields are dropped, at most 6, built-in ids reserved', function () {
    $p = Packs::normalise([
        'id' => 'test',
        'lead_fields' => [
            ['id' => 'phone', 'type' => 'text'],
            ['id' => 'Bad-Id', 'type' => 'text'],
            ['id' => 'x', 'type' => 'select'],
            ['id' => 'c', 'type' => 'choice', 'options' => []],
            ['id' => 'a1', 'type' => 'text'], ['id' => 'b', 'type' => 'text', 'max' => 9999], ['id' => 'd', 'type' => 'text'],
            ['id' => 'e', 'type' => 'text'], ['id' => 'f', 'type' => 'text'], ['id' => 'g', 'type' => 'text'], ['id' => 'h', 'type' => 'text'],
        ],
        'synonyms' => [['only'], ['A', 'b'], 'x'],
    ]);
    T::same(['b', 'd', 'e', 'f', 'g', 'h'], array_column($p['lead_fields'], 'id'));
    T::same(80, $p['lead_fields'][0]['max']);
    T::same([['a', 'b']], $p['synonyms']);
    T::same(null, Packs::normalise(['id' => '../etc']));
});

function synonym_index(?Synonyms $synonyms): Index
{
    $index = new Index(make_yuzu()->store()->db(), $synonyms);
    $index->put('https://palm.ae/jvc', 'Jumeirah Village Circle', 'en', [
        ['heading' => 'Studios', 'text' => 'Studio apartments in Jumeirah Village Circle, close to the park, from AED 450,000.'],
    ]);
    $index->put('https://palm.ae/marina', 'Dubai Marina', 'en', [
        ['heading' => 'Sea views', 'text' => 'One and two bedroom flats with sea views in Dubai Marina.'],
    ]);
    $index->put('https://palm.ae/about', 'About us', 'en', [
        ['heading' => 'Team', 'text' => 'Our agents are RERA certified and work across Dubai.'],
    ]);
    return $index;
}

T::test('synonyms: pack synonyms find pages by abbreviations and Arabic names', function () {
    $synonyms = new Synonyms((new Packs())->get('real_estate')['synonyms']);
    $plain = synonym_index(null);
    $expanded = synonym_index($synonyms);

    T::same([], array_map(fn ($i) => $i->url, $plain->search('jvc')), 'no match without synonyms');
    $r = $expanded->search('jvc');
    T::same('https://palm.ae/jvc', $r[0]->url);
    T::same(1.0, $r[0]->score, 'the abbreviation fully covers the question');

    T::same('https://palm.ae/jvc', $expanded->search('قرية جميرا الدائرية')[0]->url, 'Arabic community name');
    T::same('https://palm.ae/marina', $expanded->search('شقة في دبي مارينا')[0]->url, 'Arabic name and term');

    // "studio in jvc": two groups (studio, jvc), both covered by the JVC page
    $r = $expanded->search('studio in jvc');
    T::same('https://palm.ae/jvc', $r[0]->url);
    T::same(1.0, $r[0]->score);
    // Without synonyms the same page covers only "studio" of the two terms
    T::true($plain->search('studio in jvc')[0]->score < 1.0);

    // A multi-word name and its abbreviation count as one question term, not three
    $r = $expanded->search('jumeirah village circle studio');
    T::same(1.0, $r[0]->score);
});

T::test('synonyms: queries without synonym matches score exactly as before', function () {
    $plain = synonym_index(null);
    $expanded = synonym_index(new Synonyms((new Packs())->get('real_estate')['synonyms']));
    foreach (['sea views', 'agents certified', 'park'] as $q) {
        $a = array_map(fn ($i) => [$i->url, $i->score], $plain->search($q));
        $b = array_map(fn ($i) => [$i->url, $i->score], $expanded->search($q));
        T::same($a, $b, $q);
    }
    $s = new Synonyms([['dubai marina', 'marina'], ['jvc', 'jumeirah village circle']]);
    T::same([[['dubai', 'marina'], ['marina']], [['flat']]], $s->expand(['dubai', 'marina', 'flat']), 'longest entry wins');
    T::same([[['land']], [['dubai']]], (new Synonyms([['dubailand', 'dubai land']]))->expand(['land', 'dubai']), 'terms must be in order');
});

T::test('yuzu: the chosen pack adds its synonyms to the site search', function () {
    $yuzu = make_yuzu(['config' => ['pack' => 'real_estate']]);
    $yuzu->index()->put('https://palm.ae/jlt', 'Jumeirah Lake Towers offices', 'en', [['heading' => '', 'text' => 'Fitted offices for rent.']]);
    T::same('https://palm.ae/jlt', $yuzu->index()->search('JLT office')[0]->url);
});

// ------------------------------------------------------------------ prompt

T::test('prompt: business rules, hours and the lead rule appear only when on', function () {
    $yuzu = make_yuzu(['config' => [
        'pack' => 'real_estate',
        'hours' => ['enabled' => true, 'week' => ['sat' => [['10:00', '14:00']]]],
    ]]);
    $prompt = (new PromptBuilder($yuzu->settings(), null, $yuzu->pack()))->build('## Fact', '/');
    T::contains("BUSINESS RULES\n- Prices, availability", $prompt);
    T::true(strpos($prompt, "
BUSINESS RULES
") > strpos($prompt, "
SAFETY
") && strpos($prompt, "
BUSINESS RULES
") < strpos($prompt, "
SITE FACTS
"), "after SAFETY");
    T::contains('Opening hours (Asia/Dubai time):', $prompt);
    T::contains('Right now:', $prompt);
    T::contains('[[lead]]', $prompt);
    T::contains('properties for sale and rent', $prompt, 'pack topics used while the owner kept the default');
    T::notContains('{{', $prompt);

    $plain = make_yuzu(['config' => ['leads' => ['enabled' => false]]]);
    $p = (new PromptBuilder($plain->settings(), null, $plain->pack()))->build('## Fact', '/');
    T::notContains('BUSINESS RULES', $p);
    T::notContains('Opening hours', $p);
    T::notContains('[[lead]]', $p);
    T::notContains("\n\n\n", $p);
    T::contains("The visitor is on /.\n\nWHAT YOU HELP WITH", $p, 'no blank line left by the hours placeholder');
    T::contains("official source.\n\nSITE FACTS", $p);

    $own = make_yuzu(['config' => ['pack' => 'real_estate', 'assistant' => ['topics' => 'our villas']]]);
    T::contains('our villas', (new PromptBuilder($own->settings(), null, $own->pack()))->build('', '/'), "the owner's own topics win");
});

// ------------------------------------------------------------------ /config

T::test('config: leads, hours, privacy, pack and pack starters', function () {
    $yuzu = lead_yuzu(['pack' => 'real_estate', 'leads' => ['fields' => ['email' => 'required', 'message' => 'off']], 'privacy' => ['policy_url' => 'https://example.ae/privacy']]);
    $d = $yuzu->api()->handle(api_request('GET', '/config'))->data();
    T::same('real_estate', $d['pack']);
    T::same('Palm Homes', $d['assistant']['site_name']);
    T::true($d['leads']['enabled']);
    T::same(['name', 'phone', 'email', 'interest', 'property_type', 'area', 'bedrooms', 'budget', 'timeframe'], array_column($d['leads']['fields'], 'id'));
    T::true($d['leads']['fields'][2]['required']);
    T::same('رقم الجوال', $d['leads']['fields'][1]['label']['ar']);
    T::same(['enabled', 'open_now', 'today', 'next_open', 'timezone', 'closed_note'], array_keys($d['hours']));
    T::true($d['hours']['open_now'], 'hours off = always open');
    T::same(['require_consent' => false, 'notice' => ['en' => '', 'ar' => ''], 'policy_url' => 'https://example.ae/privacy', 'chat_days' => 30], $d['privacy']);
    T::same(4, count($d['assistant']['starters']['ar']), 'pack starters fill empty starters');

    $off = lead_yuzu(['leads' => ['enabled' => false], 'assistant' => ['starters' => ['en' => ['Mine?']]]]);
    $d = $off->api()->handle(api_request('GET', '/config'))->data();
    T::same(['enabled' => false, 'fields' => []], $d['leads']);
    T::same(['en' => ['Mine?'], 'ar' => []], $d['assistant']['starters']);
    T::same('general', $d['pack']);
});

// ------------------------------------------------------------------ /lead

T::test('lead: saved encrypted at rest, with blind indexes and consent', function () {
    $yuzu = lead_yuzu(['pack' => 'real_estate']);
    $api = $yuzu->api();
    $conv = $api->handle(api_request('POST', '/chat', ['message' => 'Hi']))->data()['conversation'];
    $r = $api->handle(api_request('POST', '/lead', lead_body(['interest' => 'buy', 'area' => 'JVC', 'message' => 'Call after 5 please'], ['conversation' => $conv])));
    T::same(200, $r->status, $r->body);
    $d = $r->data();
    T::true($d['ok']);
    T::true(is_int($d['lead_id']));
    T::same($conv, $d['conversation']);
    T::same('Thanks Sara! The team will contact you soon.', $d['message']);

    $raw = $yuzu->store()->db()->one('SELECT * FROM {leads} WHERE id = ?', [$d['lead_id']]);
    $dump = json_encode($raw, JSON_UNESCAPED_UNICODE);
    // Long enough needles that random ciphertext can't contain them by chance
    foreach (['501234567', 'Sara@Example', 'Call after 5', '"buy"', '"JVC"'] as $plain) {
        T::notContains($plain, $dump, 'no plaintext ' . $plain);
    }
    T::true(str_starts_with($raw['phone_enc'], 'v1:'));
    T::same(null, $yuzu->crypto()->decrypt($raw['phone_enc'], 'lead:name'), 'bound to its field');
    T::same('+971501234567', $yuzu->crypto()->decrypt($raw['phone_enc'], 'lead:phone'));
    T::same($yuzu->leads()->phoneHash('+971501234567'), $raw['phone_hash']);
    T::same($yuzu->leads()->emailHash('sara@example.com'), $raw['email_hash'], 'email hashed lower-case');
    T::same('v1', $raw['consent_version']);
    T::true($raw['consent_at'] !== null);

    $lead = $yuzu->leads()->get($d['lead_id']);
    T::same(['interest' => 'buy', 'area' => 'JVC'], $lead['fields']);
    T::same('Sara@Example.com', $lead['email']);
    T::same('/listings/123', $lead['page']);
    T::true((bool) preg_match('/^YZ-[A-HJ-NP-Z2-9]{4}$/', (string) $lead['ref']), 'conversation got a ref');
    T::false($lead['notified'], 'no email, webhook or callback set up');
    T::same(1, count($yuzu->leads()->findByPhone((string) Phone::normalise('+971 50 123 4567'))));
    T::same(1, count($yuzu->leads()->findByEmail('SARA@example.COM')));
});

T::test('lead: without a conversation a consented one is created', function () {
    $yuzu = lead_yuzu();
    $d = $yuzu->api()->handle(api_request('POST', '/lead', lead_body([], ['conversation' => null])))->data();
    T::true($d['ok']);
    $c = $yuzu->store()->conversation($d['conversation']);
    T::true($c !== null && $c['consent_at'] !== null);
    T::same((int) $c['id'], $yuzu->leads()->get($d['lead_id'])['conversation_id']);
});

T::test('lead: consent, honeypot, validation messages and leads switched off', function () {
    $yuzu = lead_yuzu(['pack' => 'real_estate']);
    $api = $yuzu->api();
    $r = $api->handle(api_request('POST', '/lead', lead_body(['interest' => 'buy'], ['consent' => false])));
    T::same(400, $r->status);
    T::same('consent_required', $r->data()['error']);
    T::same('consent_required', $api->handle(api_request('POST', '/lead', lead_body(['interest' => 'buy'], ['consent' => 'yes'])))->data()['error']);

    $r = $api->handle(api_request('POST', '/lead', lead_body(['interest' => 'buy'], ['website' => 'http://spam.example'])));
    T::same(200, $r->status);
    T::true($r->data()['ok']);
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {leads}'), 'honeypot stores nothing');
    T::same([], $GLOBALS['lead_mails'], 'and sends nothing');

    $r = $api->handle(api_request('POST', '/lead', lead_body(['name' => '', 'phone' => '059 123 4567', 'email' => 'nope', 'interest' => 'steal', 'area' => str_repeat('a', 81)], ['lang' => 'ar'])));
    T::same(422, $r->status);
    $d = $r->data();
    T::same('lead_invalid', $d['error']);
    T::same(['name', 'phone', 'email', 'interest', 'area'], array_keys($d['fields']));
    T::contains('رقم جوال', $d['fields']['phone']);
    T::true(\Yuzu\Support\Text::isArabic($d['message']));
    T::same('Please choose one of the options.', $api->handle(api_request('POST', '/lead', lead_body()))->data()['fields']['interest'], 'required pack field');
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {leads}'));

    $off = lead_yuzu(['leads' => ['enabled' => false]]);
    T::same(404, $off->api()->handle(api_request('POST', '/lead', lead_body()))->status);
    T::same(403, $yuzu->api()->handle(api_request('POST', '/lead', lead_body(), 'https://evil.example'))->status, 'origin rules as /chat');
});

T::test('lead: email off/required and message limits', function () {
    $yuzu = lead_yuzu(['leads' => ['fields' => ['email' => 'required', 'message' => 'off']]]);
    $api = $yuzu->api();
    T::same(['email'], array_keys($api->handle(api_request('POST', '/lead', lead_body(['email' => ''])))->data()['fields']));
    T::same(['email'], array_keys($api->handle(api_request('POST', '/lead', lead_body(['email' => str_repeat('a', 180) . '@example.com'])))->data()['fields']));
    $d = $api->handle(api_request('POST', '/lead', lead_body(['message' => 'ignored'])))->data();
    T::same(null, $yuzu->leads()->get($d['lead_id'])['message'], 'message off: not stored');

    $y2 = lead_yuzu();
    $r = $y2->api()->handle(api_request('POST', '/lead', lead_body(['email' => '', 'message' => str_repeat('m', 501)])));
    T::same(['message'], array_keys($r->data()['fields']));
});

T::test('lead: 3 per conversation and 5 per visitor per hour', function () {
    $yuzu = lead_yuzu();
    $api = $yuzu->api();
    $conv = $api->handle(api_request('POST', '/chat', ['message' => 'Hi']))->data()['conversation'];
    for ($i = 0; $i < 3; $i++) {
        T::same(200, $api->handle(api_request('POST', '/lead', lead_body([], ['conversation' => $conv])))->status);
    }
    $r = $api->handle(api_request('POST', '/lead', lead_body([], ['conversation' => $conv])));
    T::same(429, $r->status);
    T::same('rate_limited', $r->data()['error']);

    T::same(200, $api->handle(api_request('POST', '/lead', lead_body()))->status);
    T::same(200, $api->handle(api_request('POST', '/lead', lead_body()))->status);
    $r = $api->handle(api_request('POST', '/lead', lead_body()));
    T::same(429, $r->status, '6th from the same visitor within the hour');
    T::same('3600', $r->headers['Retry-After']);
    T::same(200, $api->handle(api_request('POST', '/lead', lead_body(), 'https://example.ae', '10.9.9.9'))->status, 'another visitor');
});

T::test('lead: outside working hours the answer says when the team opens', function () {
    $yuzu = lead_yuzu(['hours' => ['enabled' => true, 'week' => ['mon' => [], 'tue' => [], 'wed' => [], 'thu' => [], 'fri' => [], 'sat' => [], 'sun' => []]]]);
    $yuzu->settings()->save('hours.closed_dates', []);
    $d = $yuzu->api()->handle(api_request('POST', '/lead', lead_body()))->data();
    T::same('Thanks Sara! The team will contact you soon.', $d['message'], 'never opens within 14 days: plain thanks');

    $tomorrow = strtolower((new DateTimeImmutable('tomorrow', new DateTimeZone('Asia/Dubai')))->format('D'));
    $week = array_fill_keys(Hours::DAYS, []);
    $week[$tomorrow] = [['09:00', '17:00']];
    $closed = lead_yuzu(['hours' => ['enabled' => true, 'week' => $week]]);
    $d = $closed->api()->handle(api_request('POST', '/lead', lead_body([], ['lang' => 'ar'])))->data();
    T::contains('سيتواصل معك الفريق عند بدء الدوام', $d['message']);
    T::contains('9:00', $d['message']);
});

T::test('lead: email notification is plain text and header-injection safe', function () {
    $yuzu = lead_yuzu(['pack' => 'real_estate', 'leads' => ['notify_email' => 'sales@example.ae']]);
    $d = $yuzu->api()->handle(api_request('POST', '/lead', lead_body(['name' => "Sara\r\nBcc: victim@example.com", 'interest' => 'off_plan', 'message' => '<b>hi</b>'])))->data();
    T::true($d['ok'], json_encode($d));
    T::same(1, count($GLOBALS['lead_mails']));
    $mail = $GLOBALS['lead_mails'][0];
    T::same('sales@example.ae', $mail['to']);
    T::same('New lead from your website assistant - Ref ' . $yuzu->leads()->get($d['lead_id'])['ref'], $mail['subject']);
    T::same('text/plain; charset=UTF-8', $mail['headers']['Content-Type']);
    foreach ($mail['headers'] as $k => $v) {
        T::false((bool) preg_match('/[\r\n]/', $k . $v), 'no CR/LF in headers');
    }
    T::notContains("\r", $mail['body']);
    T::contains('Phone: +971501234567', $mail['body']);
    T::contains('I want to: Buy off-plan', $mail['body'], 'choice shown with its label');
    T::contains('Page: https://example.ae/listings/123', $mail['body']);
    T::contains('<b>hi</b>', $mail['body'], 'plain text, as typed');
    T::notContains("\nBcc:", $mail['body'], 'name was cleaned to one line');

    T::same('Sara Bcc: victim@example.com', Notifier::headerSafe("Sara\r\nBcc: victim@example.com"));
});

T::test('lead: signed webhook, on_lead callback, and failures never fail the request', function () {
    $transport = new RecordingTransport();
    $seen = [];
    $yuzu = lead_yuzu(['leads' => ['webhook_url' => 'https://hooks.example.com/yuzu']], [
        'transport' => $transport,
        'on_lead' => function (array $lead) use (&$seen) {
            $seen[] = $lead['phone'];
        },
    ]);
    $d = $yuzu->api()->handle(api_request('POST', '/lead', lead_body()))->data();
    T::true($d['ok']);
    T::same(1, count($transport->posts));
    $post = $transport->posts[0];
    T::same('https://hooks.example.com/yuzu', $post['url']);
    T::same(5, $post['timeout']);
    $h = $post['headers'];
    T::same('t=' . $h['X-Yuzu-Timestamp'] . ',v1=' . hash_hmac('sha256', $h['X-Yuzu-Timestamp'] . '.' . $h['X-Yuzu-Delivery'] . '.' . $post['body'], $yuzu->crypto()->webhookKey()), $h['X-Yuzu-Signature']);
    $body = json_decode($post['body'], true);
    T::same('lead.created', $body['event']);
    T::same('+971501234567', $body['lead']['phone']);
    T::same(['name' => 'Palm Homes', 'url' => 'https://example.ae'], $body['site']);
    T::same(['+971501234567'], $seen);
    T::true($yuzu->leads()->get($d['lead_id'])['notified']);

    // A failing webhook and a throwing callback: still 200, notified stays false
    $bad = lead_yuzu(['leads' => ['webhook_url' => 'https://hooks.example.com/yuzu']], [
        'transport' => new RecordingTransport(500),
        'on_lead' => fn () => throw new RuntimeException('host bug'),
    ]);
    $d = $bad->api()->handle(api_request('POST', '/lead', lead_body()))->data();
    T::true($d['ok']);
    T::false($bad->leads()->get($d['lead_id'])['notified']);
});

T::test('webhook: https only and never to private, loopback or link-local addresses', function () {
    $yuzu = lead_yuzu([], ['webhook_resolver' => fn (string $host) => match ($host) {
        'internal.example.com' => ['10.0.0.5'],
        'mixed.example.com' => ['93.184.216.34', '127.0.0.1'],
        'v6.example.com' => ['fd00::1'],
        'nowhere.example.com' => [],
        default => ['93.184.216.34'],
    }]);
    $n = $yuzu->notifier();
    T::same(null, $n->checkUrl('https://hooks.example.com/x'));
    T::same('not https', $n->checkUrl('http://hooks.example.com/x'));
    T::same('not https', $n->checkUrl('https://user:pw@hooks.example.com/x'));
    foreach (['https://127.0.0.1/x', 'https://10.1.2.3/', 'https://172.16.0.1/', 'https://172.31.255.255/', 'https://192.168.1.1/', 'https://169.254.169.254/latest/meta-data',
        'https://[::1]/', 'https://[fc00::1]/', 'https://[::ffff:127.0.0.1]/', 'https://localhost/', 'https://internal.example.com/', 'https://mixed.example.com/', 'https://v6.example.com/', 'https://0.0.0.0/'] as $url) {
        T::same('blocked', $n->checkUrl($url), $url);
    }
    T::same('unresolved', $n->checkUrl('https://nowhere.example.com/'));
    T::false(Notifier::privateIp('172.32.0.1'));
    T::false(Notifier::privateIp('8.8.8.8'));
    T::false(Notifier::privateIp('2001:4860:4860::8888'));

    $t = new RecordingTransport();
    $blocked = lead_yuzu(['leads' => ['webhook_url' => 'https://internal.example.com/hook']], ['transport' => $t, 'webhook_resolver' => fn () => ['192.168.0.10']]);
    T::true($blocked->api()->handle(api_request('POST', '/lead', lead_body()))->data()['ok']);
    T::same([], $t->posts, 'nothing sent to a private address');
});

// ------------------------------------------------------------------ /chat: lead marker and consent gate

T::test('chat: [[lead]] is removed and offers the form until a lead is saved', function () {
    $yuzu = lead_yuzu();
    $api = $yuzu->api();
    $d = $api->handle(api_request('POST', '/chat', ['message' => 'Can someone call me? #lead']))->data();
    T::notContains('[[lead]]', $d['reply']);
    T::true($d['offer_lead']);
    T::false($d['no_info']);
    $plain = $api->handle(api_request('POST', '/chat', ['message' => 'Opening hours?', 'conversation' => $d['conversation']]))->data();
    T::false($plain['offer_lead']);

    T::same(200, $api->handle(api_request('POST', '/lead', lead_body([], ['conversation' => $d['conversation']])))->status);
    T::false($api->handle(api_request('POST', '/chat', ['message' => 'Call me #lead', 'conversation' => $d['conversation']]))->data()['offer_lead'], 'already saved');

    $noInfo = $api->handle(api_request('POST', '/chat', ['message' => 'Boats? #noinfo']))->data();
    T::true($noInfo['no_info']);
    T::true($noInfo['offer_lead'], 'offer_on_no_info');

    $quiet = lead_yuzu(['leads' => ['offer_on_no_info' => false]])->api();
    T::false($quiet->handle(api_request('POST', '/chat', ['message' => 'Boats? #noinfo']))->data()['offer_lead']);
    T::true($quiet->handle(api_request('POST', '/chat', ['message' => 'Call me #lead']))->data()['offer_lead']);

    $off = lead_yuzu(['leads' => ['enabled' => false]])->api();
    $d = $off->handle(api_request('POST', '/chat', ['message' => 'Call me #lead']))->data();
    T::false($d['offer_lead']);
    T::notContains('[[lead]]', $d['reply']);
});

T::test('chat: with require_consent a consented conversation is needed', function () {
    $yuzu = lead_yuzu(['privacy' => ['require_consent' => true]]);
    $api = $yuzu->api();
    $r = $api->handle(api_request('POST', '/chat', ['message' => 'Hi']));
    T::same(400, $r->status);
    T::same('consent_required', $r->data()['error']);
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {messages}'));

    $c = $api->handle(api_request('POST', '/consent', ['conversation' => null, 'lang' => 'en']))->data();
    T::true($c['ok']);
    T::same(200, $api->handle(api_request('POST', '/chat', ['message' => 'Hi', 'conversation' => $c['conversation']]))->status);

    // Consenting an existing conversation keeps its token; a fresh one (New chat) needs consent again
    $again = $api->handle(api_request('POST', '/consent', ['conversation' => $c['conversation']]))->data();
    T::same($c['conversation'], $again['conversation']);
    $other = lead_yuzu()->api()->handle(api_request('POST', '/chat', ['message' => 'Hi']))->data()['conversation'];
    T::same('consent_required', $api->handle(api_request('POST', '/chat', ['message' => 'Hi', 'conversation' => $other]))->data()['error']);
    T::same(403, $api->handle(api_request('POST', '/consent', ['conversation' => null], 'https://evil.example'))->status);
});

// ------------------------------------------------------------------ /forget

T::test('forget: deletes the conversation, its messages and its leads; unknown tokens 204', function () {
    $yuzu = lead_yuzu();
    $api = $yuzu->api();
    $conv = $api->handle(api_request('POST', '/chat', ['message' => 'Hi']))->data()['conversation'];
    $api->handle(api_request('POST', '/lead', lead_body([], ['conversation' => $conv])));
    $keep = $api->handle(api_request('POST', '/lead', lead_body(['name' => 'Omar'], ['conversation' => null])))->data()['lead_id'];

    T::same(204, $api->handle(api_request('POST', '/forget', ['conversation' => $conv]))->status);
    T::same(null, $yuzu->store()->conversation($conv));
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {messages}'));
    T::same([$keep], array_map('intval', array_column($yuzu->store()->db()->all('SELECT id FROM {leads}'), 'id')), "another visitor's lead stays");
    T::same(204, $api->handle(api_request('POST', '/forget', ['conversation' => str_repeat('a', 32)]))->status);
    T::same(204, $api->handle(api_request('POST', '/forget', []))->status);
});

// ------------------------------------------------------------------ /handoff

T::test('handoff: WhatsApp link with an AI summary of the visitor messages and a ref', function () {
    $provider = new LeadTextProvider("**I'm looking for a 2-bedroom flat in JVC** to rent.\n[[no-info]]");
    $yuzu = lead_yuzu([], ['providers' => [$provider]]);
    $api = $yuzu->api();
    $conv = $api->handle(api_request('POST', '/chat', ['message' => 'Do you have 2 bed flats in JVC for rent?']))->data()['conversation'];
    $d = $api->handle(api_request('POST', '/handoff', ['conversation' => $conv, 'lang' => 'en']))->data();
    T::true($d['ok']);
    T::true((bool) preg_match('/^YZ-[A-HJ-NP-Z2-9]{4}$/', $d['ref']));
    T::true(str_starts_with($d['url'], 'https://wa.me/971500000000?text='));
    $text = rawurldecode(substr($d['url'], strpos($d['url'], '?text=') + 6));
    T::same("Hello Palm Homes!\n\nI'm looking for a 2-bedroom flat in JVC to rent.\n\nRef: " . $d['ref'], $text);

    $call = end($provider->calls);
    T::same(120, $call['options']['max_tokens'], 'summary uses a small token budget');
    T::contains('Do you have 2 bed flats', $call['messages'][1]['content']);
    T::notContains("I'm looking", $call['messages'][1]['content'], "only the visitor's messages");
    T::same('summary', $yuzu->store()->db()->value('SELECT purpose FROM {ai_usage} ORDER BY id DESC LIMIT 1'));

    // The ref is stored and stable
    T::same($d['ref'], $api->handle(api_request('POST', '/handoff', ['conversation' => $conv]))->data()['ref']);
    T::same($d['ref'], $yuzu->store()->db()->value('SELECT ref FROM {conversations} WHERE token = ?', [$conv]));
});

T::test('handoff: falls back to the last question, greeting only without a chat, Arabic, limits', function () {
    $failing = new ScriptedProvider('down', ['server_error']);
    $yuzu = lead_yuzu([], ['providers' => [new LeadTextProvider('ok'), $failing]]);
    $api = $yuzu->api();
    $conv = $api->handle(api_request('POST', '/chat', ['message' => 'مرحبا، أبحث عن فيلا في دبي هيلز ' . str_repeat('ب', 300)]))->data()['conversation'];
    // Make the summary fail: only the failing provider is left
    $broken = new Yuzu(['secret' => TEST_SECRET, 'database' => $yuzu->store()->db(), 'providers' => [$failing],
        'config' => ['site' => ['name' => 'Palm Homes', 'url' => 'https://example.ae'], 'assistant' => ['whatsapp' => 'https://wa.me/971500000000']]]);
    $d = $broken->api()->handle(api_request('POST', '/handoff', ['conversation' => $conv]))->data();
    $text = rawurldecode(substr($d['url'], strpos($d['url'], '?text=') + 6));
    T::true(str_starts_with($text, 'مرحباً Palm Homes!'), 'conversation language');
    T::contains('أبحث عن فيلا في دبي هيلز', $text);
    T::contains('…', $text, 'last question cut to 200 characters');
    T::contains('(Ref): ' . $d['ref'], $text);
    T::true(mb_strlen($text) <= 600);

    $none = $api->handle(api_request('POST', '/handoff', ['conversation' => null, 'lang' => 'en']))->data();
    T::same(null, $none['ref']);
    T::same('https://wa.me/971500000000?text=' . rawurlencode('Hello Palm Homes!'), $none['url']);
    T::same(null, $api->handle(api_request('POST', '/handoff', ['conversation' => str_repeat('f', 32)]))->data()['ref'], 'unknown token');

    $noWa = lead_yuzu(['assistant' => ['whatsapp' => '']]);
    T::same(404, $noWa->api()->handle(api_request('POST', '/handoff', ['conversation' => null]))->status);

    $limited = lead_yuzu()->api();
    for ($i = 0; $i < 10; $i++) {
        T::same(200, $limited->handle(api_request('POST', '/handoff', []))->status);
    }
    T::same(429, $limited->handle(api_request('POST', '/handoff', []))->status);
});

// ------------------------------------------------------------------ storage

T::test('migration 3: repeatable, ref unique with many NULLs, FK sets leads free', function () {
    $yuzu = lead_yuzu();
    $db = $yuzu->store()->db();
    T::same(Schema::VERSION, (new Schema($db))->migrate());
    T::same(Schema::VERSION, (new Schema($db))->migrate(), 'running again is safe');
    $a = $yuzu->store()->createConversation(null, null, 'en');
    $b = $yuzu->store()->createConversation(null, null, 'en');
    T::same(2, (int) $db->value('SELECT COUNT(*) FROM {conversations} WHERE ref IS NULL'));
    $ref = $yuzu->store()->conversationRef((int) $a['id']);
    T::throws(fn () => $db->run('UPDATE {conversations} SET ref = ? WHERE id = ?', [$ref, $b['id']]), PDOException::class);
    T::same($ref, $yuzu->store()->conversationRef((int) $a['id']));
    T::same($ref, $yuzu->store()->conversationByRef(strtolower(str_replace('-', '', $ref)))['ref'] ?? null);
    // A code that itself starts with YZ
    T::same('YZ-YZZF', Store::normaliseRef('YZZF'));
    T::same('YZ-YZZF', Store::normaliseRef('yz-yzzf'));
    T::same('YZ-YZZF', Store::normaliseRef('YZYZZF'));
    T::same(null, Store::normaliseRef('YZZ'));

    $id = $yuzu->api()->handle(api_request('POST', '/lead', lead_body([], ['conversation' => $a['token']])))->data()['lead_id'];
    $db->run('DELETE FROM {conversations} WHERE id = ?', [$a['id']]);
    T::same(null, $db->value('SELECT conversation_id FROM {leads} WHERE id = ?', [$id]), 'ON DELETE SET NULL');
});

T::test('migration 3 upgrades a version 2 database', function () {
    $db = Database::sqlite(':memory:');
    (new Schema($db))->migrate();
    // Back to version 2: drop what migration 3 added
    $db->pdo()->exec('DROP TABLE yuzu_leads');
    $db->pdo()->exec('DROP INDEX yuzu_conversations_ref');
    $db->pdo()->exec('ALTER TABLE yuzu_conversations DROP COLUMN ref');
    $db->pdo()->exec('ALTER TABLE yuzu_conversations DROP COLUMN consent_at');
    $db->run("UPDATE {meta} SET value = '2' WHERE name = 'schema_version'");
    $db->insert('conversations', ['token' => str_repeat('a', 32), 'message_count' => 0, 'created_at' => Database::now(), 'last_message_at' => Database::now()]);
    T::same(2, (new Schema($db))->version());
    T::same(Schema::VERSION, (new Schema($db))->migrate());
    T::same(null, $db->value('SELECT ref FROM {conversations}'));
    T::same(0, (int) $db->value('SELECT COUNT(*) FROM {leads}'));
});

T::test('cleanup deletes leads older than retention.lead_days', function () {
    $yuzu = lead_yuzu(['retention' => ['lead_days' => 30]]);
    $api = $yuzu->api();
    $old = $api->handle(api_request('POST', '/lead', lead_body()))->data()['lead_id'];
    $new = $api->handle(api_request('POST', '/lead', lead_body(['name' => 'Omar'])))->data()['lead_id'];
    $yuzu->store()->db()->run('UPDATE {leads} SET created_at = ? WHERE id = ?', [Database::now(-31 * 86400), $old]);
    $result = $yuzu->cleanup();
    T::same(1, $result[3]);
    T::same(null, $yuzu->leads()->get($old));
    T::true($yuzu->leads()->get($new) !== null);
});

// ------------------------------------------------------------------ admin

function lead_admin(array $config = [], array $options = []): array
{
    $yuzu = lead_yuzu($config, $options);
    $c = new AdminClient($yuzu->admin());
    $c->json('POST', '/api/setup', ['code' => $yuzu->crypto()->setupCode(), 'password' => ADMIN_PASSWORD]);
    return [$yuzu, $c];
}

T::test('admin leads: list, filters, search by ref, phone, email and name; detail, update, delete', function () {
    [$yuzu, $c] = lead_admin(['pack' => 'real_estate']);
    $api = $yuzu->api();
    $conv = $api->handle(api_request('POST', '/chat', ['message' => 'Villas?']))->data()['conversation'];
    $sara = $api->handle(api_request('POST', '/lead', lead_body(['interest' => 'buy'], ['conversation' => $conv])))->data()['lead_id'];
    $omar = $api->handle(api_request('POST', '/lead', lead_body(['name' => 'Omar Al Hashimi', 'phone' => '+44 7700 900123', 'email' => '', 'interest' => 'rent'])))->data()['lead_id'];

    $list = $c->json('GET', '/api/leads');
    T::same(2, $list['total']);
    T::same([$omar, $sara], array_column($list['items'], 'id'));
    T::same(['id', 'created_at', 'name', 'phone', 'email', 'fields', 'status', 'page', 'lang', 'conversation_id', 'ref', 'notified'], array_keys($list['items'][0]));
    T::same(['interest' => 'rent'], $list['items'][0]['fields']);

    $ref = $yuzu->leads()->get($sara)['ref'];
    T::same([$sara], array_column($c->json('GET', '/api/leads?q=' . urlencode(strtolower($ref)))['items'], 'id'), 'by ref');
    T::same([$sara], array_column($c->json('GET', '/api/leads?q=' . urlencode('0501234567'))['items'], 'id'), 'by phone');
    T::same([$omar], array_column($c->json('GET', '/api/leads?q=' . urlencode('+447700900123'))['items'], 'id'));
    T::same([$sara], array_column($c->json('GET', '/api/leads?q=' . urlencode('SARA@example.com'))['items'], 'id'), 'by email');
    T::same([$omar], array_column($c->json('GET', '/api/leads?q=hashimi')['items'], 'id'), 'part of a name');
    T::same(0, $c->json('GET', '/api/leads?q=nobody')['total']);
    T::same(422, $c->call('GET', '/api/leads?status=deleted')->status);

    $d = $c->json('GET', '/api/leads/' . $sara);
    T::same('Sara', $d['lead']['name']);
    T::same($conv !== '', true);
    T::same($ref, $d['conversation']['ref']);
    T::true(array_key_exists('consent_at', $d['lead']) && $d['lead']['consent_at'] !== null);

    $u = $c->json('PUT', '/api/leads/' . $sara, ['status' => 'contacted', 'note' => 'Called, wants a viewing on Sat']);
    T::same('contacted', $u['lead']['status']);
    T::same('Called, wants a viewing on Sat', $u['lead']['note']);
    T::same(422, $c->call('PUT', '/api/leads/' . $sara, ['status' => 'won'])->status);
    T::same(422, $c->call('PUT', '/api/leads/' . $sara, ['note' => str_repeat('n', 1001)])->status);
    T::same(422, $c->call('PUT', '/api/leads/' . $sara, ['name' => 'x'])->status);
    T::same(null, $c->json('PUT', '/api/leads/' . $sara, ['note' => ''])['lead']['note']);
    T::same([$sara], array_column($c->json('GET', '/api/leads?status=contacted')['items'], 'id'));
    T::same([$omar], array_column($c->json('GET', '/api/leads?status=new')['items'], 'id'));

    // Conversation detail and search by ref
    $cid = $yuzu->leads()->get($sara)['conversation_id'];
    $cd = $c->json('GET', '/api/conversations/' . $cid)['conversation'];
    T::same($ref, $cd['ref']);
    T::same([$sara], $cd['leads']);
    T::same([$cid], array_column($c->json('GET', '/api/conversations?q=' . urlencode($ref))['items'], 'id'));

    T::same(200, $c->call('DELETE', '/api/leads/' . $omar)->status);
    T::same(404, $c->call('GET', '/api/leads/' . $omar)->status);
    T::same(404, $c->call('DELETE', '/api/leads/' . $omar)->status);
    T::same(401, (new AdminClient($yuzu->admin()))->call('GET', '/api/leads')->status, 'needs a login');
});

T::test('admin leads: CSV export with BOM, labels and formula injection neutralised', function () {
    [$yuzu, $c] = lead_admin(['pack' => 'real_estate']);
    $api = $yuzu->api();
    $api->handle(api_request('POST', '/lead', lead_body(['name' => '=HYPERLINK("http://evil.example","x")', 'interest' => 'off_plan', 'area' => '@SUM(A1)', 'message' => "-2+3\nline two"])));
    $api->handle(api_request('POST', '/lead', lead_body(['name' => 'Omar', 'interest' => 'buy'])));
    $r = $c->call('GET', '/api/leads/export.csv');
    T::same(200, $r->status);
    T::same('text/csv; charset=utf-8', $r->headers['Content-Type']);
    T::contains('attachment; filename="yuzu-leads-', $r->headers['Content-Disposition']);
    T::true(str_starts_with($r->body, "\xEF\xBB\xBF"));
    $rows = array_map(fn ($l) => str_getcsv($l, ',', '"', ''), explode("\n", trim(substr($r->body, 3))));
    T::same(['ID', 'Received (UTC)', 'Status', 'Name', 'Phone', 'Email', 'I want to', 'Property type', 'Area or community', 'Bedrooms', 'Budget (AED)', 'Timeframe', 'Message', 'Page', 'Language', 'Ref', 'Note', 'Consent (UTC)'], $rows[0]);
    $csv = substr($r->body, 3);
    T::contains("'=HYPERLINK", $csv);
    T::contains("'@SUM(A1)", $csv);
    T::contains("'+971501234567", $csv);
    T::contains("\"'-2+3\nline two\"", $csv);
    T::contains('Buy off-plan', $csv);
    T::same("'\tx", AdminApi::csvCell("\tx"));
    T::same("'\rx", AdminApi::csvCell("\rx"));
    T::same('Sara', AdminApi::csvCell('Sara'));
    T::same('', AdminApi::csvCell(null));
    T::same(1, substr_count($c->call('GET', '/api/leads/export.csv?status=closed')->body, "\n"), 'header only');
});

T::test('admin packs and test-notify', function () {
    $t = new RecordingTransport(404);
    [$yuzu, $c] = lead_admin(['leads' => ['notify_email' => 'sales@example.ae', 'webhook_url' => 'https://hooks.example.com/x']], ['transport' => $t]);
    $p = $c->json('GET', '/api/packs');
    T::same(['general', 'ecommerce', 'real_estate'], array_column($p['items'], 'id'));
    T::same(['id', 'label', 'topics', 'starters', 'lead_fields'], array_keys($p['items'][1]));

    $d = $c->json('POST', '/api/leads/test-notify');
    T::same('sent', $d['email']);
    T::same('failed', $d['webhook'], 'no reason: not a network probe');
    T::same($yuzu->crypto()->webhookKey(), $d['webhook_key']);
    T::contains('[Test]', $GLOBALS['lead_mails'][0]['subject']);
    T::same('lead.test', json_decode($t->posts[0]['body'], true)['event']);
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {leads}'), 'test data is not stored');

    [, $off] = lead_admin();
    T::same(['ok' => true, 'email' => 'off', 'webhook' => 'off'], array_slice($off->json('POST', '/api/leads/test-notify'), 0, 3));
});

T::test('admin privacy: find, export and erase by phone, email or ref; policy text', function () {
    [$yuzu, $c] = lead_admin();
    $api = $yuzu->api();
    $conv = $api->handle(api_request('POST', '/chat', ['message' => 'My email is sara@example.com, call me']))->data()['conversation'];
    $sara = $api->handle(api_request('POST', '/lead', lead_body([], ['conversation' => $conv])))->data()['lead_id'];
    $omarConv = $api->handle(api_request('POST', '/chat', ['message' => 'Hello']))->data()['conversation'];
    $omar = $api->handle(api_request('POST', '/lead', lead_body(['name' => 'Omar', 'phone' => '052 222 3333', 'email' => ''], ['conversation' => $omarConv])))->data()['lead_id'];

    $f = $c->json('POST', '/api/privacy/find', ['phone' => '+971 50 123 4567']);
    T::same([$sara], array_column($f['leads'], 'id'));
    T::same(1, count($f['conversations']));
    $f = $c->json('POST', '/api/privacy/find', ['email' => 'sara@example.com']);
    T::same([$sara], array_column($f['leads'], 'id'));
    $ref = $yuzu->leads()->get($omar)['ref'];
    T::same([$omar], array_column($c->json('POST', '/api/privacy/find', ['ref' => $ref])['leads'], 'id'));
    T::same(422, $c->call('POST', '/api/privacy/find', [])->status);
    T::same(422, $c->call('POST', '/api/privacy/find', ['phone' => 'abc'])->status);
    T::same(422, $c->call('POST', '/api/privacy/find', ['ref' => 'YZ-0000'])->status);

    $x = $c->call('POST', '/api/privacy/export', ['phone' => '0501234567']);
    T::same(200, $x->status);
    T::contains('attachment; filename="yuzu-privacy-export-', $x->headers['Content-Disposition']);
    $data = json_decode($x->body, true);
    T::same('Sara', $data['leads'][0]['name']);
    T::same('My email is sara@example.com, call me', $data['conversations'][0]['messages'][0]['content']);

    T::same(422, $c->call('POST', '/api/privacy/erase', ['phone' => '0501234567'])->status, 'needs confirm');
    $e = $c->json('POST', '/api/privacy/erase', ['phone' => '0501234567', 'confirm' => true]);
    T::same(['ok' => true, 'leads' => 1, 'conversations' => 1, 'mentions' => []], $e);
    T::same(null, $yuzu->leads()->get($sara));
    T::same(null, $yuzu->store()->conversation($conv));
    T::true($yuzu->leads()->get($omar) !== null, 'others untouched');
    T::true($yuzu->store()->conversation($omarConv) !== null);

    $p = $c->json('GET', '/api/privacy/policy-text');
    T::contains('Palm Homes', $p['en']);
    T::contains('30 days', $p['en']);
    T::contains('365 days', $p['en']);
    T::contains('mock', $p['en'], 'AI providers in the chain');
    T::contains('حذف محادثتي', $p['ar']);
});

T::test('admin settings: pack, leads, hours, privacy and lead retention rules', function () {
    [$yuzu, $c] = lead_admin();
    $s = $c->json('GET', '/api/settings');
    T::same('general', $s['settings']['pack']);
    T::same(['enabled' => true, 'fields' => ['email' => 'optional', 'message' => 'optional'], 'offer_on_no_info' => true, 'notify_email' => '', 'webhook_url' => ''], $s['settings']['leads']);
    T::same(7, count($s['settings']['hours']['week']));
    T::same(365, $s['settings']['retention']['lead_days']);
    T::same($yuzu->crypto()->webhookKey(), $s['webhook_key']);

    $saved = $c->json('PUT', '/api/settings', [
        'pack' => 'real_estate',
        'leads' => ['fields' => ['email' => 'required'], 'notify_email' => ' sales@example.ae ', 'webhook_url' => 'https://hooks.example.com/x'],
        'hours' => ['enabled' => true, 'timezone' => 'Asia/Riyadh', 'week' => ['sun' => [['09:00', '17:00']]], 'closed_dates' => ['2026-12-25', '2026-12-02', '2026-12-25'], 'closed_note' => ['ar' => 'عطلة']],
        'privacy' => ['require_consent' => true, 'notice' => ['en' => 'We keep chats.'], 'policy_url' => 'https://example.ae/privacy'],
        'retention' => ['lead_days' => 90],
    ])['settings'];
    T::same('real_estate', $saved['pack']);
    T::same('required', $saved['leads']['fields']['email']);
    T::same('optional', $saved['leads']['fields']['message']);
    T::same('sales@example.ae', $saved['leads']['notify_email']);
    T::same([['09:00', '17:00']], $saved['hours']['week']['sun']);
    T::same([], $saved['hours']['week']['mon'], 'days not sent are closed');
    T::same(['2026-12-02', '2026-12-25'], $saved['hours']['closed_dates']);
    T::same('Asia/Riyadh', $saved['hours']['timezone']);
    T::true($saved['privacy']['require_consent']);
    T::same(90, $saved['retention']['lead_days']);
    $fresh = new Yuzu(['secret' => TEST_SECRET, 'database' => $yuzu->store()->db(), 'providers' => [new MockProvider()]]);
    T::same('real_estate', $fresh->pack()['id']);
    T::same([['09:00', '17:00']], $fresh->settings()->get('hours.week.sun'));

    $bad = [
        'pack' => ['pack' => 'cars'],
        'leads.fields.email' => ['leads' => ['fields' => ['email' => 'maybe']]],
        'leads.notify_email' => ['leads' => ['notify_email' => "a@b.c\r\nBcc: x@y.z"]],
        'leads.webhook_url' => ['leads' => ['webhook_url' => 'http://hooks.example.com']],
        'hours.timezone' => ['hours' => ['timezone' => 'Mars/Olympus']],
        'hours.week.fri.0' => ['hours' => ['week' => ['fri' => [['22:00', '02:00']]]]],
        'hours.week.mon.1' => ['hours' => ['week' => ['mon' => [['09:00', '13:00'], ['12:00', '18:00']]]]],
        'hours.week.tue.0' => ['hours' => ['week' => ['tue' => [['9am', '5pm']]]]],
        'hours.week.funday' => ['hours' => ['week' => ['funday' => []]]],
        'hours.week' => ['hours' => ['week' => 'always']],
        'hours.closed_dates' => ['hours' => ['closed_dates' => ['2026-02-30']]],
        'hours.closed_note.en' => ['hours' => ['closed_note' => ['en' => str_repeat('x', 401)]]],
        'privacy.notice.ar' => ['privacy' => ['notice' => ['ar' => str_repeat('x', 401)]]],
        'privacy.policy_url' => ['privacy' => ['policy_url' => 'javascript:alert(1)']],
        'retention.lead_days' => ['retention' => ['lead_days' => 1096]],
        'privacy.require_consent' => ['privacy' => ['require_consent' => 'yes']],
    ];
    foreach ($bad as $path => $body) {
        $d = $c->json('PUT', '/api/settings', $body, 422);
        T::true(isset($d['fields'][$path]), $path . ': ' . json_encode($d['fields']));
    }
    foreach (['https://127.0.0.1/x', 'https://localhost/x', 'https://[::1]/x', 'https://192.168.1.10/hook'] as $url) {
        T::true(isset($c->json('PUT', '/api/settings', ['leads' => ['webhook_url' => $url]], 422)['fields']['leads.webhook_url']), $url);
    }
    T::same(61, count(array_map(fn ($i) => sprintf('2027-01-%02d', $i % 28 + 1), range(0, 60))));
    $many = array_map(fn ($i) => (new DateTimeImmutable('2027-01-01'))->modify("+$i day")->format('Y-m-d'), range(0, 60));
    T::true(isset($c->json('PUT', '/api/settings', ['hours' => ['closed_dates' => $many]], 422)['fields']['hours.closed_dates']), 'at most 60');
});

T::test('admin overview counts leads this week', function () {
    [$yuzu, $c] = lead_admin();
    $yuzu->api()->handle(api_request('POST', '/lead', lead_body()));
    T::same(1, $c->json('GET', '/api/overview')['week']['leads']);
});
