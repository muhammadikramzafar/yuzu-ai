<?php

declare(strict_types=1);

use Yuzu\Admin\PasswordAuth;
use Yuzu\Http\CurlTransport;
use Yuzu\Http\PinnableTransport;
use Yuzu\Leads\Notifier;
use Yuzu\Leads\WebhookKey;
use Yuzu\Support\Crypto;
use Yuzu\Support\IpGuard;

// Helpers from the API, admin and lead tests, also when run alone: php tests/run.php Webhook
if (!function_exists('api_request')) {
    require_once __DIR__ . '/ApiTest.php';
}
if (!class_exists('AdminClient', false)) {
    require_once __DIR__ . '/AdminTest.php';
}
if (!function_exists('lead_admin')) {
    require_once __DIR__ . '/LeadTest.php';
}

/** Records posts with their per-request options (pinning). */
final class PinRecordingTransport implements PinnableTransport
{
    /** @var list<array{method: string, url: string, headers: array<string, string>, body: string, options: array<string, mixed>}> */
    public array $sent = [];

    public function __construct(private readonly int $status = 200)
    {
    }

    public function send(string $method, string $url, array $headers, ?string $body, int $connectTimeout, int $timeout, array $options = []): array
    {
        $this->sent[] = ['method' => $method, 'url' => $url, 'headers' => $headers, 'body' => (string) $body, 'options' => $options];
        return ['status' => $this->status, 'headers' => [], 'body' => '', 'error' => null, 'timed_out' => false];
    }

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        throw new RuntimeException('a pinnable transport must be called through send()');
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        throw new RuntimeException('not used');
    }
}

/** A receiver's check, as spec/week4.md describes it. @param array<string, string> $headers */
function webhook_signature_ok(array $headers, string $body, string $key): bool
{
    if (!preg_match('/^t=(\d+),v1=([a-f0-9]{64})$/', $headers['X-Yuzu-Signature'] ?? '', $m)) {
        return false;
    }
    return $m[1] === ($headers['X-Yuzu-Timestamp'] ?? null)
        && abs(time() - (int) $m[1]) <= 300
        && hash_equals(hash_hmac('sha256', $m[1] . '.' . ($headers['X-Yuzu-Delivery'] ?? '') . '.' . $body, $key), $m[2]);
}

T::test('ip guard: IPv6 forms that carry loopback or private IPv4, 6to4, Teredo and reserved ranges', function () {
    foreach (['::127.0.0.1', '::ffff:0:127.0.0.1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:0:8.8.8.8', '::8.8.8.8',
        '2002:7f00:1::', '2002:0808:0808::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001::1', '64:ff9b::8.8.8.8', '64:ff9b:1::1',
        '100::1', 'fec0::1', 'fe80::1%eth0', '::', '::1', 'ff02::1', '192.0.2.1', '198.51.100.7', '203.0.113.9', '255.255.255.255',
        '[::1]', 'not an ip', ''] as $ip) {
        T::true(IpGuard::isPrivate($ip), $ip);
    }
    foreach (['8.8.8.8', '93.184.216.34', '::ffff:8.8.8.8', '2001:4860:4860::8888', '2606:4700::1111', '[2606:4700::1111]'] as $ip) {
        T::false(IpGuard::isPrivate($ip), $ip);
        T::true(IpGuard::isPublic($ip), $ip);
    }
    T::true(Notifier::privateIp('::127.0.0.1'), 'Notifier delegates to IpGuard');
});

T::test('webhook: blocks IPv6 forms of private addresses from DNS', function () {
    $yuzu = lead_yuzu([], ['webhook_resolver' => fn (string $host) => match ($host) {
        'compat.example.com' => ['::127.0.0.1'],
        'siit.example.com' => ['::ffff:0:127.0.0.1'],
        'sixto4.example.com' => ['2002:c0a8:0101::1'],
        'teredo.example.com' => ['2001:0:4136:e378:8000:63bf:3fff:fdd2'],
        default => ['93.184.216.34'],
    }]);
    $n = $yuzu->notifier();
    foreach (['compat', 'siit', 'sixto4', 'teredo'] as $h) {
        T::same('blocked', $n->checkUrl('https://' . $h . '.example.com/x'), $h);
    }
});

