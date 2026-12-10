<?php

declare(strict_types=1);

use Yuzu\Admin\AdminApi;
use Yuzu\Admin\CallbackAuth;
use Yuzu\Http\Request;
use Yuzu\Http\Response;
use Yuzu\Support\Crypto;
use Yuzu\Yuzu;

const ADMIN_HOST = 'admin.test';
const ADMIN_PASSWORD = 'correct horse battery';

/** An admin client: keeps the cookie and CSRF token like the browser panel would. */
final class AdminClient
{
    public ?string $cookie = null;
    public ?string $csrf = null;
    public ?Response $last = null;

    public function __construct(public AdminApi $api, public string $ip = '10.1.1.1')
    {
    }

    /** @param array<string, string> $headers */
    public function call(string $method, string $path, ?array $body = null, array $headers = []): Response
    {
        $h = ['host' => ADMIN_HOST, 'content-type' => 'application/json'];
        if (!in_array($method, ['GET', 'HEAD'], true)) {
            $h['origin'] = 'http://' . ADMIN_HOST;
            if ($this->csrf !== null) {
                $h['x-yuzu-csrf'] = $this->csrf;
            }
        }
        if ($this->cookie !== null) {
            $h['cookie'] = 'other=1; ' . $this->cookie;
        }
        foreach ($headers as $k => $v) {
            if ($v === null) {
                unset($h[$k]);
            } else {
                $h[$k] = $v;
            }
        }
        $r = $this->api->handle(new Request($method, $path, $h, $body === null ? '' : (string) json_encode($body), $this->ip));
        if (isset($r->headers['Set-Cookie'])) {
            $this->cookie = explode(';', $r->headers['Set-Cookie'])[0];
            if ($this->cookie === 'yuzu_admin=') {
                $this->cookie = null;
            }
        }
        $d = $r->data();
        if (is_array($d) && array_key_exists('csrf', $d)) {
            $this->csrf = $d['csrf'];
        }
        return $this->last = $r;
    }

    /** @return array<string, mixed> */
    public function json(string $method, string $path, ?array $body = null, int $status = 200): array
    {
        $r = $this->call($method, $path, $body);
        T::same($status, $r->status, "$method $path " . $r->body);
        return (array) $r->data();
    }
}

function admin_yuzu(array $options = []): Yuzu
{
    return make_yuzu(array_merge(['transport' => new FakeTransport()], $options));
}

/** A logged-in client (setup done with the right code). */
function admin_client(?Yuzu $yuzu = null, array $adminOptions = []): AdminClient
{
    $yuzu ??= admin_yuzu();
    $c = new AdminClient($yuzu->admin($adminOptions + ['crawler' => ['delay_ms' => 0]]));
    $c->json('POST', '/api/setup', ['code' => $yuzu->crypto()->setupCode(), 'password' => ADMIN_PASSWORD]);
    return $c;
}

function fake_transport(Yuzu $yuzu): FakeTransport
{
    $t = $yuzu->transport();
    assert($t instanceof FakeTransport);
    return $t;
}

// ------------------------------------------------------------------ auth

T::test('admin: setup code is derived from the secret and formatted XXXX-XXXX-XXXX', function () {
    $c = new Crypto(TEST_SECRET);
    T::true((bool) preg_match('/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/', $c->setupCode()), $c->setupCode());
    T::same($c->setupCode(), (new Crypto(TEST_SECRET))->setupCode());
    T::true($c->setupCode() !== (new Crypto(str_repeat('z', 64)))->setupCode());
    T::true($c->setupCodeMatches(strtolower(str_replace('-', ' ', $c->setupCode()))));
    T::false($c->setupCodeMatches('AAAA-AAAA-AAAA'));
    T::false($c->setupCodeMatches(''));
});

T::test('admin: setup with a wrong code, then the right one, then setup_done', function () {
    $yuzu = admin_yuzu();
    $c = new AdminClient($yuzu->admin());
    $s = $c->json('GET', '/api/session');
    T::same(['ok' => true, 'auth' => 'password', 'authenticated' => false, 'setup_needed' => true, 'user' => null, 'csrf' => null, 'version' => Yuzu::VERSION, 'public_api' => '/yuzu/'], $s);

    $bad = $c->json('POST', '/api/setup', ['code' => 'AAAA-BBBB-CCCC', 'password' => ADMIN_PASSWORD], 401);
    T::same('wrong_code', $bad['error']);
    $short = $c->json('POST', '/api/setup', ['code' => $yuzu->crypto()->setupCode(), 'password' => 'short'], 422);
    T::same('invalid', $short['error']);
    T::true(isset($short['fields']['password']));

    $code = strtolower(str_replace('-', ' ', $yuzu->crypto()->setupCode()));
    $ok = $c->json('POST', '/api/setup', ['code' => $code, 'password' => ADMIN_PASSWORD]);
    T::true($ok['authenticated']);
    T::false($ok['setup_needed']);
    T::same('admin', $ok['user']);
    T::true(is_string($ok['csrf']) && strlen($ok['csrf']) === 64);
    $cookie = $c->last->headers['Set-Cookie'];
    T::contains('yuzu_admin=v1.', $cookie);
    T::contains('HttpOnly', $cookie);
    T::contains('SameSite=Strict', $cookie);
    T::contains('Path=/yuzu-admin;', $cookie);
    T::contains('Max-Age=43200', $cookie);
    T::notContains('Secure', $cookie, 'plain http');

    T::same('setup_done', $c->json('POST', '/api/setup', ['code' => $yuzu->crypto()->setupCode(), 'password' => 'another password'], 409)['error']);
    T::true($c->json('GET', '/api/session')['authenticated']);
    $hash = (string) $yuzu->store()->setting('secret.admin_password');
    T::true(password_verify(ADMIN_PASSWORD, $hash));
});

T::test('admin: cookie is Secure on https', function () {
    $yuzu = admin_yuzu();
    $r = $yuzu->admin()->handle(new Request('POST', '/api/setup', ['host' => ADMIN_HOST, 'origin' => 'https://' . ADMIN_HOST], (string) json_encode(['code' => $yuzu->crypto()->setupCode(), 'password' => ADMIN_PASSWORD]), '1.1.1.1', [], true));
    T::same(200, $r->status);
    T::contains('; Secure', $r->headers['Set-Cookie']);
});

