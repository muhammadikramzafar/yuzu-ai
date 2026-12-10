// @ts-check
/**
 * Crypto (spec/v0.3.md 8.1), non-bcrypt parts. Vectors in crypto-php-vectors.json were produced
 * by PHP 8.2 from packages/php-core; spec/fixtures/crypto.json (N1) supersedes them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Crypto } from '../src/support/crypto.js';
import { InvalidArgumentError } from '../src/support/errors.js';
import { fromHex } from '../src/support/bytes.js';

const V = JSON.parse(readFileSync(new URL('./crypto-php-vectors.json', import.meta.url), 'utf8'));
const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/**
 * IV source returning a fixed IV.
 * @param {string} hex
 * @returns {(n: number) => Uint8Array}
 */
const fixedIv = (hex) => () => /** @type {Uint8Array} */ (fromHex(hex));

/**
 * Random text of `len` code points mixing ASCII, Arabic and astral characters.
 * @param {number} len
 */
function randomText(len) {
  const pool = ['a', 'Z', '0', ' ', '\n', 'س', 'ا', 'ر', 'ة', 'م', '😀', '𝄞', '🇦', '€', '日', ' ', '\u0000'];
  let s = '';
  for (let i = 0; i < len; i++) {
    s += pool[Math.floor(Math.random() * pool.length)];
  }
  return s;
}

test('vectors: hkdf keys', async () => {
  const c = await Crypto.create(V.secret);
  for (const v of V.hkdf) {
    assert.equal(await c.derivedKeyHex(v.purpose), v.key_hex, v.purpose);
  }
});

test('vectors: encrypt with a fixed iv matches PHP, and PHP values decrypt', async () => {
  const c = await Crypto.create(V.secret);
  for (const v of V.encrypt) {
    const fixed = await Crypto.create(V.secret, { iv: fixedIv(v.iv_hex) });
    assert.equal(await fixed.encrypt(v.plain, v.context), v.stored, `encrypt ${v.context}`);
    assert.equal(await c.decrypt(v.stored, v.context), v.decrypts_to, `decrypt ${v.context}`);
  }
  assert.ok(V.encrypt.some((/** @type {any} */ v) => v.plain.length >= 4000));
});

test('vectors: decrypt (null cases, padding and whitespace)', async () => {
  const c = await Crypto.create(V.secret);
  for (const v of V.decrypt) {
    assert.equal(await c.decrypt(v.stored, v.context), v.plain, JSON.stringify(v.stored.slice(0, 60)));
  }
});

test('vectors: blind index, hmac, webhook key and signature', async () => {
  const c = await Crypto.create(V.secret);
  for (const v of V.blind_index) {
    assert.equal(await c.blindIndex(v.field, v.value), v.hex, `${v.field}:${v.value}`);
  }
  for (const v of V.hmac) {
    assert.equal(await c.hmac(v.purpose, v.data), v.hex, v.purpose);
  }
  assert.equal(await c.webhookKey(), V.webhook_key);
  for (const v of V.webhook_sign) {
    assert.equal(await Crypto.sign(v.key, v.timestamp, v.delivery, v.body), v.hex, v.key);
  }
  // empty key: PHP hash_hmac accepts it, WebCrypto would refuse a zero-length key
  assert.match(await Crypto.sign('', '0', '', ''), /^[0-9a-f]{64}$/);
});

test('vectors: hash ip (with the IPv4-mapped rule of section 22 item 2)', async () => {
  const c = await Crypto.create(V.secret);
  for (const v of V.hash_ip) {
    assert.equal(await c.hashIp(v.ip), v.hex, JSON.stringify(v.ip));
  }
});