T::test('webhook: timestamped, replay-safe signature and a pinned connection', function () {
    $t = new PinRecordingTransport();
    $yuzu = lead_yuzu(['leads' => ['webhook_url' => 'https://hooks.example.com:8443/yuzu']], [
        'transport' => $t,
        'webhook_resolver' => fn () => ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
    ]);
    T::same('sent', $yuzu->notifier()->sendWebhook(['id' => 1, 'name' => 'Sara'], 'lead.created'));
    T::same(1, count($t->sent));
    $req = $t->sent[0];
    T::same('POST', $req['method']);
    T::same(['hooks.example.com:8443:93.184.216.34,[2606:2800:220:1:248:1893:25c8:1946]'], $req['options']['pin']);
    T::true(is_callable($req['options']['check_ip']));
    T::false(($req['options']['check_ip'])('127.0.0.1'));
    T::true(($req['options']['check_ip'])('93.184.216.34'));

    $h = $req['headers'];
    T::true((bool) preg_match('/^\d{10,}$/', $h['X-Yuzu-Timestamp']));
    T::true((bool) preg_match('/^[a-f0-9]{32}$/', $h['X-Yuzu-Delivery']));
    T::true(webhook_signature_ok($h, $req['body'], $yuzu->crypto()->webhookKey()), 'signature over timestamp.delivery.body');
    T::false(webhook_signature_ok($h, $req['body'] . ' ', $yuzu->crypto()->webhookKey()), 'body changed');
    $otherId = (str_starts_with($h['X-Yuzu-Delivery'], 'f') ? 'e' : 'f') . substr($h['X-Yuzu-Delivery'], 1);
    T::false(webhook_signature_ok(['X-Yuzu-Delivery' => $otherId] + $h, $req['body'], $yuzu->crypto()->webhookKey()), 'delivery id is signed');
    T::same(hash_hmac('sha256', '1.d.b', 'k'), Notifier::sign('k', '1', 'd', 'b'));

    // A second delivery gets its own id
    $yuzu->notifier()->sendWebhook(['id' => 1], 'lead.created');
    T::true($t->sent[0]['headers']['X-Yuzu-Delivery'] !== $t->sent[1]['headers']['X-Yuzu-Delivery']);

    // An IP-literal host is not pinned (nothing to resolve) but the address is still checked
    $lit = new PinRecordingTransport();
    $y2 = lead_yuzu(['leads' => ['webhook_url' => 'https://93.184.216.34/hook']], ['transport' => $lit]);
    T::same('sent', $y2->notifier()->sendWebhook(['id' => 1], 'lead.created'));
    T::false(isset($lit->sent[0]['options']['pin']));
    T::true(is_callable($lit->sent[0]['options']['check_ip']));
});

T::test('webhook: plain Transport implementations still work (no pinning)', function () {
    $t = new RecordingTransport();
    $yuzu = lead_yuzu(['leads' => ['webhook_url' => 'https://hooks.example.com/yuzu']], ['transport' => $t]);
    T::same('sent', $yuzu->notifier()->sendWebhook(['id' => 1], 'lead.created'));
    T::true(webhook_signature_ok($t->posts[0]['headers'], $t->posts[0]['body'], $yuzu->crypto()->webhookKey()));
});

T::test('admin test-notify answers only sent/off/failed, never the reason', function () {
    foreach ([[new RecordingTransport(404), 'https://hooks.example.com/x', null], [new RecordingTransport(), 'https://internal.example.com/x', ['10.0.0.5']],
        [new RecordingTransport(), 'https://nowhere.example.com/x', []]] as [$t, $url, $ips]) {
        $opts = ['transport' => $t];
        if ($ips !== null) {
            $opts['webhook_resolver'] = fn () => $ips;
        }
        [, $c] = lead_admin(['leads' => ['webhook_url' => $url]], $opts);
        T::same('failed', $c->json('POST', '/api/leads/test-notify')['webhook'], $url);
    }
});