T::test('admin: login, wrong password, and 5 failures per 15 minutes per IP', function () {
    $yuzu = admin_yuzu();
    admin_client($yuzu);
    $c = new AdminClient($yuzu->admin(), '10.9.9.9');
    T::false($c->json('GET', '/api/session')['authenticated']);
    for ($i = 0; $i < 5; $i++) {
        T::same('wrong_password', $c->json('POST', '/api/login', ['password' => 'nope nope nope'], 401)['error']);
    }
    $limited = $c->call('POST', '/api/login', ['password' => ADMIN_PASSWORD]);
    T::same(429, $limited->status, 'even the right password waits');
    T::same('rate_limited', $limited->data()['error']);
    T::true((int) $limited->headers['Retry-After'] > 0 && (int) $limited->headers['Retry-After'] <= 900);

    $other = new AdminClient($yuzu->admin(), '10.9.9.10');
    $ok = $other->json('POST', '/api/login', ['password' => ADMIN_PASSWORD]);
    T::true($ok['authenticated']);
    T::true($other->json('GET', '/api/overview')['ok']);
});

T::test('admin: no cookie, a forged cookie or an expired one is unauthorized', function () {
    $yuzu = admin_yuzu();
    $good = admin_client($yuzu);
    $c = new AdminClient($yuzu->admin());
    foreach (['/api/overview', '/api/settings', '/api/keys', '/api/facts', '/api/conversations', '/api/usage', '/api/unanswered', '/api/knowledge'] as $path) {
        T::same('unauthorized', $c->json('GET', $path, null, 401)['error'], $path);
    }
    [$v, $exp, $nonce, $mac] = explode('.', substr((string) $good->cookie, strlen('yuzu_admin=')));
    $c->cookie = 'yuzu_admin=v1.' . ($exp + 1000) . '.' . $nonce . '.' . $mac;
    T::same(401, $c->call('GET', '/api/overview')->status, 'longer expiry breaks the signature');
    $c->cookie = 'yuzu_admin=v1.' . $exp . '.' . $nonce . '.' . str_repeat('0', 64);
    T::same(401, $c->call('GET', '/api/overview')->status);
    T::same(401, $c->call('POST', '/api/logout')->status);
});

T::test('admin: writes need the CSRF token', function () {
    $c = admin_client();
    $token = $c->csrf;
    $c->csrf = null;
    T::same('forbidden', $c->json('PUT', '/api/settings', ['assistant' => ['name' => 'X']], 403)['error']);
    $c->csrf = 'x' . substr((string) $token, 1);
    T::same(403, $c->call('PUT', '/api/settings', ['assistant' => ['name' => 'X']])->status);
    $c->csrf = $token;
    T::same('X', $c->json('PUT', '/api/settings', ['assistant' => ['name' => 'X']])['settings']['assistant']['name']);
    T::same(200, $c->call('GET', '/api/settings')->status, 'reads need no token');
});

T::test('admin: a foreign Origin is refused, also for setup and login', function () {
    $yuzu = admin_yuzu();
    $c = new AdminClient($yuzu->admin());
    $r = $c->call('POST', '/api/setup', ['code' => $yuzu->crypto()->setupCode(), 'password' => ADMIN_PASSWORD], ['origin' => 'https://evil.example']);
    T::same(403, $r->status);
    T::true($yuzu->admin()->handle(new Request('GET', '/api/session', ['host' => ADMIN_HOST]))->data()['setup_needed']);

    $c = admin_client($yuzu);
    T::same(403, $c->call('PUT', '/api/settings', ['assistant' => ['name' => 'Y']], ['origin' => 'http://admin.test.evil.example'])->status);
    T::same(403, $c->call('PUT', '/api/settings', ['assistant' => ['name' => 'Y']], ['origin' => 'null'])->status);
    T::same(403, $c->call('PUT', '/api/settings', ['assistant' => ['name' => 'Y']], ['sec-fetch-site' => 'cross-site'])->status);
    T::same(200, $c->call('PUT', '/api/settings', ['assistant' => ['name' => 'Y']], ['origin' => null])->status, 'no Origin header (same-origin GET-less clients)');
    T::same(403, (new AdminClient($yuzu->admin()))->call('POST', '/api/login', ['password' => ADMIN_PASSWORD], ['origin' => 'https://evil.example'])->status);
});

T::test('admin: changing the password ends old sessions but keeps this one', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    $second = new AdminClient($yuzu->admin(), '10.2.2.2');
    $second->json('POST', '/api/login', ['password' => ADMIN_PASSWORD]);
    $csrf = $c->csrf;

    T::same('wrong_password', $c->json('POST', '/api/password', ['current' => 'not the password', 'password' => 'brand new password'], 401)['error']);
    T::same(422, $c->call('POST', '/api/password', ['current' => ADMIN_PASSWORD, 'password' => 'short'])->status);
    $old = $c->cookie;
    $c->json('POST', '/api/password', ['current' => ADMIN_PASSWORD, 'password' => 'brand new password']);
    T::true($c->cookie !== $old, 'new cookie');
    T::same(200, $c->call('GET', '/api/overview')->status);
    T::same($csrf, $c->json('GET', '/api/session')['csrf'], 'same CSRF token');
    T::same(401, $second->call('GET', '/api/overview')->status, 'other session ended');
    $c2 = new AdminClient($yuzu->admin());
    $c2->cookie = $old;
    T::same(401, $c2->call('GET', '/api/overview')->status, 'old cookie ended');
    T::same(401, (new AdminClient($yuzu->admin(), '10.3.3.3'))->call('POST', '/api/login', ['password' => ADMIN_PASSWORD])->status);
    T::same(200, (new AdminClient($yuzu->admin(), '10.3.3.3'))->call('POST', '/api/login', ['password' => 'brand new password'])->status);
});

T::test('admin: logout ends the session server-side too', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    $copy = $c->cookie;
    $r = $c->call('POST', '/api/logout');
    T::same(200, $r->status);
    T::contains('Max-Age=0', $r->headers['Set-Cookie']);
    $thief = new AdminClient($yuzu->admin());
    $thief->cookie = $copy;
    T::same(401, $thief->call('GET', '/api/overview')->status);
});

