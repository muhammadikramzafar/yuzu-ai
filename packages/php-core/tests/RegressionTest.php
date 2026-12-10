<?php

declare(strict_types=1);

use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Support\Crypto;
use Yuzu\Support\Text;
use Yuzu\Yuzu;

// Fixes from the first code review (v0.1).

T::test('allow_paid given as the string "false" (or "1") does not turn paid AI on', function () {
    foreach (['false', 'true', '1', 1, 'yes'] as $value) {
        $yuzu = make_yuzu(['config' => ['allow_paid' => $value], 'keys' => ['groq' => ['key' => 'k']], 'transport' => new FakeTransport()]);
        $yuzu->settings()->save('chain', [['provider' => 'groq', 'model' => 'some-paid-model']]);
        $fresh = new Yuzu(['secret' => TEST_SECRET, 'database' => $yuzu->store()->db(), 'config' => ['allow_paid' => $value], 'keys' => ['groq' => ['key' => 'k']]]);
        T::same([], $fresh->providers(), 'allow_paid=' . var_export($value, true));
    }
});

T::test('string booleans are parsed, not cast', function () {
    $yuzu = make_yuzu(['config' => ['enabled' => 'false', 'assistant' => ['branding' => 'off']]]);
    T::false($yuzu->settings()->bool('enabled', true));
    T::false($yuzu->settings()->bool('assistant.branding', true));
    T::true($yuzu->settings()->bool('missing', true));
});

T::test('saving a whole settings group keeps the defaults it does not mention', function () {
    $db = Database::sqlite(':memory:');
    $yuzu = new Yuzu(['secret' => TEST_SECRET, 'database' => $db]);
    $yuzu->install();
    $yuzu->settings()->save('limits', ['per_ip_hour' => 10]);
    $yuzu->settings()->save('limits.per_ip_day', 70);
    $again = new Yuzu(['secret' => TEST_SECRET, 'database' => $db]);
    T::same(10, $again->settings()->int('limits.per_ip_hour'));
    T::same(70, $again->settings()->int('limits.per_ip_day'));
    T::same(40, $again->settings()->int('limits.total_timeout'));
});

T::test('an interrupted install can be run again', function () {
    $db = Database::sqlite(':memory:');
    // Simulate a half-finished first install: some tables and one index exist, no version recorded
    $db->pdo()->exec('CREATE TABLE yuzu_conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, ip_hash TEXT, start_page TEXT, lang TEXT, message_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_message_at TEXT NOT NULL)');
    $db->pdo()->exec('CREATE INDEX yuzu_conversations_last ON yuzu_conversations (last_message_at)');
    $schema = new Schema($db);
    T::same(0, $schema->version());
    T::same(Schema::VERSION, $schema->migrate());
    T::same(Schema::VERSION, $schema->version());
});

