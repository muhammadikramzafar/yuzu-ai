// @ts-check
/**
 * IpGuard: every case of spec/fixtures/ip.json (generated from the PHP core by
 * tools/fixtures/ip.php), plus the pure IpGuard assertions of packages/php-core/tests/WebhookSecurityTest.php.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IpGuard } from '../src/support/ip-guard.js';

/** @type {{ is_private: { ip: string, private: boolean }[] }} */
const fixtures = JSON.parse(readFileSync(new URL('../../../spec/fixtures/ip.json', import.meta.url), 'utf8'));

test('ip.json: isPrivate and isPublic match the PHP core', () => {
  assert.ok(fixtures.is_private.length > 100);
  for (const c of fixtures.is_private) {
    assert.equal(IpGuard.isPrivate(c.ip), c.private, JSON.stringify(c.ip));
    assert.equal(IpGuard.isPublic(c.ip), !c.private, JSON.stringify(c.ip));
  }
});

test('ip guard: IPv6 forms that carry loopback or private IPv4, 6to4, Teredo and reserved ranges', () => {
  for (const ip of ['::127.0.0.1', '::ffff:0:127.0.0.1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:0:8.8.8.8', '::8.8.8.8',
    '2002:7f00:1::', '2002:0808:0808::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001::1', '64:ff9b::8.8.8.8', '64:ff9b:1::1',
    '100::1', 'fec0::1', 'fe80::1%eth0', '::', '::1', 'ff02::1', '192.0.2.1', '198.51.100.7', '203.0.113.9', '255.255.255.255',
    '[::1]', 'not an ip', '']) {
    assert.equal(IpGuard.isPrivate(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '93.184.216.34', '::ffff:8.8.8.8', '2001:4860:4860::8888', '2606:4700::1111', '[2606:4700::1111]']) {
    assert.equal(IpGuard.isPrivate(ip), false, ip);
    assert.equal(IpGuard.isPublic(ip), true, ip);
  }
});

test('ip guard: glibc forms (Linux PHP) reject leading zeros in an embedded IPv4, so they are private', () => {
  // The Windows PHP build accepts these; the contract follows glibc (spec/v0.3.md 3.2).
  for (const ip of ['::ffff:01.2.3.4', '::1.02.3.4', '2002::01.2.3.4', '::1.2.3.004']) {
    assert.equal(IpGuard.isPrivate(ip), true, ip);
  }
});

test('ip guard: non-string input is private', () => {
  assert.equal(IpGuard.isPrivate(/** @type {any} */ (null)), true);
  assert.equal(IpGuard.isPrivate(/** @type {any} */ (12345)), true);
});
