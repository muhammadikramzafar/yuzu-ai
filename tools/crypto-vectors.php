<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/crypto.json from the PHP core (spec/v0.3.md 8.3 item 1): the vectors
 * both cores test their Crypto, bcrypt and admin session cookie against.
 *
 *   php tools/crypto-vectors.php           write spec/fixtures/crypto.json
 *   php tools/crypto-vectors.php --stdout  print the same bytes instead (interop.yml diffs them)
 *
 * Every input is fixed, so the output is the same on every run, PHP version (8.1 to 8.4) and
 * platform: encryption uses fixed IVs through openssl_encrypt directly (Crypto::encrypt always
 * draws a random IV), and bcrypt uses crypt() with fixed salts (password_hash draws a random one).
 */

require dirname(__DIR__) . '/packages/php-core/autoload.php';

use Yuzu\Admin\PasswordAuth;
use Yuzu\Http\Request;
use Yuzu\Leads\Notifier;
use Yuzu\Store\Database;
use Yuzu\Support\Crypto;
use Yuzu\Yuzu;

const SECRET = 'c0f0e2a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d';
const BCRYPT64 = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

$crypto = new Crypto(SECRET);

/** hash_hkdf as Crypto::key() does it (private there). */
function key_for(string $purpose): string
{
    return hash_hkdf('sha256', SECRET, 32, $purpose);
}

/** 'v1:' . base64(iv . tag . cipher) with a fixed IV, exactly as Crypto::encrypt() stores it. */
function encrypt_fixed(string $plain, string $context, string $iv): string
{
    $tag = '';
    $cipher = openssl_encrypt($plain, 'aes-256-gcm', key_for('yuzu-settings'), OPENSSL_RAW_DATA, $iv, $tag, $context, 16);
    if ($cipher === false) {
        throw new RuntimeException('encryption failed');
    }
    return 'v1:' . base64_encode($iv . $tag . $cipher);
}

/** Deterministic text of $count code points mixing ASCII, Arabic, CJK and astral characters. */
function mixed_text(int $count, int $seed): string
{
    $pool = ['a', 'Z', '0', ' ', "\n", 'س', 'ا', 'ر', 'ة', 'م', '😀', '𝄞', '🇦', '€', '日', "\u{00A0}", '"', '\\', '<'];
    $out = '';
    $x = $seed;
    for ($i = 0; $i < $count; $i++) {
        $x = ($x * 1103515245 + 12345) & 0x7fffffff;
        $out .= $pool[$x % count($pool)];
    }
    return $out;
}

/** A canonical 22-character bcrypt salt derived from $label (the last character carries 2 bits). */
function salt_for(string $label): string
{
    $bytes = hash('sha256', $label, true);
    $salt = '';
    for ($i = 0; $i < 21; $i++) {
        $salt .= BCRYPT64[ord($bytes[$i]) & 0x3f];
    }
    return $salt . BCRYPT64[ord($bytes[21]) & 0x30];
}

// ---- encryption -------------------------------------------------------------------------------

$encrypt = [];
$plains = [
    ['gsk_abc', 'keys.groq.key', '000102030405060708090a0b'],
    ['', '', '0c0d0e0f1011121314151617'],
    ['سارة', 'lead:name', 'a0a1a2a3a4a5a6a7a8a9aaab'],
    [mixed_text(2500, 7), 'lead:message', 'ffeeddccbbaa998877665544'],
    ['sk-ant-api03-' . str_repeat('x', 95), 'keys.anthropic.key', '5a5a5a5a5a5a5a5a5a5a5a5a'],
    ["line one\nline two\r\n\ttab \u{1F600}", '', '0102030405060708090a0b0c'],
];
foreach ($plains as [$plain, $context, $ivHex]) {
    $stored = encrypt_fixed($plain, $context, (string) hex2bin($ivHex));
    $encrypt[] = ['plain' => $plain, 'context' => $context, 'iv_hex' => $ivHex, 'stored' => $stored, 'decrypts_to' => $crypto->decrypt($stored, $context)];
}
if (strlen($encrypt[3]['plain']) < 4000) {
    throw new RuntimeException('the long plaintext must be at least 4000 bytes');
}

