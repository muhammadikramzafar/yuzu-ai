// @ts-check
/**
 * Live crypto round trip between the cores (spec/v0.3.md 8.3 item 2, interop.yml job
 * crypto-roundtrip): PHP encrypts and blind-indexes 200 random strings under a random secret, Node
 * decrypts and re-indexes them; Node encrypts 200 of its own and PHP decrypts them.
 * Needs PHP (YUZU_PHP or php on the PATH); skipped without it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Crypto } from '../../src/support/crypto.js';
import { phpAvailable, runPhp, NO_PHP } from './support.js';

const skip = phpAvailable() ? false : NO_PHP;

/**
 * Random text of min..max code points from ASCII, Arabic, CJK and astral ranges.
 * @param {number} min
 * @param {number} max
 */
function randomText(min, max) {
  const ranges = [[0x20, 0x7e], [0x0600, 0x06ff], [0x4e00, 0x4e80], [0x1f600, 0x1f64f], [0x1d100, 0x1d1ff], [0x00a0, 0x00ff], [0x0a, 0x0a]];
  const len = min + Math.floor(Math.random() * (max - min + 1));
  let s = '';
  for (let i = 0; i < len; i++) {
    const [lo, hi] = ranges[Math.floor(Math.random() * ranges.length)];
    s += String.fromCodePoint(lo + Math.floor(Math.random() * (hi - lo + 1)));
  }
  return s;
}

test('PHP encrypts and blind-indexes 200 random strings; Node decrypts and re-indexes them', { skip }, async () => {
  const secret = Crypto.generateSecret();
  const c = await Crypto.create(secret);
  const items = runPhp('crypto-roundtrip.php', { secret, mode: 'encrypt', count: 200 });
  assert.equal(items.length, 200);
  assert.ok(items.some((/** @type {any} */ i) => [...i.plain].length === 5000));
  for (const item of items) {
    // like PHP: an encrypted empty string has no ciphertext byte and decrypts to null
    assert.equal(await c.decrypt(item.stored, item.context), item.plain === '' ? null : item.plain, item.stored.slice(0, 40));
    assert.equal(await c.blindIndex(item.field, item.plain), item.blind);
    assert.equal(await c.decrypt(item.stored, item.context + 'x'), null, 'the context is authenticated');
  }
});

test('Node encrypts and blind-indexes 200 random strings; PHP decrypts and re-indexes them', { skip }, async () => {
  const secret = Crypto.generateSecret();
  const c = await Crypto.create(secret);
  const items = [];
  for (let i = 0; i < 200; i++) {
    const plain = i === 0 ? 'x' : i === 1 ? randomText(5000, 5000) : randomText(1, 5000);
    const context = randomText(0, 30);
    const field = ['phone', 'email', 'name', randomText(1, 8)][i % 4];
    items.push({ plain, context, field, stored: await c.encrypt(plain, context), blind: await c.blindIndex(field, plain) });
  }
  const back = runPhp('crypto-roundtrip.php', { secret, mode: 'decrypt', items });
  assert.equal(back.length, 200);
  back.forEach((/** @type {any} */ r, /** @type {number} */ i) => {
    assert.equal(r.plain, items[i].plain, `item ${i}`);
    assert.equal(r.blind, items[i].blind, `item ${i}`);
  });
});
