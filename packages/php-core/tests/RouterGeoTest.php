<?php

declare(strict_types=1);

use Yuzu\Ai\CallContext;
use Yuzu\Ai\Router;
use Yuzu\Config\Defaults;
use Yuzu\Http\Request;
use Yuzu\Providers\Catalog;

const GEO_GEMINI = 'gemini-3.5-flash-lite';
const GEO_GROQ = 'openai/gpt-oss-20b';

/** Gemini (free plan unless $plans says otherwise) then Groq, both keyed, on a fake transport. @return array{0: Router, 1: FakeTransport, 2: Yuzu\Store\Store} */
function geo_router(array $plans = [], string $mode = 'free_only', ?FakeGate $gate = null): array
{
    $t = new FakeTransport();
    $entries = (new Catalog())->entries(
        [['provider' => 'gemini', 'model' => GEO_GEMINI], ['provider' => 'groq', 'model' => GEO_GROQ]],
        ['gemini' => ['key' => 'gemini-test-key'], 'groq' => ['key' => 'groq-test-key']],
        $t,
        ['plans' => $plans],
    );
    $store = make_yuzu()->store();
    return [new Router($entries, $store, Defaults::all()['limits'], $gate, $mode), $t, $store];
}

/** Which providers the transport was asked, by host. @return list<string> */
function geo_hosts(FakeTransport $t): array
{
    return array_map(static fn (array $r): string => str_contains($r['url'], 'googleapis') ? 'gemini' : (str_contains($r['url'], 'groq') ? 'groq' : $r['url']), $t->requests);
}

/** No request body or header carries a country (code or field name). */
function geo_assert_no_country(FakeTransport $t, array $codes): void
{
    T::true($t->requests !== [], 'requests were made');
    foreach ($t->requests as $r) {
        $sent = strtolower((string) json_encode([$r['body'], $r['headers']]));
        T::notContains('country', $sent, 'no country field');
        T::notContains('cf-ipcountry', $sent);
        foreach ($codes as $code) {
            T::notContains('"' . strtolower($code) . '"', $sent, 'no country code ' . $code);
        }
    }
}

$geoMessages = [['role' => 'user', 'content' => 'Do you deliver to Dubai Marina?']];

T::test('router geo: gemini free entry carries the restriction', function () {
    [$router] = geo_router();
    $gemini = $router->entries()[0];
    T::same('gemini:' . GEO_GEMINI, $gemini->slot());
    T::same('free', $gemini->billing);
    T::true(in_array('DE', $gemini->restrictedRegions, true));
    T::same([], $router->entries()[1]->restrictedRegions, 'groq is unrestricted');
});

T::test('router geo: gemini free skipped for DE', function () use ($geoMessages) {
    [$router, $t] = geo_router();
    $t->push(200, FakeTransport::ok('from groq'));
    $r = $router->generate($geoMessages, 'chat', [], new CallContext(1, 'DE', 'chat'));
    T::same('from groq', $r->text);
    T::same(['groq'], geo_hosts($t));
    foreach (['GB', 'CH', 'NO', 'EU', 'HU', 'fr'] as $code) {
        $t->requests = [];
        $t->push(200, FakeTransport::ok('from groq'));
        $router->generate($geoMessages, 'chat', [], new CallContext(1, $code, 'chat'));
        T::same(['groq'], geo_hosts($t), $code);
    }
});

T::test('router geo: skipped for unknown', function () use ($geoMessages) {
    [$router, $t] = geo_router();
    foreach ([null, new CallContext(null, null, 'chat'), new CallContext(2, 'XX', 'chat'), new CallContext(2, 'T1', 'chat'), new CallContext(2, 'Germany', 'chat')] as $ctx) {
        $t->requests = [];
        $t->push(200, FakeTransport::ok('from groq'));
        T::same('from groq', $router->generate($geoMessages, 'chat', [], $ctx)->text);
        T::same(['groq'], geo_hosts($t));
    }
});