$good = $encrypt[0]['stored'];
$raw = (string) base64_decode(substr($good, 3), true);
$flipTag = $raw;
$flipTag[12] = chr(ord($flipTag[12]) ^ 0x01);
$flipCipher = $raw;
$flipCipher[strlen($raw) - 1] = chr(ord($flipCipher[strlen($raw) - 1]) ^ 0x80);
$flipIv = $raw;
$flipIv[0] = chr(ord($flipIv[0]) ^ 0x01);
$b64 = substr($good, 3);
$decryptInputs = [
    ['v1:AAAA', ''],
    [$good, 'keys.groq.account'],
    [$good, ''],
    ['v1:' . base64_encode($flipTag), 'keys.groq.key'],
    ['v1:' . base64_encode($flipCipher), 'keys.groq.key'],
    ['v1:' . base64_encode($flipIv), 'keys.groq.key'],
    ['v2:' . $b64, 'keys.groq.key'],
    ['V1:' . $b64, 'keys.groq.key'],
    ['v1:not base64!', ''],
    ['plain text', ''],
    ['', ''],
    ['v1:', ''],
    ['v1:' . base64_encode(substr($raw, 0, 28)), 'keys.groq.key'],
    ['v1:' . base64_encode(substr($raw, 0, 29)), 'keys.groq.key'],
    [$good . 'A', 'keys.groq.key'],
    [$good . '==', 'keys.groq.key'],
    [$good . '#', 'keys.groq.key'],
    [rtrim($good, '='), 'keys.groq.key'],
    [substr($good, 0, 13) . "\n " . substr($good, 13), 'keys.groq.key'],
    [substr($good, 0, 13) . '=' . substr($good, 13), 'keys.groq.key'],
    [$encrypt[1]['stored'], ''],
    [$encrypt[2]['stored'], 'lead:name'],
    [$encrypt[2]['stored'], 'lead:Name'],
];
$decrypt = [];
foreach ($decryptInputs as [$stored, $context]) {
    $decrypt[] = ['stored' => $stored, 'context' => $context, 'plain' => $crypto->decrypt($stored, $context)];
}

// ---- keyed hashes -----------------------------------------------------------------------------

$hkdf = [];
foreach (['yuzu-settings', 'yuzu-ip', 'yuzu-blind:phone', 'yuzu-blind:email', 'yuzu-hmac:admin-session', 'yuzu-hmac:admin-csrf', 'yuzu-setup', 'yuzu-webhook'] as $purpose) {
    $hkdf[] = ['purpose' => $purpose, 'key_hex' => bin2hex(key_for($purpose))];
}

$blind = [];
foreach ([['phone', '+971501234567'], ['email', 'a@b.ae'], ['name', 'سارة'], ['phone', '']] as [$field, $value]) {
    $blind[] = ['field' => $field, 'value' => $value, 'hex' => $crypto->blindIndex($field, $value)];
}

$hashIp = [];
$ipNotes = [
    '::ffff:203.0.113.9' => 'section 22 item 2: an IPv4-mapped address hashes as the IPv4 address',
    '::FFFF:cb00:7109' => 'the same mapped address in hex form',
    '0:0:0:0:0:ffff:203.0.113.9' => 'the same mapped address, uncompressed',
    '::203.0.113.9' => 'IPv4-compatible (deprecated), not mapped: an IPv6 /64 like any other',
    '64:ff9b::203.0.113.9' => 'NAT64, not mapped: an IPv6 /64',
];
foreach (['203.0.113.9', ' 203.0.113.9 ', "\t203.0.113.9\n", '2001:db8:1:2:3:4:5:6', '2001:db8:1:2::ffff', '2001:DB8:1:2::1',
    '2001:db8:1:3::1', '::1', '::', 'not an ip', '', '1.2.3', '::ffff:203.0.113.9', ' ::ffff:203.0.113.9 ', '::FFFF:cb00:7109',
    '0:0:0:0:0:ffff:203.0.113.9', '::203.0.113.9', '64:ff9b::203.0.113.9', '::ffff:1.2.3'] as $ip) {
    $case = ['ip' => $ip, 'hex' => $crypto->hashIp($ip)];
    if (isset($ipNotes[$ip])) {
        $case['note'] = $ipNotes[$ip];
    }
    $hashIp[] = $case;
}
$ipHex = array_column($hashIp, 'hex', 'ip');
if ($ipHex['::ffff:203.0.113.9'] !== $ipHex['203.0.113.9'] || $ipHex['::FFFF:cb00:7109'] !== $ipHex['203.0.113.9']) {
    throw new RuntimeException('Crypto::hashIp() lacks the IPv4-mapped rule of spec/v0.3.md 22 item 2');
}

