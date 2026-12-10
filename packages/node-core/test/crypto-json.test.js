// @ts-check
/**
 * Crypto against spec/fixtures/crypto.json (spec/v0.3.md 8.3 item 1), the vectors the PHP core
 * generates with tools/crypto-vectors.php and tests with tests/CryptoVectorsTest.php. bcrypt is in
 * bcrypt.test.js and the session cookies in password-auth.test.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Crypto } from '../src/support/crypto.js';
import { fromHex } from '../src/support/bytes.js';
import { loadFixture } from './support.js';

const V = loadFixture('crypto.json');

test('crypto.json: hkdf keys', async () => {
  const c = await Crypto.create(V.secret);
  assert.ok(V.hkdf.length >= 6);
  for (const v of V.hkdf) {
    assert.equal(await c.derivedKeyHex(v.purpose), v.key_hex, v.purpose);
  }
});

test('crypto.json: encrypt with a fixed iv gives PHP\'s stored string, and PHP\'s values decrypt', async () => {
  const c = await Crypto.create(V.secret);
  for (const v of V.encrypt) {
    const fixed = await Crypto.create(V.secret, { iv: () => /** @type {Uint8Array} */ (fromHex(v.iv_hex)) });
    assert.equal(await fixed.encrypt(v.plain, v.context), v.stored, `encrypt ${v.context}`);
    assert.equal(await c.decrypt(v.stored, v.context), v.decrypts_to, `decrypt ${v.context}`);
  }
  assert.ok(V.encrypt.some((/** @type {any} */ v) => new TextEncoder().encode(v.plain).length >= 4000), 'a 4000-byte value');
  assert.ok(V.encrypt.some((/** @type {any} */ v) => /\p{Script=Arabic}/u.test(v.plain)), 'an Arabic value');
});

test('crypto.json: decrypt, including every null case and PHP\'s base64 edge cases', async () => {
  const c = await Crypto.create(V.secret);
  assert.ok(V.decrypt.filter((/** @type {any} */ v) => v.plain === null).length >= 10);
  for (const v of V.decrypt) {
    assert.equal(await c.decrypt(v.stored, v.context), v.plain, JSON.stringify(v.stored.slice(0, 60)) + ' ' + v.context);
  }
});

test('crypto.json: blind index, hmac, webhook key and signature', async () => {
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
});

test('crypto.json: hash ip, with the IPv4-mapped rule in both cores (section 22 item 2)', async () => {
  const c = await Crypto.create(V.secret);
  /** @type {Record<string, string>} */
  const byIp = {};
  for (const v of V.hash_ip) {
    assert.equal(await c.hashIp(v.ip), v.hex, JSON.stringify(v.ip));
    byIp[v.ip] = v.hex;
  }
  assert.equal(byIp['::ffff:203.0.113.9'], byIp['203.0.113.9']);
  assert.equal(byIp['::FFFF:cb00:7109'], byIp['203.0.113.9']);
  assert.notEqual(byIp['::203.0.113.9'], byIp['203.0.113.9']);
});

test('crypto.json: setup code and its matching rules', async () => {
  const c = await Crypto.create(V.secret);
  assert.equal(await c.setupCode(), V.setup_code);
  for (const v of V.setup_code_matches) {
    assert.equal(await c.setupCodeMatches(v.input), v.ok, JSON.stringify(v.input));
  }
});

test('crypto.json: mask', () => {
  for (const v of V.mask) {
    assert.equal(Crypto.mask(v.key), v.masked, v.key);
  }
});