T::test('admin: host auth has no setup, login or password routes', function () {
    $yuzu = admin_yuzu();
    $auth = new CallbackAuth(
        fn (Request $r) => $r->header('x-host-user') === 'boss' ? 'Boss' : null,
        fn (Request $r) => 'host-token',
        fn (Request $r) => hash_equals('host-token', (string) $r->header('x-yuzu-csrf')),
    );
    $api = $yuzu->admin(['auth' => $auth]);
    $c = new AdminClient($api);
    $s = $c->json('GET', '/api/session');
    T::same('host', $s['auth']);
    T::false($s['authenticated']);
    T::false($s['setup_needed']);
    foreach (['setup', 'login', 'logout', 'password'] as $route) {
        T::same(404, $c->call('POST', '/api/' . $route, [])->status, $route);
    }
    $s = $c->call('GET', '/api/session', null, ['x-host-user' => 'boss'])->data();
    T::same('Boss', $s['user']);
    T::same('host-token', $s['csrf']);
    T::same(403, $c->call('PUT', '/api/settings', ['enabled' => false], ['x-host-user' => 'boss', 'x-yuzu-csrf' => 'bad'])->status);
    T::same(200, $c->call('PUT', '/api/settings', ['enabled' => false], ['x-host-user' => 'boss', 'x-yuzu-csrf' => 'host-token'])->status);
});

T::test('admin: unknown routes are 404, wrong methods 405 with Allow', function () {
    $c = admin_client();
    T::same('not_found', $c->json('GET', '/api/nope', null, 404)['error']);
    T::same(404, $c->call('GET', '/api/facts/abc')->status);
    T::same(404, $c->call('GET', '/whatever')->status);
    $r = $c->call('DELETE', '/api/settings');
    T::same(405, $r->status);
    T::same('GET, PUT', $r->headers['Allow']);
    T::same('no-store', $r->headers['Cache-Control']);
    T::same('nosniff', $r->headers['X-Content-Type-Options']);
    T::same('noindex', $r->headers['X-Robots-Tag']);
});

// ------------------------------------------------------------------ settings

T::test('admin settings: values, locked paths, and saving changed leaves', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    $d = $c->json('GET', '/api/settings');
    T::same('Test Site', $d['settings']['site']['name']);
    T::same(['site.name', 'site.url'], $d['locked'], 'make_yuzu sets site.name and site.url in the host config');
    T::same(20, $d['settings']['limits']['per_ip_hour']);
    T::same(['en' => [], 'ar' => []], $d['settings']['assistant']['starters']);
    T::false(isset($d['settings']['allow_paid']), 'allow_paid is not editable here');
    T::false(isset($d['settings']['chain']));

    $saved = $c->json('PUT', '/api/settings', [
        'enabled' => false,
        'assistant' => ['name' => '  Zesty  ', 'whatsapp' => '+971 50 123 4567', 'color' => '#AABBCC', 'position' => 'left', 'starters' => ['en' => ['Opening hours?', 'Prices'], 'ar' => []], 'greeting' => ['ar' => 'أهلاً']],
        'allowed_origins' => ['https://www.example.ae/', 'https://shop.example.ae:8443'],
        'limits' => ['per_ip_hour' => 50, 'max_input_chars' => '1000'],
        'retention' => ['chat_days' => 7],
    ]);
    $s = $saved['settings'];
    T::false($s['enabled']);
    T::same('Zesty', $s['assistant']['name']);
    T::same('https://wa.me/971501234567', $s['assistant']['whatsapp']);
    T::same('#aabbcc', $s['assistant']['color']);
    T::same(['Opening hours?', 'Prices'], $s['assistant']['starters']['en']);
    T::same('أهلاً', $s['assistant']['greeting']['ar']);
    T::same('Hi! How can I help you today?', $s['assistant']['greeting']['en'], 'untouched sibling kept');
    T::same(['https://www.example.ae', 'https://shop.example.ae:8443'], $s['allowed_origins']);
    T::same(1000, $s['limits']['max_input_chars']);
    T::same(7, $s['retention']['chat_days']);

    // Persisted: a fresh instance on the same database sees it
    $again = new Yuzu(['secret' => TEST_SECRET, 'database' => $yuzu->store()->db()]);
    T::same('https://wa.me/971501234567', $again->settings()->get('assistant.whatsapp'));
    T::same(50, $again->settings()->int('limits.per_ip_hour'));
});

T::test('admin settings: every rule type rejects bad input and nothing is saved', function () {
    $yuzu = admin_yuzu(['config' => []]);
    $c = admin_client($yuzu);
    $bad = [
        'enabled' => ['enabled' => 'yes'],
        'site.name' => ['site' => ['name' => '']],
        'site.url' => ['site' => ['url' => 'javascript:alert(1)']],
        'site.description' => ['site' => ['description' => str_repeat('a', 501)]],
        'assistant.name' => ['assistant' => ['name' => str_repeat('n', 81)]],
        'assistant.contact_url' => ['assistant' => ['contact_url' => 'ftp://example.ae']],
        'assistant.whatsapp' => ['assistant' => ['whatsapp' => 'call me maybe']],
        'assistant.greeting.en' => ['assistant' => ['greeting' => ['en' => str_repeat('g', 301)]]],
        'assistant.starters.en' => ['assistant' => ['starters' => ['en' => ['1', '2', '3', '4', '5']]]],
        'assistant.starters.ar' => ['assistant' => ['starters' => ['ar' => ['']]]],
        'assistant.color' => ['assistant' => ['color' => 'red']],
        'assistant.position' => ['assistant' => ['position' => 'top']],
        'assistant.branding' => ['assistant' => ['branding' => 1]],
        'allowed_origins' => ['allowed_origins' => ['https://example.ae/path']],
        'limits.per_ip_hour' => ['limits' => ['per_ip_hour' => 501]],
        'limits.per_ip_day' => ['limits' => ['per_ip_day' => 0]],
        'limits.per_conversation' => ['limits' => ['per_conversation' => 1]],
        'limits.max_input_chars' => ['limits' => ['max_input_chars' => 2.5]],
        'retention.chat_days' => ['retention' => ['chat_days' => 366]],
        'allow_paid' => ['allow_paid' => true],
        'chain' => ['chain' => []],
        'limits.per_provider_day' => ['limits' => ['per_provider_day' => 5]],
        'secret' => ['secret' => ['admin_password' => 'x']],
        'keys' => ['keys' => ['groq' => ['key' => 'gsk_x']]],
    ];
    foreach ($bad as $path => $body) {
        $d = $c->json('PUT', '/api/settings', $body, 422);
        T::same('invalid', $d['error'], $path);
        T::true(isset($d['fields'][$path]), $path . ' flagged: ' . json_encode($d['fields']));
    }
    $mixed = $c->json('PUT', '/api/settings', ['site' => ['name' => 'Good name'], 'assistant' => ['color' => 'nope']], 422);
    T::same(['assistant.color'], array_keys($mixed['fields']));
    T::same('this website', $yuzu->settings()->get('site.name'), 'nothing saved when anything fails');
    T::false($yuzu->settings()->strictTrue('allow_paid'));
    T::same(null, $yuzu->store()->setting('allow_paid'));
});