$hmac = [];
foreach ([['admin-csrf', '00112233445566778899aabbccddeeff'], ['admin-session', '1765190400.abc.'], ['x', 'مرحبا 😀'], ['admin-csrf', '']] as [$purpose, $data]) {
    $hmac[] = ['purpose' => $purpose, 'data' => $data, 'hex' => $crypto->hmac($purpose, $data)];
}

$code = $crypto->setupCode();
$plainCode = str_replace('-', '', $code);
$wrong = substr($plainCode, 0, 5) . ($plainCode[5] === 'A' ? 'B' : 'A') . substr($plainCode, 6);
$setupMatches = [];
foreach ([$code, strtolower($code), $plainCode, strtolower(substr($code, 0, 4) . ' ' . substr($code, 5)), '  ' . $code . " \n",
    substr($plainCode, 0, 6) . "\t\r\n\x0B\f" . substr($plainCode, 6), '--' . $code . '--', $wrong, substr($plainCode, 0, 11),
    $plainCode . 'A', '', substr($plainCode, 0, 4) . "\u{00A0}" . substr($plainCode, 4), substr($plainCode, 0, 4) . "\u{2003}" . substr($plainCode, 4),
    substr($plainCode, 0, 4) . '_' . substr($plainCode, 4), substr($plainCode, 0, 4) . "\u{2010}" . substr($plainCode, 4)] as $input) {
    $setupMatches[] = ['input' => $input, 'ok' => $crypto->setupCodeMatches($input)];
}

$sign = [];
foreach ([[$crypto->webhookKey(), '1765190400', '6f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e', '{"event":"lead.created"}'], ['k', '0', '', ''],
    ['سر', '1', 'd', '{"name":"سارة 😀"}']] as [$k, $ts, $delivery, $body]) {
    $sign[] = ['key' => $k, 'timestamp' => $ts, 'delivery' => $delivery, 'body' => $body, 'hex' => Notifier::sign($k, $ts, $delivery, $body)];
}

$mask = [];
foreach (['', 'short', 'abcd', 'abcdefgh', 'abcdefghi', '123456789012', '1234567890123', 'gsk_1234567890abcdef', 'gsk_abcdefghijklmnopqrstuvwxyz'] as $k) {
    $mask[] = ['key' => $k, 'masked' => Crypto::mask($k)];
}

// ---- bcrypt -----------------------------------------------------------------------------------

