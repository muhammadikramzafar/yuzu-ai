// @ts-check
// Port of EndpointGuardTest (packages/php-core/tests/EndpointGuardTest.php, spec/v0.2.md 1.7),
// plus Node-only runtime cases (spec/v0.3.md 5.4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EndpointGuard } from '../src/providers/endpoint-guard.js';

/**
 * @param {string[]} ips
 * @param {boolean} [allowPrivate]
 * @param {boolean} [dev]
 * @param {Partial<{ pinning: boolean, privateEgress: boolean }>} [capabilities]
 */
function p2Guard(ips, allowPrivate = false, dev = false, capabilities = {}) {
  return new EndpointGuard(allowPrivate, dev, () => ips, capabilities);
}

test('guard: https public ok', async () => {
  assert.equal(await p2Guard(['93.184.216.34']).check('https://llm.example.com/v1/'), null);
  assert.equal(await p2Guard(['93.184.216.34']).check('https://llm.example.com/v1'), null, 'trailing slash added');
  assert.equal(EndpointGuard.normalise(' https://llm.example.com/v1 '), 'https://llm.example.com/v1/');
  assert.equal(EndpointGuard.normalise('https://llm.example.com'), 'https://llm.example.com/');
});

test('guard: http public refused', async () => {
  assert.equal(await p2Guard(['93.184.216.34']).check('http://llm.example.com/v1/'), 'not https');
  assert.equal(await p2Guard(['93.184.216.34'], true, true).check('http://llm.example.com/v1/'), 'not https');
  assert.equal(await p2Guard(['93.184.216.34']).check('ftp://llm.example.com/'), 'not https');
  assert.equal(await p2Guard(['93.184.216.34']).check('https://llm.example.com/' + 'a'.repeat(300)), 'not https');
});

test('guard: http localhost refused without dev, ok in dev', async () => {
  assert.equal(await p2Guard([]).check('http://localhost:11434/v1/'), 'not https');
  assert.equal(await p2Guard([]).check('http://127.0.0.1:11434/v1/'), 'not https');
  assert.equal(await p2Guard([], false, true).check('http://localhost:11434/v1/'), null);
  assert.equal(await p2Guard([], false, true).check('http://127.0.0.1:11434/v1/'), null);
  assert.equal(await p2Guard([], false, true).check('http://[::1]:8000/v1/'), null);
  assert.equal(await p2Guard([], true, false).check('http://localhost:11434/v1/'), null, 'allow_private');
  assert.equal(await p2Guard(['127.0.0.1'], false, true).check('http://evil.localhost/v1/'), 'not https');
});

test('guard: private IP refused, ok with allow_private', async () => {
  for (const ip of ['10.0.0.5', '192.168.1.20', '172.16.0.9', '127.0.0.1', 'fd00::1']) {
    assert.equal(await p2Guard([ip]).check('https://llm.internal/v1/'), 'blocked', ip);
    assert.equal(await p2Guard([ip], true).check('https://llm.internal/v1/'), null, ip + ' with allow_private');
  }
  assert.equal(await p2Guard(['93.184.216.34', '10.0.0.5']).check('https://llm.example.com/v1/'), 'blocked', 'every address must pass');
  assert.equal(await p2Guard([]).check('https://10.0.0.5/v1/'), 'blocked', 'IP literal');
  assert.equal(await p2Guard([]).check('https://localhost/v1/'), 'blocked');
});

test('guard: 169.254.169.254 and fe80:: refused even with allow_private and dev', async () => {
  for (const ip of ['169.254.169.254', 'fe80::1', '::ffff:169.254.169.254']) {
    assert.equal(await p2Guard([ip], true, true).check('https://metadata.example/v1/'), 'blocked', ip);
  }
  assert.equal(await p2Guard([], true, true).check('https://169.254.169.254/latest/'), 'blocked');
  assert.equal(await p2Guard(['0.0.0.0'], true, true).check('https://zero.example/v1/'), 'blocked', 'not a private range');
});

test('guard: credentials and query refused', async () => {
  assert.equal(await p2Guard(['93.184.216.34']).check('https://user:pass@llm.example.com/v1/'), 'credentials in url');
  assert.equal(await p2Guard(['93.184.216.34']).check('https://token@llm.example.com/v1/'), 'credentials in url');
  assert.equal(await p2Guard(['93.184.216.34']).check('https://llm.example.com/v1/?x=1'), 'query or fragment');
  assert.equal(await p2Guard(['93.184.216.34']).check('https://llm.example.com/v1/#a'), 'query or fragment');
});

