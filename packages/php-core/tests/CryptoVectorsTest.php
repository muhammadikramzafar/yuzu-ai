<?php

declare(strict_types=1);

use Yuzu\Admin\PasswordAuth;
use Yuzu\Http\Request;
use Yuzu\Leads\Notifier;
use Yuzu\Support\Crypto;

/** spec/fixtures/crypto.json, shared with the Node core (spec/v0.3.md 8.3). @return array<string, mixed> */
function crypto_vectors(): array
{
    static $data = null;
    if ($data === null) {
        $data = json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/crypto.json'), true, 512, JSON_THROW_ON_ERROR);
    }
    return $data;
}

T::test('crypto vectors: encrypt (fixed IV), decrypt and its null cases', function () {
    $v = crypto_vectors();
    $c = new Crypto($v['secret']);
    foreach ($v['encrypt'] as $e) {
        $tag = '';
        $cipher = openssl_encrypt($e['plain'], 'aes-256-gcm', hash_hkdf('sha256', $v['secret'], 32, 'yuzu-settings'), OPENSSL_RAW_DATA, (string) hex2bin($e['iv_hex']), $tag, $e['context'], 16);
        T::same($e['stored'], 'v1:' . base64_encode(hex2bin($e['iv_hex']) . $tag . $cipher), $e['context']);
        T::same($e['decrypts_to'], $c->decrypt($e['stored'], $e['context']), $e['context']);
    }
    foreach ($v['decrypt'] as $d) {
        T::same($d['plain'], $c->decrypt($d['stored'], $d['context']), substr($d['stored'], 0, 40));
    }
});

T::test('crypto vectors: keys, blind index, hmac, webhook and mask', function () {
    $v = crypto_vectors();
    $c = new Crypto($v['secret']);
    foreach ($v['hkdf'] as $k) {
        T::same($k['key_hex'], bin2hex(hash_hkdf('sha256', $v['secret'], 32, $k['purpose'])), $k['purpose']);
    }
    foreach ($v['blind_index'] as $b) {
        T::same($b['hex'], $c->blindIndex($b['field'], $b['value']));
    }
    foreach ($v['hmac'] as $h) {
        T::same($h['hex'], $c->hmac($h['purpose'], $h['data']));
    }
    T::same($v['webhook_key'], $c->webhookKey());
    foreach ($v['webhook_sign'] as $s) {
        T::same($s['hex'], Notifier::sign($s['key'], $s['timestamp'], $s['delivery'], $s['body']));
    }
    foreach ($v['mask'] as $m) {
        T::same($m['masked'], Crypto::mask($m['key']));
    }
});

T::test('crypto vectors: hashIp treats an IPv4-mapped address as IPv4 (spec/v0.3.md 22 item 2)', function () {
    $v = crypto_vectors();
    $c = new Crypto($v['secret']);
    foreach ($v['hash_ip'] as $h) {
        T::same($h['hex'], $c->hashIp($h['ip']), json_encode($h['ip']));
    }
    T::same($c->hashIp('198.51.100.7'), $c->hashIp('::ffff:198.51.100.7'));
    T::same($c->hashIp('198.51.100.7'), $c->hashIp('::ffff:c633:6407'));
    T::true($c->hashIp('::ffff:198.51.100.7') !== $c->hashIp('::ffff:198.51.100.8'), 'mapped addresses stay per address');
    T::true($c->hashIp('::198.51.100.7') !== $c->hashIp('198.51.100.7'), 'IPv4-compatible is not mapped');
});

T::test('crypto vectors: setup code', function () {
    $v = crypto_vectors();
    $c = new Crypto($v['secret']);
    T::same($v['setup_code'], $c->setupCode());
    foreach ($v['setup_code_matches'] as $m) {
        T::same($m['ok'], $c->setupCodeMatches($m['input']), json_encode($m['input']));
    }
});

T::test('crypto vectors: bcrypt crypt() and password_verify()', function () {
    $v = crypto_vectors();
    foreach ($v['bcrypt_crypt'] as $b) {
        $out = crypt($b['password'], $b['setting']);
        T::same($b['hash'], strlen($out) === 60 ? $out : null, $b['setting']);
    }
    foreach ($v['bcrypt'] as $b) {
        T::same($b['ok'], password_verify($b['password'], $b['hash']), substr($b['hash'], 0, 29) . ' ' . ($b['note'] ?? ''));
    }
});

T::test('crypto vectors: admin session cookies', function () {
    $v = crypto_vectors();
    $yuzu = make_yuzu(['secret' => $v['secret']]);
    $auth = new PasswordAuth($yuzu->store(), $yuzu->crypto(), '/yuzu-admin/');
    foreach ($v['session'] as $s) {
        $yuzu->store()->saveSetting('secret.admin_password', $s['password_hash']);
        $request = new Request('GET', '/api/session', ['cookie' => 'yuzu_admin=' . $s['cookie'], 'x-yuzu-csrf' => $s['csrf']]);
        T::same($s['valid'] ? 'admin' : null, $auth->user($request), $s['cookie']);
        T::same($s['valid'] ? $s['csrf'] : null, $auth->csrfToken($request));
        T::same($s['valid'], $auth->csrfValid($request));
    }
});