T::test('router geo: used for AE', function () use ($geoMessages) {
    [$router, $t] = geo_router();
    $t->push(200, FakeTransport::ok('from gemini'));
    T::same('from gemini', $router->generate($geoMessages, 'chat', [], new CallContext(3, 'AE', 'chat'))->text);
    T::same(['gemini'], geo_hosts($t));
    // Inherited through within(), as nested helper calls are
    $t->push(200, FakeTransport::ok('ترجمة'));
    $router->within(new CallContext(3, 'sa', 'chat'), fn () => $router->generate($geoMessages, 'translate'));
    T::same(['gemini', 'gemini'], geo_hosts($t));
});

T::test('router geo: gemini paid plan used for DE', function () use ($geoMessages) {
    $gate = new FakeGate();
    [$router, $t] = geo_router(['gemini' => 'paid'], 'paid_first', $gate);
    $gemini = $router->entries()[0];
    T::same('paid', $gemini->billing);
    T::same([], $gemini->restrictedRegions, 'paid tier: no region limit');
    $t->push(200, FakeTransport::ok('from paid gemini'));
    T::same('from paid gemini', $router->generate($geoMessages, 'chat', [], new CallContext(4, 'DE', 'chat'))->text);
    T::same(['gemini'], geo_hosts($t));
    T::same(1, count($gate->settled));
    // On the paid plan in free_only it is never called, wherever the visitor is
    [$router, $t] = geo_router(['gemini' => 'paid'], 'free_only', new FakeGate());
    $t->push(200, FakeTransport::ok('from groq'));
    $router->generate($geoMessages, 'chat', [], new CallContext(4, 'AE', 'chat'));
    T::same(['groq'], geo_hosts($t));
});

T::test('router geo: skip writes no usage row', function () use ($geoMessages) {
    [$router, $t, $store] = geo_router();
    $t->push(200, FakeTransport::ok('from groq'));
    $router->generate($geoMessages, 'chat', [], new CallContext(5, 'DE', 'chat'));
    $rows = $store->db()->all('SELECT provider, conversation_id FROM {ai_usage}');
    T::same([['provider' => 'groq', 'conversation_id' => 5]], array_map(static fn ($r) => ['provider' => $r['provider'], 'conversation_id' => (int) $r['conversation_id']], $rows));
    // Only the gemini entry would have been region-restricted: with groq resting, nothing to try
    $router->generate($geoMessages, 'chat', [], new CallContext(5, 'DE', 'chat'));
    T::same(2, (int) $store->db()->value('SELECT COUNT(*) FROM {ai_usage}'));
});

T::test('router geo: the country is never sent to a provider or stored', function () use ($geoMessages) {
    [$router, $t, $store] = geo_router();
    $t->push(200, FakeTransport::ok('from gemini'));
    $router->generate($geoMessages, 'chat', [], new CallContext(6, 'AE', 'chat'));
    geo_assert_no_country($t, ['AE']);
    $row = $store->db()->all('SELECT * FROM {ai_usage} ORDER BY id DESC LIMIT 1')[0] ?? null;
    T::notContains('AE', (string) json_encode($row), 'not in the usage row');
});

// ---- End to end through the public API: Request::$country, the core option, Cloudflare

function geo_yuzu(array $options = [], array $config = []): array
{
    $t = new FakeTransport();
    $yuzu = make_yuzu(array_merge([
        'transport' => $t,
        'keys' => ['gemini' => ['key' => 'gemini-test-key'], 'groq' => ['key' => 'groq-test-key']],
        'config' => array_replace_recursive([
            'site' => ['name' => 'Test Site', 'url' => 'https://example.ae'],
            'chain' => [['provider' => 'gemini', 'model' => GEO_GEMINI], ['provider' => 'groq', 'model' => GEO_GROQ]],
        ], $config),
    ], $options));
    return [$yuzu, $t];
}