test('guard: IPv6 mapped private refused', async () => {
  assert.equal(await p2Guard(['::ffff:10.0.0.1']).check('https://llm.example.com/v1/'), 'blocked');
  assert.equal(await p2Guard(['::ffff:127.0.0.1']).check('https://llm.example.com/v1/'), 'blocked');
  assert.equal(await p2Guard(['::ffff:10.0.0.1'], true).check('https://llm.example.com/v1/'), null);
});

test('guard: unresolved refused', async () => {
  assert.equal(await p2Guard([]).check('https://nowhere.example/v1/'), 'unresolved');
});

test('guard: pin options carry the checked addresses', async () => {
  const g = p2Guard(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);
  let o = await g.pin('https://llm.example.com:8443/v1/');
  assert.deepEqual(o.pin, ['llm.example.com:8443:93.184.216.34,[2606:2800:220:1:248:1893:25c8:1946]']);
  const checkIp = /** @type {(ip: string) => boolean} */ (o.checkIp);
  assert.equal(checkIp('93.184.216.34'), true);
  assert.equal(checkIp('93.184.216.35'), false, 'another address');
  assert.equal(checkIp('10.0.0.1'), false);
  await assert.rejects(() => p2Guard(['10.0.0.1']).pin('https://llm.example.com/v1/'), Error);
  // IP literal: nothing to pin, but the address check stays
  o = await p2Guard([]).pin('https://93.184.216.34/v1/');
  assert.equal(Object.hasOwn(o, 'pin'), false);
  const literalCheck = /** @type {(ip: string) => boolean} */ (o.checkIp);
  assert.equal(literalCheck('93.184.216.34'), true);
  assert.equal(literalCheck('93.184.216.1'), false);
});

// Node-only (spec/v0.3.md 5.4): runtime capabilities.

test('guard (Node-only, spec/v0.3.md 5.4): Node runtime pins', async () => {
  const g = p2Guard(['93.184.216.34'], false, false, { pinning: true, privateEgress: true });
  assert.equal(g.pinnable(), true);
  const o = await g.pin('https://llm.example.com/v1/');
  assert.deepEqual(o.pin, ['llm.example.com:443:93.184.216.34']);
  assert.equal(typeof o.checkIp, 'function');
  const viaRuntime = EndpointGuard.forRuntime({ resolve: () => ['10.0.0.5'], capabilities: { pinning: true, privateEgress: true } }, true, false);
  assert.equal(await viaRuntime.check('https://llm.internal/v1/'), null, 'allow_private kept on Node');
});

test('guard (Node-only, spec/v0.3.md 5.4): Worker runtime forces allow_private/dev off, pin() returns {}', async () => {
  const caps = { pinning: false, privateEgress: false };
  const g = p2Guard(['93.184.216.34'], true, true, caps);
  assert.equal(g.pinnable(), true);
  assert.deepEqual(await g.pin('https://llm.example.com/v1/'), {});
  // allow_private and dev are forced off
  assert.equal(await p2Guard(['10.0.0.5'], true, true, caps).check('https://llm.internal/v1/'), 'blocked');
  assert.equal(await p2Guard([], true, true, caps).check('http://localhost:11434/v1/'), 'not https');
  assert.equal(p2Guard([], true, true, caps).ipAllowed('127.0.0.1'), false);
  // the same checks run before pin() returns
  await assert.rejects(() => p2Guard(['10.0.0.5'], true, true, caps).pin('https://llm.internal/v1/'), Error);
  await assert.rejects(() => p2Guard([], true, true, caps).pin('https://nowhere.example/v1/'), Error);
  const viaRuntime = EndpointGuard.forRuntime({ resolve: async () => ['93.184.216.34'], capabilities: caps }, true, true);
  assert.deepEqual(await viaRuntime.pin('https://llm.example.com/v1/'), {});
});

test('guard (Node-only, spec/v0.3.md 5.4): neither pinning nor a closed egress → pin() throws', async () => {
  const g = p2Guard(['93.184.216.34'], false, false, { pinning: false, privateEgress: true });
  assert.equal(g.pinnable(), false);
  assert.equal(await g.check('https://llm.example.com/v1/'), null, 'check() still answers');
  await assert.rejects(() => g.pin('https://llm.example.com/v1/'), /cannot pin/);
});