T::test('admin settings: WhatsApp numbers are normalised to wa.me links', function () {
    $cases = [
        '+971 50 123 4567' => 'https://wa.me/971501234567',
        '00971-50-123-4567' => 'https://wa.me/971501234567',
        '(971) 50.123.4567' => 'https://wa.me/971501234567',
        'https://wa.me/971501234567' => 'https://wa.me/971501234567',
        'https://wa.me/971501234567/' => 'https://wa.me/971501234567',
        '' => '',
    ];
    foreach ($cases as $in => $out) {
        T::same($out, \Yuzu\Admin\SettingsForm::whatsapp($in), $in);
    }
    foreach (['050 123 4567', 'http://wa.me/971501234567', 'https://wa.me/abc', '+1 23', 'https://evil.example/971501234567', '+971 50 123 4567 ext'] as $in) {
        T::same(null, \Yuzu\Admin\SettingsForm::whatsapp($in), $in);
    }
});

T::test('admin settings: a host-set path is locked even inside a group', function () {
    $yuzu = admin_yuzu(['config' => ['assistant' => ['greeting' => ['en' => 'Host hello']], 'site' => ['url' => 'https://example.ae']]]);
    $c = admin_client($yuzu);
    $d = $c->json('GET', '/api/settings');
    T::same(['site.url', 'assistant.greeting.en'], $d['locked']);
    $r = $c->json('PUT', '/api/settings', ['assistant' => ['greeting' => ['en' => 'Panel hello', 'ar' => 'مرحبا']]], 422);
    T::same(['assistant.greeting.en'], array_keys($r['fields']));
    T::same(200, $c->call('PUT', '/api/settings', ['assistant' => ['greeting' => ['ar' => 'مرحبا']]])->status);
});

// ------------------------------------------------------------------ keys

T::test('admin keys: save, mask, source, warning, remove; raw keys never returned', function () {
    $yuzu = admin_yuzu(['keys' => ['openrouter' => ['key' => 'sk-or-HOSTKEY-1234567890']]]);
    $c = admin_client($yuzu);
    $d = $c->json('GET', '/api/keys');
    T::false($d['allow_paid']);
    $byName = array_column($d['providers'], null, 'provider');
    $catalogNames = array_keys($yuzu->catalog()->providers());
    T::same($catalogNames, array_column($d['providers'], 'provider'), 'every provider in providers.json');
    T::same(20, count($catalogNames));
    T::same('free_only', $d['mode']);
    T::false($d['paid_allowed']);
    T::same([['field' => 'key', 'set' => false, 'masked' => null, 'source' => 'none', 'optional' => false]], $byName['groq']['credentials']);
    T::same('gsk_', $byName['groq']['key_prefix']);
    T::true($byName['groq']['in_chain']);
    T::false($byName['gemini']['in_chain']);
    T::same(['account', 'key'], array_column($byName['cloudflare']['credentials'], 'field'));
    T::same('host', $byName['openrouter']['credentials'][0]['source']);
    T::same('…7890', $byName['openrouter']['credentials'][0]['masked']);

    $saved = $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => '  gsk_SECRETVALUE123456  ']);
    T::same(['field' => 'key', 'set' => true, 'masked' => '…3456', 'source' => 'panel', 'optional' => false], $saved['credential']);
    T::false(isset($saved['warning']));
    T::same('gsk_SECRETVALUE123456', $yuzu->settings()->credentials(['groq'])['groq']['key']);

    $warn = $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'xyz_OTHERKEY987654']);
    T::same('Groq keys usually start with gsk_', $warn['warning']);

    T::same('invalid', $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_a b'], 422)['error']);
    T::same(422, $c->call('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_' . str_repeat('a', 400)])->status);
    T::same(422, $c->call('PUT', '/api/keys', ['provider' => 'nope', 'field' => 'key', 'value' => 'x'])->status);
    T::same(422, $c->call('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'account', 'value' => 'x'])->status);
    T::same(422, $c->call('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => ['x']])->status);
    T::same(422, $c->call('PUT', '/api/keys', ['provider' => 'cloudflare', 'field' => 'account', 'value' => 'not-hex'])->status);
    T::same(200, $c->call('PUT', '/api/keys', ['provider' => 'cloudflare', 'field' => 'account', 'value' => str_repeat('ab', 16)])->status);
    T::same(422, $c->call('PUT', '/api/keys', ['provider' => 'openrouter', 'field' => 'key', 'value' => 'sk-or-PANEL'])->status, 'host key cannot be changed here');

    putenv('YUZU_GEMINI_KEY=ENVKEY-abcdef-123456');
    try {
        $g = array_column($c->json('GET', '/api/keys')['providers'], null, 'provider')['gemini'];
        T::same('env', $g['credentials'][0]['source']);
        T::same(422, $c->call('PUT', '/api/keys', ['provider' => 'gemini', 'field' => 'key', 'value' => 'AIzaPANEL'])->status);
        T::notContains('ENVKEY-abcdef-123456', $c->call('GET', '/api/keys')->body);
    } finally {
        putenv('YUZU_GEMINI_KEY');
    }

    $all = $c->call('GET', '/api/keys')->body;
    T::notContains('OTHERKEY987654', $all);
    T::notContains('HOSTKEY', $all);
    T::notContains(str_repeat('ab', 16), $all);

    $removed = $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => '']);
    T::same(['field' => 'key', 'set' => false, 'masked' => null, 'source' => 'none', 'optional' => false], $removed['credential']);
    T::same(null, $yuzu->store()->setting('keys.groq.key'));
});