function geo_chat(Yuzu\Yuzu $yuzu, array $headers = [], ?string $country = null): array
{
    $headers += ['content-type' => 'application/json', 'origin' => 'https://example.ae'];
    $request = new Request('POST', '/chat', $headers, (string) json_encode(['message' => 'Hello there']), '10.0.0.9', [], true, $country);
    return $yuzu->api()->handle($request)->data();
}

T::test('router geo api: Request::$country routes the chat, and is not sent or stored', function () {
    [$yuzu, $t] = geo_yuzu();
    $t->push(200, FakeTransport::ok('Hello from Gemini'));
    $d = geo_chat($yuzu, [], 'ae');
    T::same('Hello from Gemini', $d['reply']);
    T::same(['gemini'], geo_hosts($t));
    geo_assert_no_country($t, ['AE']);

    [$yuzu, $t] = geo_yuzu();
    $t->push(200, FakeTransport::ok('Hello from Groq'));
    T::same('Hello from Groq', geo_chat($yuzu, [], 'DE')['reply']);
    T::same(['groq'], geo_hosts($t));
    geo_assert_no_country($t, ['DE']);

    // Nothing about the country in conversations, messages or usage rows
    $db = $yuzu->store()->db();
    foreach (['conversations', 'messages', 'ai_usage'] as $table) {
        foreach ($db->all("SELECT * FROM {{$table}}") as $row) {
            T::notContains('"DE"', (string) json_encode($row), $table);
        }
    }
});

T::test('router geo api: core option, host null stops, Cloudflare only when trusted', function () {
    // The option answers: used
    [$yuzu, $t] = geo_yuzu(['country' => static fn (Request $r): ?string => 'AE']);
    $t->push(200, FakeTransport::ok('Gemini'));
    geo_chat($yuzu);
    T::same(['gemini'], geo_hosts($t));

    // The option says unknown: Cloudflare is not consulted, even when trusted
    [$yuzu, $t] = geo_yuzu(['country' => static fn (Request $r): ?string => null], ['geo' => ['trust_cloudflare' => true]]);
    $t->push(200, FakeTransport::ok('Groq'));
    geo_chat($yuzu, ['cf-ipcountry' => 'AE']);
    T::same(['groq'], geo_hosts($t));

    // No host source (the WordPress case: Request::$country null): trusted Cloudflare is used
    [$yuzu, $t] = geo_yuzu([], ['geo' => ['trust_cloudflare' => true]]);
    $t->push(200, FakeTransport::ok('Gemini'));
    geo_chat($yuzu, ['cf-ipcountry' => 'AE']);
    T::same(['gemini'], geo_hosts($t));
    geo_assert_no_country($t, ['AE']);

    // Untrusted Cloudflare header: unknown
    [$yuzu, $t] = geo_yuzu();
    $t->push(200, FakeTransport::ok('Groq'));
    geo_chat($yuzu, ['cf-ipcountry' => 'AE']);
    T::same(['groq'], geo_hosts($t));
});

T::test('router geo api: the handoff summary is routed with the visitor\'s country', function () {
    [$yuzu, $t] = geo_yuzu([], ['assistant' => ['whatsapp' => 'https://wa.me/971500000000']]);
    $t->push(200, FakeTransport::ok('Gemini answer'));
    $d = geo_chat($yuzu, [], 'AE');
    $t->requests = [];
    $t->push(200, FakeTransport::ok('I would like to know about delivery.'));
    $request = new Request('POST', '/handoff', ['content-type' => 'application/json', 'origin' => 'https://example.ae'], (string) json_encode(['conversation' => $d['conversation']]), '10.0.0.9', [], true, 'AE');
    $r = $yuzu->api()->handle($request);
    T::same(200, $r->status);
    T::same(['gemini'], geo_hosts($t), 'summary went to the allowed free tier');
    $row = $yuzu->store()->db()->all("SELECT purpose, conversation_id FROM {ai_usage} WHERE purpose = 'summary'")[0] ?? null;
    T::true($row !== null && (int) $row['conversation_id'] > 0, 'summary usage row carries the conversation');
});