T::test('webhook key: derived until regenerated, then a stored random key used for signing', function () {
    $t = new RecordingTransport();
    [$yuzu, $c] = lead_admin(['leads' => ['webhook_url' => 'https://hooks.example.com/x']], ['transport' => $t]);
    $wk = new WebhookKey($yuzu->store(), $yuzu->crypto());
    $derived = $yuzu->crypto()->webhookKey();
    T::same($derived, $wk->get());
    T::same('derived', $wk->source());
    T::same($derived, $c->json('GET', '/api/settings')['webhook_key']);

    $new = $c->json('POST', '/api/leads/webhook-key')['webhook_key'];
    T::true((bool) preg_match('/^[a-f0-9]{64}$/', $new));
    T::true($new !== $derived);
    T::same($new, $wk->get());
    T::same('stored', $wk->source());
    T::same($new, $c->json('GET', '/api/settings')['webhook_key']);
    $raw = (string) $yuzu->store()->setting(WebhookKey::SETTING);
    T::notContains($new, $raw, 'stored encrypted');
    T::false(isset($yuzu->settings()->all()['secret']), 'not in the settings tree');

    // Signing uses the new key
    $c->json('POST', '/api/leads/test-notify');
    $post = $t->posts[count($t->posts) - 1];
    T::true(webhook_signature_ok($post['headers'], $post['body'], $new), 'signed with the regenerated key');
    T::false(webhook_signature_ok($post['headers'], $post['body'], $derived));

    $again = $c->json('POST', '/api/leads/webhook-key')['webhook_key'];
    T::true($again !== $new, 'each regenerate makes a new key');

    // Without a session: refused
    $anon = new AdminClient($yuzu->admin());
    $anon->json('POST', '/api/leads/webhook-key', [], 401);
});

T::test('crypto mask shows only the last 4 characters', function () {
    T::same('…wxyz', Crypto::mask('gsk_abcdefghijklmnopqrstuvwxyz'));
    T::same('••••', Crypto::mask('abcd'));
    T::same('••••••••', Crypto::mask('abcdefghijkl'), 'short keys show nothing');
});

T::test('admin login: global failure cap slows everyone with a short, growing delay, never a lock', function () {
    $yuzu = admin_yuzu();
    admin_client($yuzu);
    $store = $yuzu->store();

    // Each failure counts towards the global window too
    $c = new AdminClient($yuzu->admin(), '10.7.0.1');
    $c->json('POST', '/api/login', ['password' => 'wrong wrong wrong'], 401);
    T::same('1', $store->state('admin_login:all'));

    // 50 failures from anywhere: a fresh address must wait 1 s after the last failure
    $store->setState('admin_login:all', (string) PasswordAuth::GLOBAL_FAILURES, 900);
    $store->setState('admin_login:all_last', (string) time(), 900);
    $fresh = new AdminClient($yuzu->admin(), '10.7.0.2');
    $r = $fresh->call('POST', '/api/login', ['password' => ADMIN_PASSWORD]);
    T::same(429, $r->status);
    T::same('1', $r->headers['Retry-After']);

    // Once the delay has passed, the owner gets in
    $store->setState('admin_login:all_last', (string) (time() - 2), 900);
    T::true($fresh->json('POST', '/api/login', ['password' => ADMIN_PASSWORD])['authenticated']);

    // The delay grows with more failures but is capped at 30 s
    $store->setState('admin_login:all', '500', 900);
    $store->setState('admin_login:all_last', (string) time(), 900);
    $r = (new AdminClient($yuzu->admin(), '10.7.0.3'))->call('POST', '/api/login', ['password' => ADMIN_PASSWORD]);
    T::same(429, $r->status);
    T::same((string) PasswordAuth::GLOBAL_MAX_DELAY, $r->headers['Retry-After']);
    $store->setState('admin_login:all', '70', 900);
    T::same(4, (new PasswordAuth($store, $yuzu->crypto()))->globalRetryAfter());
});

T::test('curl transport: a pinned request to a refused address never succeeds', function () {
    if (!function_exists('curl_init')) {
        return;
    }
    $r = (new CurlTransport())->send('GET', 'http://pin-check.invalid:9/', [], null, 2, 2, [
        'pin' => ['pin-check.invalid:9:127.0.0.1'],
        'check_ip' => IpGuard::isPublic(...),
    ]);
    T::same(0, $r['status']);
    T::true($r['error'] !== null);
    // An unreadable pin allows nothing
    $r = (new CurlTransport())->send('GET', 'http://pin-check.invalid:9/', [], null, 1, 1, ['pin' => ['garbage']]);
    T::same(0, $r['status']);
});