T::test('admin key test: success logs usage as "test" and clears the cool-down', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_TESTKEY0000001']);
    $groq = $yuzu->providers()[0];
    $yuzu->store()->setState('cooldown:' . $groq->slot(), '1', 3600);
    T::true($yuzu->router()->restingFor($groq) > 0);

    fake_transport($yuzu)->push(200, FakeTransport::ok('OK'));
    $d = $c->json('POST', '/api/keys/test', ['provider' => 'groq']);
    T::true($d['result']['ok']);
    T::same('ok', $d['result']['status']);
    T::same('openai/gpt-oss-20b', $d['result']['model']);
    T::contains('Groq answered in', $d['result']['message']);
    T::same(0, $yuzu->router()->restingFor($groq));

    $req = fake_transport($yuzu)->requests[0];
    T::same('https://api.groq.com/openai/v1/chat/completions', $req['url']);
    T::same('Reply with OK', $req['body']['messages'][0]['content']);
    T::true($req['body']['max_completion_tokens'] <= 64);
    T::same('test', $yuzu->store()->db()->value("SELECT purpose FROM {ai_usage} ORDER BY id DESC LIMIT 1"));
    T::notContains('gsk_TESTKEY0000001', $c->last->body);
});

T::test('admin key test: failures explain themselves', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    T::same('no_key', $c->json('POST', '/api/keys/test', ['provider' => 'groq'])['result']['status']);
    $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_BADKEY0000001']);
    $t = fake_transport($yuzu);

    $t->push(401, ['error' => ['message' => 'Invalid API Key gsk_BADKEY0000001']]);
    $d = $c->json('POST', '/api/keys/test', ['provider' => 'groq']);
    T::false($d['result']['ok']);
    T::same('auth', $d['result']['status']);
    T::contains('Bad key', $d['result']['message']);
    T::notContains('gsk_BADKEY0000001', $c->last->body);

    $t->push(429, ['error' => ['message' => 'slow down']]);
    T::same('Rate limited, try in a minute.', $c->json('POST', '/api/keys/test', ['provider' => 'groq'])['result']['message']);
    $t->pushTimeout();
    T::contains('Timeout', $c->json('POST', '/api/keys/test', ['provider' => 'groq'])['result']['message']);
    T::same(3, (int) $yuzu->store()->db()->value("SELECT COUNT(*) FROM {ai_usage} WHERE purpose = 'test' AND status <> 'ok'"));

    // A paid-only model in the chain is refused before any request
    $yuzu->settings()->save('chain', [['provider' => 'groq', 'model' => 'some/paid-model']]);
    $before = count($t->requests);
    $d = $c->json('POST', '/api/keys/test', ['provider' => 'groq']);
    T::same('not_free', $d['result']['status']);
    T::contains('Model not free', $d['result']['message']);
    T::same($before, count($t->requests));

    T::same(422, $c->call('POST', '/api/keys/test', ['provider' => 'nope'])->status);
});

// ------------------------------------------------------------------ facts

T::test('admin facts: create, list with search and paging, update, delete', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    $f = $c->json('POST', '/api/facts', ['topic' => 'Opening hours', 'fact' => 'Mon-Fri 9 to 6', 'url' => 'https://example.ae/contact'])['fact'];
    T::same(['id', 'topic', 'fact', 'lang', 'url', 'always', 'active', 'updated_at'], array_keys($f));
    T::same('en', $f['lang']);
    T::false($f['always']);
    T::true($f['active']);
    $c->json('POST', '/api/facts', ['topic' => 'الأسعار', 'fact' => '100% sure_price', 'lang' => 'ar', 'always' => true]);
    for ($i = 0; $i < 3; $i++) {
        $c->json('POST', '/api/facts', ['topic' => "Filler $i", 'fact' => 'x']);
    }

    $list = $c->json('GET', '/api/facts?page=1&per_page=2');
    T::same(5, $list['total']);
    T::same(2, count($list['items']));
    T::same(2, $list['per_page']);
    T::same(1, count($c->json('GET', '/api/facts?page=3&per_page=2')['items']));
    T::same(100, $c->json('GET', '/api/facts?per_page=5000')['per_page']);
    T::same(25, $c->json('GET', '/api/facts?per_page=abc')['per_page']);
    T::same(1, $c->json('GET', '/api/facts?q=' . urlencode('100%'))['total'], 'LIKE wildcards are literal');
    T::same(0, $c->json('GET', '/api/facts?q=' . urlencode('_x'))['total']);
    T::same(1, $c->json('GET', '/api/facts?q=hours')['total']);

    $u = $c->json('PUT', '/api/facts/' . $f['id'], ['fact' => 'Mon-Sat 9 to 6', 'active' => false, 'url' => ''])['fact'];
    T::same('Mon-Sat 9 to 6', $u['fact']);
    T::same('Opening hours', $u['topic'], 'partial update keeps the rest');
    T::false($u['active']);
    T::same(null, $u['url']);
    T::same(4, $yuzu->store()->countFacts());

    $bad = $c->json('POST', '/api/facts', ['topic' => '', 'fact' => str_repeat('f', 2001), 'lang' => 'fr', 'url' => 'javascript:x', 'always' => 'yes'], 422);
    T::same(['topic', 'fact', 'lang', 'url', 'always'], array_keys($bad['fields']));
    T::same(422, $c->call('PUT', '/api/facts/' . $f['id'], ['topic' => str_repeat('t', 191)])->status);
    T::same(404, $c->call('PUT', '/api/facts/99999', ['topic' => 'x'])->status);

    T::same(200, $c->call('DELETE', '/api/facts/' . $f['id'])->status);
    T::same(404, $c->call('DELETE', '/api/facts/' . $f['id'])->status);
    T::same(4, $c->json('GET', '/api/facts')['total']);
});

// ------------------------------------------------------------------ conversations, unanswered, usage

/** Three conversations: a normal one, one with a no-info answer, one with a thumbs down and a script tag. */
function seed_chats(Yuzu $yuzu): array
{
    $s = $yuzu->store();
    $a = $s->createConversation('ip1', '/about', 'en');
    $s->addMessage((int) $a['id'], 'user', 'What are your hours?', ['page' => '/about']);
    $s->addMessage((int) $a['id'], 'assistant', 'Mon-Fri 9 to 6.', ['provider' => 'groq', 'model' => 'openai/gpt-oss-20b', 'links_json' => '[{"title":"Contact","url":"https://example.ae/contact"}]']);

    $b = $s->createConversation('ip2', '/pricing', 'en');
    $s->addMessage((int) $b['id'], 'user', 'Do you sell boats?', ['page' => '/pricing']);
    $s->addMessage((int) $b['id'], 'assistant', 'I don\'t have that information.', ['no_info' => 1]);

    $c = $s->createConversation('ip3', null, 'ar');
    $s->addMessage((int) $c['id'], 'user', '<script>alert("x")</script> hello', ['page' => '/']);
    $m = $s->addMessage((int) $c['id'], 'assistant', 'Hello <b>there</b>');
    $s->feedback((int) $c['id'], $m, -1);
    return [(int) $a['id'], (int) $b['id'], (int) $c['id']];
}

