<?php

declare(strict_types=1);

/*
 * The PHP side of the admin-auth interop tests (spec/v0.3.md 8.3 items 3 and 4, auth part). Reads
 * one JSON command from stdin and prints a JSON list of results, one per op:
 *
 *   { "secret": "…", "db": { "sqlite": "/path/file.sqlite" } | { "mysql": { host, port, database, username, password } },
 *     "prefix": "yuzu_", "admin_path": "/yuzu-admin/", "ops": [ { "op": "install" }, { "op": "login", "password": "…", "ip": "…" }, … ] }
 *
 * Ops: install, setup_code, setup {code, password, ip, https}, login {password, ip, https},
 * session {cookie, csrf?, ip?}, change {cookie, current, password, ip}, logout {cookie},
 * retry_after {ip}, global_retry_after, state {name}, set_state {name, value, ttl}, setting {name},
 * hash_ip {ip}, verify {password, hash}, hash {password, cost}, needs_rehash {hash}.
 */

require dirname(__DIR__, 4) . '/packages/php-core/autoload.php';

use Yuzu\Admin\PasswordAuth;
use Yuzu\Http\Request;
use Yuzu\Store\Database;
use Yuzu\Yuzu;

$in = json_decode((string) stream_get_contents(STDIN), true, 512, JSON_THROW_ON_ERROR);
$prefix = $in['prefix'] ?? 'yuzu_';
$db = isset($in['db']['mysql']) ? Database::mysql($in['db']['mysql'], $prefix) : Database::sqlite($in['db']['sqlite'], $prefix);
$yuzu = new Yuzu(['secret' => $in['secret'], 'database' => $db, 'config' => ['site' => ['name' => 'Interop', 'url' => 'https://example.ae']]]);
$auth = new PasswordAuth($yuzu->store(), $yuzu->crypto(), $in['admin_path'] ?? '/yuzu-admin/');

/** @param array<string, mixed> $op */
function request(array $op): Request
{
    $headers = [];
    if (isset($op['cookie'])) {
        $headers['cookie'] = 'other=1; yuzu_admin=' . $op['cookie'];
    }
    if (isset($op['csrf'])) {
        $headers['x-yuzu-csrf'] = $op['csrf'];
    }
    return new Request('POST', '/api/x', $headers, '', $op['ip'] ?? '10.0.0.1', [], (bool) ($op['https'] ?? false));
}

$out = [];
foreach ($in['ops'] as $op) {
    $out[] = match ($op['op']) {
        'install' => ['version' => $yuzu->install()],
        'setup_code' => ['code' => $yuzu->crypto()->setupCode()],
        'setup' => $auth->setup(request($op), $op['code'], $op['password']),
        'login' => $auth->login(request($op), $op['password']),
        'session' => [
            'user' => $auth->user(request($op)),
            'csrf' => $auth->csrfToken(request($op)),
            'csrf_valid' => $auth->csrfValid(request($op)),
            'setup_needed' => $auth->setupNeeded(),
        ],
        'change' => $auth->changePassword(request($op), $op['current'], $op['password']),
        'logout' => ['cookie' => $auth->logout(request($op))],
        'retry_after' => ['seconds' => $auth->retryAfter(request($op))],
        'global_retry_after' => ['seconds' => $auth->globalRetryAfter()],
        'state' => ['value' => $yuzu->store()->state($op['name'])],
        'set_state' => (static function () use ($yuzu, $op): array {
            $yuzu->store()->setState($op['name'], $op['value'], $op['ttl']);
            return ['ok' => true];
        })(),
        'setting' => ['value' => $yuzu->store()->setting($op['name'])],
        'hash_ip' => ['hex' => $yuzu->crypto()->hashIp($op['ip'])],
        'verify' => ['ok' => password_verify($op['password'], $op['hash'])],
        'hash' => ['hash' => password_hash($op['password'], PASSWORD_BCRYPT, ['cost' => $op['cost'] ?? 10])],
        'needs_rehash' => ['rehash' => password_needs_rehash($op['hash'], PASSWORD_DEFAULT)],
        default => throw new InvalidArgumentException('unknown op ' . $op['op']),
    };
}
echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