T::test('IPv6 visitors share one limit per /64 network', function () {
    $c = new Crypto(TEST_SECRET);
    T::same($c->hashIp('2001:db8:1:2::1'), $c->hashIp('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    T::true($c->hashIp('2001:db8:1:2::1') !== $c->hashIp('2001:db8:1:3::1'));
    T::true($c->hashIp('10.0.0.1') !== $c->hashIp('10.0.0.2'), 'IPv4 stays per address');
});

T::test('default ports are ignored when matching origins', function () {
    T::same('https://x.com', Text::origin('https://x.com:443'));
    T::same('http://x.com', Text::origin('http://x.com:80'));
    T::same('https://x.com:8443', Text::origin('https://x.com:8443'));
});

T::test('an encrypted key moved to another setting name does not decrypt', function () {
    $c = new Crypto(TEST_SECRET);
    $enc = $c->encrypt('gsk_x', 'keys.groq.key');
    T::same('gsk_x', $c->decrypt($enc, 'keys.groq.key'));
    T::same(null, $c->decrypt($enc, 'keys.openrouter.key'));
});

T::test('a nearly-full facts block skips an item instead of leaving a stub', function () {
    $kb = new \Yuzu\Knowledge\KnowledgeBase([new \Yuzu\Knowledge\CallbackSource(fn () => [
        new \Yuzu\Knowledge\Item('First', str_repeat('x', 980), null, 1.0, true),
        new \Yuzu\Knowledge\Item('Title that would be cut', str_repeat('y', 500), null, 0.9, true),
    ])]);
    $facts = $kb->retrieve('q', null, 'en', 1000)['facts'];
    T::notContains('## Ti', $facts);
});

T::test('a chat no provider could answer is not stored, so a retry is not counted twice', function () {
    $yuzu = make_yuzu(['providers' => [new ScriptedProvider('a', ['transient', 'ok'])]]);
    $api = $yuzu->api();
    $r = $api->handle(api_request('POST', '/chat', ['message' => 'Hello']));
    T::same(503, $r->status);
    $token = $r->data()['conversation'];
    T::same(0, (int) $yuzu->store()->conversation($token)['message_count']);
    $r2 = $api->handle(api_request('POST', '/chat', ['message' => 'Hello', 'conversation' => $token]));
    T::same(200, $r2->status);
    T::same(1, (int) $yuzu->store()->conversation($token)['message_count']);
});

T::test('daily limit answers Retry-After 86400, hourly limit 3600', function () {
    $hourly = mock_yuzu(['limits' => ['per_ip_hour' => 1, 'per_ip_day' => 10]])->api();
    $hourly->handle(api_request('POST', '/chat', ['message' => 'one']));
    T::same('3600', $hourly->handle(api_request('POST', '/chat', ['message' => 'two']))->headers['Retry-After']);
    $daily = mock_yuzu(['limits' => ['per_ip_hour' => 10, 'per_ip_day' => 1]])->api();
    $daily->handle(api_request('POST', '/chat', ['message' => 'one']));
    T::same('86400', $daily->handle(api_request('POST', '/chat', ['message' => 'two']))->headers['Retry-After']);
});

T::test('production: same-origin requests without an Origin header (browsers omit it on GET) are allowed', function () {
    $api = mock_yuzu()->api();
    $noOrigin = static fn (string $method, string $path, array $headers = [], ?array $body = null) => new \Yuzu\Http\Request(
        $method, $path, array_merge(['content-type' => 'application/json'], $headers), $body === null ? '' : (string) json_encode($body), '10.0.0.9'
    );
    // GET /config: public, so allowed even without Origin or Sec-Fetch-Site
    T::same(200, $api->handle($noOrigin('GET', '/config'))->status);
    // Same-origin marker set by the browser
    T::same(200, $api->handle($noOrigin('POST', '/chat', ['sec-fetch-site' => 'same-origin'], ['message' => 'Hi']))->status);
    // No Origin and no browser marker: still refused for chat in production
    T::same(403, $api->handle($noOrigin('POST', '/chat', [], ['message' => 'Hi']))->status);
    T::same(403, $api->handle($noOrigin('POST', '/chat', ['sec-fetch-site' => 'cross-site'], ['message' => 'Hi']))->status);
    // A foreign Origin is still refused even with a forged-looking marker
    T::same(403, $api->handle(api_request('POST', '/chat', ['message' => 'Hi'], 'https://evil.example'))->status);
});

T::test('the www / non-www twin of the site address is allowed; other subdomains are not', function () {
    $api = mock_yuzu()->api(); // site.url https://example.ae
    T::same(200, $api->handle(api_request('GET', '/config', null, 'https://www.example.ae'))->status);
    T::same(403, $api->handle(api_request('GET', '/config', null, 'https://shop.example.ae'))->status);
    T::same(403, $api->handle(api_request('POST', '/chat', ['message' => 'Hi'], 'http://www.example.ae'))->status); // scheme must match
    $www = mock_yuzu(['site' => ['url' => 'https://www.example.ae']])->api();
    T::same(200, $www->handle(api_request('POST', '/chat', ['message' => 'Hi'], 'https://example.ae'))->status);
});

T::test('transaction inside a host transaction uses a savepoint and leaves the host in charge', function () {
    $db = Database::sqlite(':memory:');
    $yuzu = make_yuzu(['database' => $db]);
    $pdo = $db->pdo();
    $pdo->beginTransaction(); // the host's own transaction
    $db->transaction(fn (Database $d) => $d->run("INSERT INTO {meta} (name, value) VALUES ('a', '1')"));
    try {
        $db->transaction(function (Database $d) {
            $d->run("INSERT INTO {meta} (name, value) VALUES ('b', '2')");
            throw new RuntimeException('inner failure');
        });
    } catch (RuntimeException) {
    }
    T::true($pdo->inTransaction(), 'host transaction still open');
    T::same('1', $db->value("SELECT value FROM {meta} WHERE name = 'a'"));
    T::true($db->value("SELECT value FROM {meta} WHERE name = 'b'") === null || $db->value("SELECT value FROM {meta} WHERE name = 'b'") === false);
    $pdo->rollBack(); // the host decides: everything is undone
    T::true(in_array($db->value("SELECT value FROM {meta} WHERE name = 'a'"), [null, false], true));
});

T::test('page URL: a site in a sub-folder does not repeat the path', function () {
    $yuzu = make_yuzu(['config' => ['site' => ['name' => 'Sub', 'url' => 'http://localhost:8090/projects/app/']]]);
    $prompt = (new \Yuzu\Chat\PromptBuilder($yuzu->settings()))->build('', '/projects/app/work');
    T::contains('http://localhost:8090/projects/app/work', $prompt);
    T::notContains('/projects/app/projects/app', $prompt);
});

T::test('theme: auto by default, light or dark when set, anything else is auto', function () {
    T::same('auto', make_yuzu()->api()->handle(api_request('GET', '/config'))->data()['assistant']['theme']);
    $dark = make_yuzu(['config' => ['site' => ['url' => 'https://example.ae'], 'assistant' => ['theme' => 'dark']]]);
    T::same('dark', $dark->api()->handle(api_request('GET', '/config'))->data()['assistant']['theme']);
    $bad = make_yuzu(['config' => ['site' => ['url' => 'https://example.ae'], 'assistant' => ['theme' => 'neon']]]);
    T::same('auto', $bad->api()->handle(api_request('GET', '/config'))->data()['assistant']['theme']);
});

// Pilot (v0.1): an Arabic question about services got the "Custom PHP" chips of the question before.

/** A site with an English project page and an Arabic services page. */
function chips_yuzu(): Yuzu
{
    $yuzu = mock_yuzu();
    $yuzu->index()->put('https://example.ae/projects/custom-php', 'Custom PHP projects', 'en', [
        ['heading' => 'Custom PHP', 'text' => 'Custom PHP web applications built for clients: booking portals, dashboards and APIs.'],
    ]);
    $yuzu->index()->put('https://example.ae/ar/services', 'خدماتنا', 'ar', [
        ['heading' => 'الخدمات', 'text' => 'الخدمات: تصميم المواقع، المتاجر الإلكترونية، تحسين محركات البحث.'],
    ]);
    return $yuzu;
}

/** @return list<string> the chip URLs of one chat reply */
function chip_urls(array $data): array
{
    return array_column($data['links'] ?? [], 'url');
}

T::test('link chips follow the latest question, not the one before', function () {
    $api = chips_yuzu()->api();
    $first = $api->handle(api_request('POST', '/chat', ['message' => 'Show me your Custom PHP projects']))->data();
    T::same(['https://example.ae/projects/custom-php'], chip_urls($first));

    $second = $api->handle(api_request('POST', '/chat', ['message' => 'ما هي الخدمات؟', 'conversation' => $first['conversation']]))->data();
    T::same(['https://example.ae/ar/services'], chip_urls($second), 'a self-contained question keeps no chips from the previous one');
});

T::test('a follow-up that matches nothing on its own keeps the chips of the topic', function () {
    $api = chips_yuzu()->api();
    $first = $api->handle(api_request('POST', '/chat', ['message' => 'Show me your Custom PHP projects']))->data();
    $more = $api->handle(api_request('POST', '/chat', ['message' => 'tell me more', 'conversation' => $first['conversation']]))->data();
    T::same(['https://example.ae/projects/custom-php'], chip_urls($more));
});

// muhammadikram.dev deploy (v0.1): *.md files were left out, so the prompt template was missing.

T::test('prompt template: system.txt by default, the old system.md when only that one is there', function () {
    T::true(str_ends_with(\Yuzu\Chat\PromptBuilder::defaultTemplate(), '/resources/prompts/system.txt'));
    $dir = sys_get_temp_dir() . '/yuzu-prompts-' . bin2hex(random_bytes(4));
    mkdir($dir);
    try {
        file_put_contents("$dir/system.md", 'Old template for {{site_name}}');
        T::same("$dir/system.md", \Yuzu\Chat\PromptBuilder::defaultTemplate($dir));
        file_put_contents("$dir/system.txt", 'New template for {{site_name}}');
        T::same("$dir/system.txt", \Yuzu\Chat\PromptBuilder::defaultTemplate($dir));
    } finally {
        @unlink("$dir/system.md");
        @unlink("$dir/system.txt");
        @rmdir($dir);
    }
});

T::test('prompt template missing: the error says the deploy probably left it out', function () {
    try {
        new \Yuzu\Chat\PromptBuilder(make_yuzu()->settings(), sys_get_temp_dir() . '/no-such-yuzu-template.txt');
    } catch (\RuntimeException $e) {
        T::contains('no-such-yuzu-template.txt', $e->getMessage());
        T::contains('deployed', $e->getMessage());
        return;
    }
    throw new \RuntimeException('expected the missing template to throw');
});

T::test('translation clean-up trims quotes as whole characters: an Arabic word ending in ث survives', function () {
    T::same('بحث', \Yuzu\Knowledge\QueryTranslator::clean('بحث'));
    T::same('بحث عن فلل', \Yuzu\Knowledge\QueryTranslator::clean('«بحث عن فلل»'));
    T::same('Villas in Dubai Hills', \Yuzu\Knowledge\QueryTranslator::clean('  "Villas in   Dubai Hills"  '));
    T::same('x y', \Yuzu\Knowledge\QueryTranslator::clean('<b>x</b>  y'));
});
