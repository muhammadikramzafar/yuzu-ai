// @ts-check
/**
 * The Node and Worker conformance servers copy tools/conformance-server.php's contract
 * (spec/v0.3.md 20.3): this test runs PHP's ConformanceTransport and constants next to
 * test/conformance-fixture.js and compares them, so the fixture site stays byte for byte the same
 * and the mock providers answer alike. Skipped without PHP (YUZU_TEST_PHP, php, or XAMPP's).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { phpBinary } from './store-support.js';
import { REPO_DIR } from './support.js';
import {
  CONFORMANCE_DEFAULT_KEYS, CONFORMANCE_PUBLIC_IP, CONFORMANCE_SECRET, conformanceSite, defaultConfig, fakeExchange,
  instancePrefix, mergeConfig, resetState,
} from './conformance-fixture.js';
import { Crypto } from '../src/support/crypto.js';

const php = phpBinary();
const skip = php === null ? 'PHP 8.1+ with pdo_sqlite, mbstring and openssl is needed (set YUZU_TEST_PHP)' : false;

const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
const ANTHROPIC = 'https://api.anthropic.com/v1/messages';

/** @param {string} content @param {Record<string, string>} [headers] @param {string} [url] */
const chat = (content, headers = {}, url = GROQ) => ({
  method: 'POST',
  url,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify({ model: 'openai/gpt-oss-20b', messages: [{ role: 'system', content: 'sys #fail' }, { role: 'user', content: 'first #lead' }, { role: 'assistant', content: 'x' }, { role: 'user', content }] }),
});

const CASES = [
  chat('hello'),
  chat('tell me #lead'),
  chat('#noinfo please'),
  chat('#noinfo and #lead'),
  chat('this will #fail'),
  chat('hello', { Authorization: 'Bearer gsk_invalid_key' }),
  chat('hello', { 'x-api-key': 'sk-ant-invalid' }, ANTHROPIC),
  chat('#lead', { 'x-api-key': 'sk-ant-ok' }, ANTHROPIC),
  chat('hello', { 'api-key': 'invalid' }, 'https://x.openai.azure.com/openai/deployments/d/chat/completions'),
  { method: 'POST', url: GROQ, headers: {}, body: JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: '#noinfo' }] }] }) },
  { method: 'POST', url: GROQ, headers: {}, body: 'not json' },
  { method: 'POST', url: GROQ, headers: {}, body: JSON.stringify({ model: 42, messages: 'x' }) },
  ...[...conformanceSite().keys()].map((url) => ({ method: 'GET', url, headers: {}, body: null })),
  { method: 'GET', url: 'https://example.ae/villas', headers: {}, body: null, maxBytes: 40 },
  { method: 'GET', url: 'https://example.ae/nope', headers: {}, body: null },
  { method: 'GET', url: 'https://www.example.ae/', headers: {}, body: null },
  { method: 'GET', url: 'https://api.groq.com/openai/v1/models', headers: { Authorization: 'Bearer gsk_ok' }, body: null },
  { method: 'GET', url: 'https://api.anthropic.com/v1/models', headers: { 'x-api-key': 'invalid' }, body: null },
  { method: 'GET', url: 'https://generativelanguage.googleapis.com/v1beta/models?key=abc', headers: {}, body: null },
];

const PHP_SCRIPT = String.raw`<?php
// Runs tools/conformance-server.php's ConformanceTransport and constants for the cases on stdin.
$state = getenv('YUZU_CONFORMANCE_STATE');
ob_start();
include $argv[1] . '/tools/conformance-server.php';
ob_end_clean();
$cases = json_decode((string) file_get_contents('php://stdin'), true);
$dir = $state . '/run';
@mkdir($dir, 0700, true);
file_put_contents($dir . '/outbound.jsonl', '');
$t = new ConformanceTransport($dir);
$out = [];
foreach ($cases as $c) {
    $r = $c['method'] === 'POST'
        ? $t->post($c['url'], $c['headers'] ?: [], (string) $c['body'], 5, 30)
        : (isset($c['maxBytes']) ? $t->get($c['url'], $c['headers'] ?: [], 5, 30, $c['maxBytes']) : $t->get($c['url'], $c['headers'] ?: [], 5, 30));
    $out[] = ['status' => $r['status'], 'headers' => $r['headers'], 'body' => base64_encode($r['body'])];
}
$log = [];
foreach (file($dir . '/outbound.jsonl', FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
    $log[] = json_decode($line, true);
}
$site = [];
foreach (conformance_site() as $url => $p) {
    $site[] = ['url' => $url, 'status' => $p['status'], 'type' => $p['type'], 'body' => base64_encode($p['body'])];
}
echo json_encode([
    'answers' => $out,
    'log' => $log,
    'site' => $site,
    'secret' => CONFORMANCE_SECRET,
    'ip' => CONFORMANCE_PUBLIC_IP,
    'keys' => CONFORMANCE_DEFAULT_KEYS,
    'config' => conformance_default_config(),
    'setup_code' => (new Yuzu\Support\Crypto(CONFORMANCE_SECRET))->setupCode(),
]);
`;