T::test('admin conversations: list, filters, search, detail and delete', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    [$a, $b, $x] = seed_chats($yuzu);

    $all = $c->json('GET', '/api/conversations');
    T::same(3, $all['total']);
    $row = array_column($all['items'], null, 'id')[$b];
    T::same(['id', 'started_at', 'last_message_at', 'lang', 'start_page', 'message_count', 'first_question', 'unanswered', 'down', 'ref'], array_keys($row));
    T::same('Do you sell boats?', $row['first_question']);
    T::same(1, $row['unanswered']);
    T::same(1, $row['message_count']);

    T::same([$b], array_column($c->json('GET', '/api/conversations?filter=unanswered')['items'], 'id'));
    T::same([$x], array_column($c->json('GET', '/api/conversations?filter=down')['items'], 'id'));
    T::same([$a], array_column($c->json('GET', '/api/conversations?q=hours')['items'], 'id'));
    T::same(422, $c->call('GET', '/api/conversations?filter=drop')->status);

    $d = $c->json('GET', '/api/conversations/' . $a);
    T::same($a, $d['conversation']['id']);
    T::same(['user', 'assistant'], array_column($d['messages'], 'role'));
    T::same([['title' => 'Contact', 'url' => 'https://example.ae/contact']], $d['messages'][1]['links']);
    T::same('groq', $d['messages'][1]['provider']);
    T::false($d['messages'][1]['no_info']);
    T::same(null, $d['messages'][1]['feedback']);
    T::false(isset($d['conversation']['token']), 'the visitor token is not exposed');
    T::false(isset($d['messages'][0]['ip_hash']));

    $raw = $c->call('GET', '/api/conversations/' . $x);
    $msgs = $raw->data()['messages'];
    T::same('<script>alert("x")</script> hello', $msgs[0]['content'], 'returned as-is; the panel shows it as text');
    T::same(-1, $msgs[1]['feedback']);
    T::same('application/json; charset=utf-8', $raw->headers['Content-Type']);

    T::same(404, $c->call('GET', '/api/conversations/99999')->status);
    T::same(200, $c->call('DELETE', '/api/conversations/' . $x)->status);
    T::same(404, $c->call('GET', '/api/conversations/' . $x)->status);
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {messages} WHERE conversation_id = ?', [$x]));
    T::same(0, (int) $yuzu->store()->db()->value('SELECT COUNT(*) FROM {feedback}'));
    T::same(404, $c->call('DELETE', '/api/conversations/' . $x)->status);
});

T::test('admin unanswered: no-info answers and thumbs down, with the question', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    [, $b, $x] = seed_chats($yuzu);
    $items = $c->json('GET', '/api/unanswered?days=30')['items'];
    T::same(2, count($items));
    T::same(['question', 'answer', 'created_at', 'conversation_id', 'page', 'reason'], array_keys($items[0]));
    T::same('down', $items[0]['reason'], 'newest first');
    T::same($x, $items[0]['conversation_id']);
    T::same('no_info', $items[1]['reason']);
    T::same('Do you sell boats?', $items[1]['question']);
    T::same('/pricing', $items[1]['page']);
    $yuzu->store()->db()->run('UPDATE {messages} SET created_at = ?', [gmdate('Y-m-d H:i:s', time() - 40 * 86400)]);
    T::same([], $c->json('GET', '/api/unanswered')['items']);
    T::same(2, count($c->json('GET', '/api/unanswered?days=999')['items']), 'days is clamped to 365');
});

T::test('admin usage: per day and per provider, zero-filled', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    seed_chats($yuzu);
    $mk = function (string $provider, string $status, int $tokens, int $latency, bool $fallback, int $ago) use ($yuzu) {
        $r = new \Yuzu\Providers\Result();
        $r->provider = $provider;
        $r->model = 'm1';
        $r->status = $status;
        $r->ok = $status === 'ok';
        $r->totalTokens = $tokens;
        $r->latencyMs = $latency;
        $yuzu->store()->logUsage($r, 'chat', $fallback);
        if ($ago > 0) {
            $yuzu->store()->db()->run('UPDATE {ai_usage} SET created_at = ? WHERE id = (SELECT MAX(id) FROM {ai_usage})', [gmdate('Y-m-d H:i:s', time() - $ago * 86400)]);
        }
    };
    $mk('groq', 'ok', 100, 400, false, 0);
    $mk('groq', 'rate_limited', 0, 100, false, 0);
    $mk('openrouter', 'ok', 50, 1000, true, 0);
    $mk('groq', 'ok', 10, 300, false, 2);
    $mk('groq', 'ok', 10, 300, false, 60);

    $d = $c->json('GET', '/api/usage?days=7');
    T::same(7, count($d['days']));
    T::same(gmdate('Y-m-d'), $d['days'][6]['date']);
    T::same(['date' => gmdate('Y-m-d'), 'calls' => 3, 'ok' => 2, 'failed' => 1, 'tokens' => 150, 'cost_usd' => 0], $d['days'][6]);
    T::same(1, $d['days'][4]['calls']);
    T::same(0, $d['days'][0]['calls']);
    $p = array_column($d['providers'], null, 'provider');
    T::same(['provider' => 'groq', 'model' => 'm1', 'billing' => 'free', 'calls' => 3, 'ok' => 2, 'failed' => 1, 'tokens' => 110, 'avg_latency_ms' => 267, 'fallback_rate' => 0, 'cost_usd' => 0, 'estimated' => 0], $p['groq']);
    T::same(1, $p['openrouter']['fallback_rate']);
    T::same(['calls' => 4, 'ok' => 3, 'failed' => 1, 'tokens' => 160, 'conversations' => 3, 'cost_usd' => 0], $d['totals']);
    T::same(0, $d['cost']);
    T::same(180, count($c->json('GET', '/api/usage?days=5000')['days']));
});