$long72 = str_repeat('a', 71) . 'b';
$long73 = $long72 . 'c';
$arabic72 = str_repeat('س', 36);              // 72 bytes exactly
$crossing = str_repeat('a', 71) . 'س';         // the 72-byte cut falls inside a 2-byte character
$mixed = 'كلمة مرور طويلة جدا 😀🇦🇪 𝄞';
$bcryptCases = [
    // [password, variant, cost, salt label]
    ['conformance-password-1', 'y', 10, 'c1'],
    ['correct horse battery', 'y', 4, 'c2'],
    ['correct horse battery', 'y', 5, 'c3'],
    ['correct horse battery', 'y', 6, 'c4'],
    ['correct horse battery', 'y', 8, 'c5'],
    ['correct horse battery', 'y', 11, 'c6'],
    ['pässwörd-ü', 'y', 12, 'c7'],
    ['x', 'b', 10, 'c8'],
    ['x', 'a', 10, 'c9'],
    ['', 'y', 4, 'c10'],
    [$long72, 'y', 6, 'c11'],
    [$long73, 'y', 6, 'c11'],
    [str_repeat('Z', 200), 'y', 6, 'c12'],
    [$arabic72, 'y', 6, 'c13'],
    [$crossing, 'y', 6, 'c14'],
    [$mixed, 'y', 7, 'c15'],
    [$mixed, 'a', 7, 'c15'],
    [$mixed, 'b', 7, 'c15'],
    [$mixed, 'x', 7, 'c15'],
    ["tab\tnewline\n\"quote\" \\ back", 'y', 4, 'c16'],
];
$crypt = [];
foreach ($bcryptCases as [$password, $variant, $cost, $label]) {
    $setting = sprintf('$2%s$%02d$%s', $variant, $cost, salt_for($label));
    $out = crypt($password, $setting);
    if (strlen($out) !== 60) {
        throw new RuntimeException("crypt failed for $setting");
    }
    $crypt[] = ['password' => $password, 'setting' => $setting, 'hash' => $out];
}
// Settings PHP's crypt refuses ("*0") or normalises
$saltC2 = salt_for('c2');
$nonCanonical = '$2y$04$' . substr($saltC2, 0, 21) . 'v';
foreach ([$nonCanonical, '$2y$03$' . $saltC2, '$2y$4$' . $saltC2, '$2y$04$' . substr($saltC2, 0, 21),
    '$2y$04$' . substr($saltC2, 0, 21) . '!', '$2c$04$' . $saltC2, '$2y$04$' . $saltC2 . 'anything after the salt'] as $setting) {
    $out = crypt('x', $setting);
    $crypt[] = ['password' => 'x', 'setting' => $setting, 'hash' => strlen($out) === 60 ? $out : null];
}

$byKey = array_column(array_filter($crypt, fn (array $c): bool => $c['hash'] !== null), 'hash', 'setting');
$h = fn (string $variant, int $cost, string $label): string => $byKey[sprintf('$2%s$%02d$%s', $variant, $cost, salt_for($label))];
$verifyCases = [
    ['conformance-password-1', $h('y', 10, 'c1'), null],
    ['conformance-password-2', $h('y', 10, 'c1'), null],
    ['wrong', $h('y', 10, 'c1'), null],
    ['Conformance-password-1', $h('y', 10, 'c1'), 'case matters'],
    ['conformance-password-1 ', $h('y', 10, 'c1'), 'trailing space matters'],
    ['pässwörd-ü', $h('y', 12, 'c7'), 'cost 12, non-ASCII'],
    ['passwörd-ü', $h('y', 12, 'c7'), null],
    ['x', $h('b', 10, 'c8'), '$2b$'],
    ['x', $h('a', 10, 'c9'), '$2a$'],
    ['y', $h('a', 10, 'c9'), null],
    ['', $h('y', 4, 'c10'), 'empty password'],
    [$long72, $h('y', 6, 'c11'), '72 bytes'],
    [$long73, $h('y', 6, 'c11'), 'only the first 72 bytes count'],
    [$long72 . 'anything else', $h('y', 6, 'c11'), 'only the first 72 bytes count'],
    [str_repeat('a', 71), $h('y', 6, 'c11'), '71 bytes: the 72nd counts'],
    [str_repeat('Z', 200) . 'more', $h('y', 6, 'c12'), '200 bytes'],
    [$arabic72 . 'س', $h('y', 6, 'c13'), 'Arabic, past 72 bytes'],
    [str_repeat('س', 35), $h('y', 6, 'c13'), null],
    [str_repeat('a', 71) . 'ش', $h('y', 6, 'c14'), 'the cut keeps only the first byte of the 72nd-byte character, which ش and س share'],
    [str_repeat('a', 71) . 'b', $h('y', 6, 'c14'), null],
    [$mixed, $h('y', 7, 'c15'), null],
    [$mixed, $h('a', 7, 'c15'), null],
    [$mixed, $h('b', 7, 'c15'), null],
    [$mixed, $h('x', 7, 'c15'), '$2x$ (the old sign-extension bug) with bytes of 0x80 and more'],
    [$mixed, str_replace('$2y$', '$2x$', $h('y', 7, 'c15')), '$2x$ differs from $2y$ for bytes of 0x80 and more'],
    ['correct horse battery', str_replace('$2y$', '$2x$', $h('y', 4, 'c2')), '$2x$ equals $2y$ for ASCII'],
    ['correct horse battery', $h('y', 4, 'c2'), null],
    ['correct horse battery', $h('y', 11, 'c6'), null],
    ['x', $nonCanonical . substr($h('y', 4, 'c2'), 29), 'a non-canonical salt character never verifies'],
    ['correct horse battery', $h('y', 4, 'c2') . 'A', 'trailing character'],
    ['correct horse battery', substr($h('y', 4, 'c2'), 0, 59), 'truncated'],
    ['correct horse battery', '', 'empty hash'],
    ['correct horse battery', 'not a hash', null],
];
$verify = [];
foreach ($verifyCases as [$password, $stored, $note]) {
    $case = ['password' => $password, 'hash' => $stored, 'ok' => password_verify($password, $stored)];
    if ($note !== null) {
        $case['note'] = $note;
    }
    $verify[] = $case;
}

