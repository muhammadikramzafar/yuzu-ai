// @ts-check
/**
 * Live bcrypt interop (spec/v0.3.md 8.2): hashes made by PHP's password_hash() verify in Node, and
 * hashes made by Node verify in PHP's password_verify(), across costs and with long, multi-byte
 * passwords. Needs PHP (YUZU_PHP or php on the PATH); skipped without it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash, verify } from '../../src/support/bcrypt.js';
import { phpAvailable, runPhp, NO_PHP } from './support.js';

const skip = phpAvailable() ? false : NO_PHP;
const SECRET = 'c0f0e2a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d';

/** Passwords: short, 72-byte boundaries, long, Arabic, emoji, quotes and controls. */
const PASSWORDS = [
  'correct horse battery',
  'x',
  'a'.repeat(71),
  'b'.repeat(72),
  'c'.repeat(73),
  'd'.repeat(4096),
  'س'.repeat(36),
  'a'.repeat(71) + 'سارة',
  'كلمة مرور طويلة جدا 😀🇦🇪 𝄞',
  'pässwörd-ü',
  'tab\tnew\nline "quote" \\ back',
  '😀'.repeat(40),
];

/**
 * @param {object[]} ops
 * @returns {any[]}
 */
const php = (ops) => runPhp('auth.php', { secret: SECRET, db: { sqlite: ':memory:' }, ops });

test('password_hash() hashes from PHP verify in Node, at costs 4 to 12', { skip }, async () => {
  const costs = [4, 5, 6, 7, 8, 9, 10, 11, 12];
  const cases = PASSWORDS.map((password, i) => ({ password, cost: costs[i % costs.length] }));
  const hashes = php(cases.map((c) => ({ op: 'hash', password: c.password, cost: c.cost })));
  for (let i = 0; i < cases.length; i++) {
    const h = hashes[i].hash;
    assert.match(h, /^\$2y\$\d\d\$[./A-Za-z0-9]{53}$/);
    assert.equal(Number(h.slice(4, 6)), cases[i].cost);
    assert.equal(await verify(cases[i].password, h), true, `${cases[i].password.slice(0, 20)} cost ${cases[i].cost}`);
    assert.equal(await verify(cases[i].password + '!', h), [...new TextEncoder().encode(cases[i].password)].length >= 72, 'past 72 bytes nothing counts');
    assert.equal(await verify('wrong ' + cases[i].password, h), false);
  }
});

test('Node hashes verify in PHP\'s password_verify, at costs 4 to 12', { skip }, async () => {
  const costs = [4, 5, 6, 7, 8, 9, 10, 11, 12];
  const cases = await Promise.all(PASSWORDS.map(async (password, i) => ({ password, hash: await hash(password, costs[i % costs.length]) })));
  const ops = cases.flatMap((c) => [
    { op: 'verify', password: c.password, hash: c.hash },
    { op: 'verify', password: 'wrong ' + c.password, hash: c.hash },
  ]);
  const answers = php(ops);
  for (let i = 0; i < cases.length; i++) {
    assert.equal(answers[2 * i].ok, true, `PHP verifies Node's hash of ${cases[i].password.slice(0, 20)}`);
    assert.equal(answers[2 * i + 1].ok, false);
  }
});