// ------------------------------------------------------------------ knowledge

T::test('admin knowledge: crawl start, steps, busy, list, search and delete', function () {
    $t = new FakeTransport();
    $page = fn (string $title, string $body) => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>' . $title . '</title></head><body><main><h1>' . $title . '</h1><p>' . $body . '</p></main></body></html>';
    $t->page('https://example.ae/', $page('Home', 'Welcome to Example Homes. We rent villas in Dubai Marina to families. <a href="/about/">About</a>'));
    $t->page('https://example.ae/about/', $page('About us', 'Example Homes was founded in 2011 and manages holiday rentals with care.'));
    $yuzu = admin_yuzu(['transport' => $t, 'crawl_resolver' => static fn (string $host): array => ['93.184.216.34']]);
    $c = admin_client($yuzu);

    $k = $c->json('GET', '/api/knowledge');
    T::same('idle', $k['crawl']['state']);
    T::same(0, $k['stats']['documents']);
    T::same(422, $c->call('POST', '/api/knowledge/crawl', ['max_pages' => 0])->status);

    $s = $c->json('POST', '/api/knowledge/crawl', ['max_pages' => 10]);
    T::same('running', $s['crawl']['state']);
    T::same('busy', $c->json('POST', '/api/knowledge/crawl', [], 409)['error']);

    $step = null;
    for ($i = 0; $i < 10 && !($step['done'] ?? false); $i++) {
        $step = $c->json('POST', '/api/knowledge/crawl/step')['step'];
    }
    T::true($step['done']);
    T::same(['done', 'processed', 'indexed', 'errors', 'skipped', 'queued'], array_keys($step));

    $k = $c->json('GET', '/api/knowledge?per_page=1');
    T::same('finished', $k['crawl']['state']);
    T::same(2, $k['total']);
    T::same(1, count($k['items']));
    T::same(['url', 'title', 'lang', 'chunks', 'source', 'status', 'fetched_at'], array_keys($k['items'][0]));
    T::same(1, $c->json('GET', '/api/knowledge?q=about')['total']);

    $found = $c->json('POST', '/api/knowledge/search', ['query' => 'when was it founded'])['items'];
    T::same('https://example.ae/about/', $found[0]['url']);
    T::same(['url', 'title', 'heading', 'text', 'score'], array_keys($found[0]));
    T::same(422, $c->call('POST', '/api/knowledge/search', ['query' => ''])->status);

    T::same(200, $c->call('DELETE', '/api/knowledge/documents?url=' . urlencode('https://example.ae/about/'))->status);
    T::same(404, $c->call('DELETE', '/api/knowledge/documents?url=' . urlencode('https://example.ae/about/'))->status);
    T::same(1, $c->json('GET', '/api/knowledge')['stats']['documents']);

    // A crawl that stopped being stepped more than 2 minutes ago is not "busy"
    $c->json('POST', '/api/knowledge/crawl', ['max_pages' => 10]);
    $old = gmdate('Y-m-d H:i:s', time() - 300);
    $yuzu->store()->db()->run('UPDATE {crawl_queue} SET updated_at = ?', [$old]);
    $yuzu->store()->setMeta('crawl_started_at', $old);
    T::same(200, $c->call('POST', '/api/knowledge/crawl', ['max_pages' => 10])->status);
});

T::test('admin knowledge: crawling needs site.url', function () {
    $c = admin_client(admin_yuzu(['config' => []]));
    $d = $c->json('POST', '/api/knowledge/crawl', ['max_pages' => 5], 422);
    T::true(isset($d['fields']['site.url']));
    T::same('idle', $c->json('GET', '/api/knowledge')['crawl']['state']);
});

// ------------------------------------------------------------------ overview

T::test('admin overview: checklist, chain, week and embed', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    $d = $c->json('GET', '/api/overview');
    T::same(['ok', 'ready', 'enabled', 'checklist', 'chain', 'skipped', 'budget', 'week', 'knowledge', 'embed'], array_keys($d));
    T::same('off', $d['budget']['state']);
    T::false($d['ready']);
    T::same(['site', 'key', 'knowledge', 'contact', 'widget', 'leads'], array_column($d['checklist'], 'id'));
    T::same([true, false, false, false, false, false], array_column($d['checklist'], 'done'));
    T::same([], $d['chain']);
    T::contains('groq:openai/gpt-oss-20b: no key', implode("\n", $d['skipped']));
    T::same('<script src="http://admin.test/yuzu/widget.js" defer></script>', $d['embed']);

    $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_OVERVIEW000001']);
    $c->json('POST', '/api/facts', ['topic' => 'Hours', 'fact' => '9 to 6']);
    $c->json('PUT', '/api/settings', ['assistant' => ['contact_url' => 'https://example.ae/contact'], 'leads' => ['notify_email' => 'sales@example.ae']]);
    seed_chats($yuzu);
    $yuzu->settings()->save('limits.per_provider_day', 1);
    $r = new \Yuzu\Providers\Result();
    $r->provider = 'groq';
    $r->model = 'openai/gpt-oss-120b';
    $r->status = 'ok';
    $r->ok = true;
    $yuzu->store()->logUsage($r, 'chat', true);

    $fresh = new Yuzu(['secret' => TEST_SECRET, 'database' => $yuzu->store()->db(), 'transport' => new FakeTransport(), 'config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae']]]);
    $first = $fresh->providers()[0];
    $fresh->store()->setState('cooldown:' . $first->slot(), '1', 120);
    $c->api = $fresh->admin();
    $d = $c->json('GET', '/api/overview');
    T::true($d['ready']);
    T::same([true, true, true, true, true, true], array_column($d['checklist'], 'done'));
    T::same(['provider' => 'groq', 'model' => 'openai/gpt-oss-20b', 'label' => 'Groq · GPT-OSS 20B', 'billing' => 'free', 'price' => null, 'geo_only' => false, 'status' => 'resting', 'resting_for' => $d['chain'][0]['resting_for'], 'calls_today' => 0, 'cap_today' => 1], $d['chain'][0]);
    T::true($d['chain'][0]['resting_for'] > 100);
    T::same('capped', $d['chain'][1]['status']);
    T::same(['conversations' => 3, 'messages' => 3, 'unanswered' => 1, 'thumbs_up' => 0, 'thumbs_down' => 1, 'fallback_rate' => 1, 'leads' => 0], $d['week']);
    T::same(['documents', 'chunks', 'facts', 'languages', 'last_crawl'], array_keys($d['knowledge']));
    T::same(1, $d['knowledge']['facts']);
});