// ---- admin session cookies -------------------------------------------------------------------

$yuzu = new Yuzu(['secret' => SECRET, 'database' => Database::sqlite(':memory:'), 'config' => ['site' => ['name' => 'Vectors', 'url' => 'https://example.ae']]]);
$yuzu->install();
$store = $yuzu->store();
$auth = new PasswordAuth($store, $crypto, '/yuzu-admin/');
$session = [];
foreach ([
    [4102444800, '00112233445566778899aabbccddeeff', $h('y', 10, 'c1')],
    [4102444800, 'ffeeddccbbaa99887766554433221100', $h('y', 12, 'c7')],
    [4102444800, '0123456789abcdef0123456789abcdef', $h('b', 10, 'c8')],
    [1765190400, '00112233445566778899aabbccddeeff', $h('y', 10, 'c1')],
] as [$expires, $nonce, $passwordHash]) {
    $store->saveSetting('secret.admin_password', $passwordHash);
    $cookie = 'v1.' . $expires . '.' . $nonce . '.' . $crypto->hmac('admin-session', $expires . '.' . $nonce . '.' . hash('sha256', $passwordHash));
    $request = new Request('GET', '/api/session', ['cookie' => 'other=1; yuzu_admin=' . $cookie]);
    $valid = $auth->user($request) === 'admin';
    if ($valid !== ($expires > time())) {
        throw new RuntimeException('PasswordAuth disagrees with the cookie formula');
    }
    $csrf = $auth->csrfToken($request);
    if ($valid && $csrf !== $crypto->hmac('admin-csrf', $nonce)) {
        throw new RuntimeException('PasswordAuth disagrees with the CSRF formula');
    }
    $session[] = [
        'expires' => $expires,
        'nonce' => $nonce,
        'password_hash' => $passwordHash,
        'cookie' => $cookie,
        'valid' => $valid,
        'csrf' => $crypto->hmac('admin-csrf', $nonce),
    ];
}

$data = [
    '$comment' => 'Crypto, bcrypt and admin session vectors shared by both cores (spec/v0.3.md 8.3). '
        . 'Generated by tools/crypto-vectors.php from the PHP core; do not edit by hand. '
        . 'bcrypt_crypt: crypt() results (null where PHP returns "*0"); bcrypt: password_verify() answers; '
        . 'session[].valid holds for a clock between 2025 and 2100.',
    'secret' => SECRET,
    'hkdf' => $hkdf,
    'encrypt' => $encrypt,
    'decrypt' => $decrypt,
    'blind_index' => $blind,
    'hash_ip' => $hashIp,
    'hmac' => $hmac,
    'setup_code' => $code,
    'setup_code_matches' => $setupMatches,
    'webhook_key' => $crypto->webhookKey(),
    'webhook_sign' => $sign,
    'mask' => $mask,
    'bcrypt_crypt' => $crypt,
    'bcrypt' => $verify,
    'session' => $session,
];

$json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__) . '/spec/fixtures/crypto.json', $json);
}