/** @param {string} b64 */
const bytesOf = (b64) => Buffer.from(b64, 'base64').toString('utf8');

test('the fixture site, mock providers, model lists and outbound log match tools/conformance-server.php', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-conf-fixture-'));
  try {
    const script = join(dir, 'run.php');
    writeFileSync(script, PHP_SCRIPT);
    const raw = execFileSync(/** @type {string} */ (php), ['-d', 'display_errors=stderr', script, REPO_DIR], {
      input: JSON.stringify(CASES),
      encoding: 'utf8',
      env: { ...process.env, YUZU_CONFORMANCE_STATE: dir },
      maxBuffer: 16 * 1024 * 1024,
    });
    const want = JSON.parse(raw);

    // Constants
    assert.equal(CONFORMANCE_SECRET, want.secret);
    assert.equal(CONFORMANCE_PUBLIC_IP, want.ip);
    assert.deepEqual(CONFORMANCE_DEFAULT_KEYS, want.keys);
    assert.deepEqual(defaultConfig(), want.config);

    // The site, byte for byte
    const site = [...conformanceSite()].map(([url, p]) => ({ url, status: p.status, type: p.type, body: Buffer.from(p.body, 'utf8').toString('base64') }));
    assert.deepEqual(site, want.site);

    // Every answer: same status and headers; same bytes for pages, same JSON value for JSON
    /** @type {unknown[]} */
    const log = [];
    CASES.forEach((c, i) => {
      const got = fakeExchange(c);
      log.push(got.log);
      const w = want.answers[i];
      const where = `${c.method} ${c.url} #${i}`;
      assert.equal(got.status, w.status, where);
      assert.deepEqual(got.headers, w.headers, where);
      if (got.headers['content-type'] === 'application/json') {
        assert.deepEqual(JSON.parse(got.body), JSON.parse(bytesOf(w.body)), where);
      } else {
        assert.equal(got.body, bytesOf(w.body), where);
      }
    });
    assert.deepEqual(log, want.log);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the setup code of the fixed secret is the PHP server\'s', { skip }, async () => {
  const out = execFileSync(/** @type {string} */ (php), ['-r', `require $argv[1]; echo (new Yuzu\\Support\\Crypto('${CONFORMANCE_SECRET}'))->setupCode();`, join(REPO_DIR, 'packages/php-core/autoload.php')], { encoding: 'utf8' });
  assert.equal(await (await Crypto.create(CONFORMANCE_SECRET)).setupCode(), out);
});

test('reset state: config and keys read as PHP reads them', () => {
  assert.deepEqual(resetState({}), { config: {}, keys: CONFORMANCE_DEFAULT_KEYS });
  assert.deepEqual(resetState(null), { config: {}, keys: CONFORMANCE_DEFAULT_KEYS });
  assert.deepEqual(resetState({ keys: {} }), { config: {}, keys: {} });
  assert.deepEqual(resetState({ config: 'x', keys: 'y' }), { config: {}, keys: CONFORMANCE_DEFAULT_KEYS });
  assert.deepEqual(resetState({ config: { limits: { per_ip_hour: 2 } }, keys: { anthropic: { key: 'sk-ant-1' } } }), {
    config: { limits: { per_ip_hour: 2 } },
    keys: { anthropic: { key: 'sk-ant-1' } },
  });
});

test('host config merge: objects key by key, lists and scalars replace', () => {
  assert.deepEqual(mergeConfig(defaultConfig(), { site: { name: 'X' }, ai: { chain: [{ provider: 'groq' }] } }), {
    site: { name: 'X', url: 'https://example.ae', description: 'A fixture site for the Yuzu conformance suite.' },
    ai: { chain: [{ provider: 'groq' }] },
  });
  assert.deepEqual(mergeConfig({ a: [1, 2, 3] }, { a: [9] }), { a: [9] });
  assert.deepEqual(mergeConfig({ a: { b: 1 } }, JSON.parse('{"__proto__": {"x": 1}, "a": {"c": 2}}')), { a: { b: 1, c: 2 } });
  assert.equal(/** @type {any} */ ({}).x, undefined);
});

test('instance table prefixes: t + 8 hex of sha256(instance) + _', async () => {
  assert.equal(await instancePrefix('default'), 't37a8eec1_');
  assert.match(await instancePrefix('t123-1-ab12cd'), /^t[0-9a-f]{8}_$/);
});