// ------------------------------------------------------------------ shell, assets, fonts

T::test('admin shell: CSP without inline scripts, frame and referrer headers, JSON config', function () {
    $yuzu = admin_yuzu();
    $r = $yuzu->admin(['public_api' => 'https://api.example.ae/yuzu/'])->handle(new Request('GET', '/', ['host' => ADMIN_HOST]));
    T::same(200, $r->status);
    T::same('text/html; charset=utf-8', $r->headers['Content-Type']);
    T::same('DENY', $r->headers['X-Frame-Options']);
    T::same('same-origin', $r->headers['Referrer-Policy']);
    T::same('no-store', $r->headers['Cache-Control']);
    $csp = $r->headers['Content-Security-Policy'];
    T::contains("default-src 'none'", $csp);
    T::contains("script-src 'self' https://api.example.ae;", $csp);
    T::contains("connect-src 'self' https://api.example.ae;", $csp);
    T::contains("style-src 'self' 'unsafe-inline'", $csp);
    T::contains("font-src 'self'", $csp);
    T::contains("frame-ancestors 'none'", $csp);
    T::contains("base-uri 'none'", $csp);
    T::notContains('unsafe-eval', $csp);
    T::notContains("script-src 'self' 'unsafe-inline'", $csp);
    T::contains('<div id="yuzu-admin"></div>', $r->body);
    T::contains('<script src="/yuzu-admin/admin.js?v=', $r->body);
    T::contains('<link rel="stylesheet" href="/yuzu-admin/admin.css?v=', $r->body);
    preg_match('~<script type="application/json" id="yuzu-admin-config">(.*?)</script>~', $r->body, $m);
    T::same('https://api.example.ae/yuzu/', json_decode($m[1], true)['public_api']);
    T::same(1, preg_match_all('~<script(?![^>]*\bsrc=)(?![^>]*application/json)~', $r->body) === 0 ? 1 : 0, 'no executable inline script');

    $local = $yuzu->admin()->handle(new Request('GET', '/', ['host' => ADMIN_HOST]));
    T::contains("script-src 'self'; ", $local->headers['Content-Security-Policy']);
    T::same(405, $yuzu->admin()->handle(new Request('POST', '/', ['host' => ADMIN_HOST]))->status);
});

T::test('admin assets: admin.js and admin.css with ETag and 304', function () {
    $api = admin_yuzu()->admin();
    $r = $api->handle(new Request('GET', '/admin.js'));
    T::same(200, $r->status);
    T::same('application/javascript; charset=utf-8', $r->headers['Content-Type']);
    T::same('nosniff', $r->headers['X-Content-Type-Options']);
    T::true($r->body !== '');
    $again = $api->handle(new Request('GET', '/admin.js', ['if-none-match' => $r->headers['ETag']]));
    T::same(304, $again->status);
    T::same('', $again->body);
    $css = $api->handle(new Request('GET', '/admin.css'));
    T::same(200, $css->status);
    T::same('text/css; charset=utf-8', $css->headers['Content-Type']);
});

T::test('admin fonts: only the three known files, as font/woff2', function () {
    $dir = sys_get_temp_dir() . '/yuzu-admin-assets-' . bin2hex(random_bytes(4));
    mkdir($dir . '/fonts', 0777, true);
    file_put_contents($dir . '/fonts/archivo-latin.woff2', "wOF2\x00\x01binary");
    file_put_contents($dir . '/secret.txt', 'secret');
    try {
        $api = admin_yuzu()->admin(['assets_dir' => $dir]);
        $r = $api->handle(new Request('GET', '/fonts/archivo-latin.woff2'));
        T::same(200, $r->status);
        T::same('font/woff2', $r->headers['Content-Type']);
        T::same('public, max-age=31536000, immutable', $r->headers['Cache-Control']);
        T::same("wOF2\x00\x01binary", $r->body);
        T::same(304, $api->handle(new Request('GET', '/fonts/archivo-latin.woff2', ['if-none-match' => $r->headers['ETag']]))->status);
        foreach (['/fonts/other.woff2', '/fonts/../secret.txt', '/fonts/..%2Fsecret.txt', '/fonts/fonts/archivo-latin.woff2', '/fonts/space-grotesk-latin.woff2'] as $path) {
            $bad = $api->handle(new Request('GET', $path));
            T::same(404, $bad->status, $path);
            T::notContains('secret', $bad->body);
        }
    } finally {
        @unlink($dir . '/fonts/archivo-latin.woff2');
        @unlink($dir . '/secret.txt');
        @rmdir($dir . '/fonts');
        @rmdir($dir);
    }
    // The shipped fonts are served from resources/admin/fonts
    $shipped = admin_yuzu()->admin()->handle(new Request('GET', '/fonts/jetbrains-mono-latin.woff2'));
    T::same(200, $shipped->status);
    T::same('wOF2', substr($shipped->body, 0, 4));
});

// ------------------------------------------------------------------ nothing secret leaks

T::test('admin: no endpoint exposes the password hash or key values', function () {
    $yuzu = admin_yuzu();
    $c = admin_client($yuzu);
    $c->json('PUT', '/api/keys', ['provider' => 'groq', 'field' => 'key', 'value' => 'gsk_NEVERSHOWN00042']);
    seed_chats($yuzu);
    $hash = (string) $yuzu->store()->setting('secret.admin_password');
    T::true($hash !== '');
    T::same(null, $yuzu->settings()->get('secret'), 'secret.* is not part of the settings tree');
    T::throws(fn () => $yuzu->settings()->save('secret.admin_password', 'x'), InvalidArgumentException::class);

    $bodies = '';
    foreach (['/', '/api/session', '/api/overview', '/api/keys', '/api/settings', '/api/facts', '/api/knowledge', '/api/conversations', '/api/conversations/1', '/api/unanswered', '/api/usage'] as $path) {
        $r = $c->call('GET', $path);
        T::same(200, $r->status, $path);
        $bodies .= $r->body . json_encode($r->headers);
    }
    foreach ([$hash, substr($hash, 7, 20), 'NEVERSHOWN', 'admin_password', TEST_SECRET] as $needle) {
        T::notContains($needle, $bodies);
    }
});