test('vectors: setup code and matches', async () => {
  const c = await Crypto.create(V.secret);
  assert.equal(await c.setupCode(), V.setup_code);
  assert.match(V.setup_code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  for (const v of V.setup_code_matches) {
    assert.equal(await c.setupCodeMatches(v.input), v.ok, JSON.stringify(v.input));
  }
});

test('vectors: mask', () => {
  for (const v of V.mask) {
    assert.equal(Crypto.mask(v.key), v.masked, v.key);
  }
});

test('round trips with random ivs: Arabic, astral, 0 to 5000 chars', async () => {
  const c = await Crypto.create(Crypto.generateSecret());
  const lengths = [1, 2, 15, 16, 17, 100, 1000, 4096, 5000];
  for (let i = 0; i < 20; i++) {
    lengths.push(Math.floor(Math.random() * 5001));
  }
  for (const len of lengths) {
    const plain = randomText(len);
    const ctx = randomText(len % 7);
    const enc = await c.encrypt(plain, ctx);
    assert.match(enc, /^v1:[A-Za-z0-9+/]+={0,2}$/);
    assert.equal(await c.decrypt(enc, ctx), plain, `len ${len}`);
  }
  // like PHP: an encrypted empty string has no ciphertext byte, so it fails the 29-byte check
  assert.equal(await c.decrypt(await c.encrypt(''), ''), null);
  // random IVs: the same plaintext encrypts differently
  assert.notEqual(await c.encrypt('x'), await c.encrypt('x'));
});

test('tamper, wrong context and wrong secret give null', async () => {
  const c = await Crypto.create(TEST_SECRET);
  const enc = await c.encrypt('gsk_secret_value', 'keys.groq.key');
  const raw = /** @type {string} */ (enc.slice(3));
  const bytes = Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0));
  for (const at of [0, 11, 12, 27, 28, bytes.length - 1]) {
    const t = bytes.slice();
    t[at] ^= 0x80;
    assert.equal(await c.decrypt('v1:' + btoa(String.fromCharCode(...t)), 'keys.groq.key'), null, `byte ${at}`);
  }
  assert.equal(await c.decrypt(enc, 'keys.groq.account'), null);
  assert.equal(await c.decrypt(enc), null);
  assert.equal(await (await Crypto.create('z'.repeat(64))).decrypt(enc, 'keys.groq.key'), null);
  assert.equal(await c.decrypt(enc, 'keys.groq.key'), 'gsk_secret_value');
});

test('instances are cached per secret unless an iv source is passed', async () => {
  const s = Crypto.generateSecret();
  assert.match(s, /^[0-9a-f]{64}$/);
  assert.notEqual(s, Crypto.generateSecret());
  const a = await Crypto.create(s);
  assert.equal(await Crypto.create(s), a);
  assert.notEqual(await Crypto.create(Crypto.generateSecret()), a);
  const iv = fixedIv('000102030405060708090a0b');
  const b = await Crypto.create(s, { iv });
  assert.notEqual(b, a);
  assert.notEqual(await Crypto.create(s, { iv }), b);
  assert.equal(await Crypto.create(s), a);
});

test('a secret of 32 bytes is accepted; byte length counts, not code units', async () => {
  await Crypto.create('x'.repeat(32));
  await Crypto.create('س'.repeat(16)); // 16 code units, 32 bytes
  await assert.rejects(Crypto.create('x'.repeat(31)), InvalidArgumentError);
});

// Ported from packages/php-core/tests/TextTest.php

test('crypto round trip, tamper and wrong secret', async () => {
  const c = await Crypto.create(TEST_SECRET);
  const enc = await c.encrypt('gsk_secret_value');
  assert.ok(!enc.includes('gsk_secret_value'));
  assert.equal(await c.decrypt(enc), 'gsk_secret_value');

  const tampered = enc.slice(0, -2) + (enc.slice(-2) === 'AA' ? 'BB' : 'AA');
  assert.equal(await c.decrypt(tampered), null);
  assert.equal(await (await Crypto.create('z'.repeat(64))).decrypt(enc), null);
  assert.equal(await c.decrypt('plain text'), null);
});

test('crypto rejects a short secret and masks keys', async () => {
  await assert.rejects(Crypto.create('short'), InvalidArgumentError);
  assert.throws(() => new Crypto('short'), {
    name: 'InvalidArgumentError',
    message: 'Yuzu: the secret must be at least 32 characters (use Crypto::generateSecret())',
  });
  assert.equal(Crypto.mask('gsk_abcdefghijklmnopqrstuvwxyz'), '…wxyz');
  assert.equal(Crypto.mask('abcd'), '••••');
});

test('ip hash is stable, keyed and not the ip', async () => {
  const c = await Crypto.create(TEST_SECRET);
  assert.equal(await c.hashIp('1.2.3.4'), await c.hashIp('1.2.3.4'));
  assert.notEqual(await c.hashIp('1.2.3.4'), await c.hashIp('1.2.3.5'));
  assert.notEqual(await c.hashIp('1.2.3.4'), await (await Crypto.create('y'.repeat(64))).hashIp('1.2.3.4'));
  assert.ok(!(await c.hashIp('1.2.3.4')).includes('1.2.3.4'));
});
