// @ts-check
// spec/v0.3.md 3.2 and 19 item 36: V8 has no backtracking limit, so every exported pattern and
// every package-F function that runs a regex on untrusted input must stay fast on 100 KB
// adversarial strings (budget: 50 ms per call).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PACKAGE_DIR, TEST_SECRET } from './support.js';
import { PCRE, phpInt, phpFloat, phpIsNumeric, phpValidateInt, phpValidateFloat, phpValidateBool, phpTrim, phpExplode } from '../src/support/php.js';
import { phpJsonDecode } from '../src/support/json.js';
import { phpBase64DecodeStrict } from '../src/support/bytes.js';
import { inetPton, phpValidateIp, unmapIpv4 } from '../src/support/inet.js';
import { IpGuard } from '../src/support/ip-guard.js';
import { phpValidateEmail } from '../src/support/email.js';
import { Text } from '../src/support/text.js';
import { Crypto } from '../src/support/crypto.js';
import { parseQuery, YuzuRequest } from '../src/http/request.js';
import { CallContext } from '../src/ai/call-context.js';

const BUDGET_MS = 50;
const N = 100_000;

/** Adversarial inputs: long runs of the characters patterns repeat on, with a failing tail. */
const INPUTS = [
  'a'.repeat(N), 'a'.repeat(N) + '!', ' '.repeat(N) + 'x', '\n'.repeat(N), '\t '.repeat(N / 2) + '\0',
  '/'.repeat(N), '/' + 'a'.repeat(N), '.'.repeat(N), 'a.'.repeat(N / 2) + '@', '"a"."'.repeat(N / 5),
  '@'.repeat(N), 'a@'.repeat(N / 2), '[[lead'.repeat(N / 6), ' [[lead]] '.repeat(N / 10), ':'.repeat(N),
  '1:'.repeat(N / 2), '1.'.repeat(N / 2), '9'.repeat(N), '-'.repeat(N) + 'e', '1e'.repeat(N / 2),
  '&a[]='.repeat(N / 6), 'a['.repeat(N / 2), '%'.repeat(N), '['.repeat(N), '{"a":'.repeat(N / 5),
  'مرحبا '.repeat(N / 6), ' '.repeat(N) + 'x', '​﻿'.repeat(N / 2), '😀'.repeat(N / 2), '\x07'.repeat(N),
  'http://' + 'a'.repeat(N), 'http://a:' + '1'.repeat(N), '//' + '@'.repeat(N), 'x'.repeat(N) + '==',
];

/**
 * @param {string} name
 * @param {(s: string) => unknown} fn
 */
async function timed(name, fn) {
  for (const input of INPUTS) {
    let best = Infinity;
    for (let i = 0; i < 2 && best > BUDGET_MS; i++) {
      const t = performance.now();
      await fn(input);
      best = Math.min(best, performance.now() - t);
    }
    assert.ok(best <= BUDGET_MS, `${name} took ${best.toFixed(1)} ms on ${JSON.stringify(input.slice(0, 20))}… (${input.length} chars)`);
  }
}

/** Every RegExp exported by a module under src/ (except the runtime-specific folders). */
async function exportedPatterns() {
  /** @param {string} dir @returns {string[]} */
  const walk = (dir) => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
  /** @type {[string, RegExp][]} */
  const out = [];
  for (const file of walk(join(PACKAGE_DIR, 'src'))) {
    if (/[\/](runtime[\/](node|worker)|adapters)[\/]/.test(file)) {
      continue;
    }
    const mod = await import(pathToFileURL(file).href);
    for (const [k, v] of Object.entries(mod)) {
      if (v instanceof RegExp) {
        out.push([`${file.slice(PACKAGE_DIR.length)}:${k}`, v]);
      }
    }
  }
  return out;
}

test('every exported RegExp under src/ is fast on 100 KB adversarial strings', async () => {
  const patterns = await exportedPatterns();
  assert.ok(patterns.length > 0);
  for (const [name, re] of patterns) {
    await timed(name, (s) => new RegExp(re.source, re.flags.replace('g', '')).test(s));
  }
});

test('PCRE class fragments are fast inside typical patterns', async () => {
  for (const [k, v] of Object.entries(PCRE)) {
    const src = k.endsWith('_CHARS') ? `^[${v}]+` : `^(?:${v})+`;
    await timed(`PCRE.${k}`, (s) => new RegExp(src + '$', 'u').test(s));
  }
});

test('package F functions that run regexes on untrusted input are fast', async () => {
  const crypto = await Crypto.create(TEST_SECRET);
  /** @type {[string, (s: string) => unknown][]} */
  const fns = [
    ['phpInt', phpInt], ['phpFloat', phpFloat], ['phpIsNumeric', phpIsNumeric], ['phpValidateInt', (s) => phpValidateInt(s)],
    ['phpValidateFloat', phpValidateFloat], ['phpValidateBool', phpValidateBool], ['phpTrim', (s) => phpTrim(s, ' a..z')],
    ['phpExplode', (s) => phpExplode('a', s, 3)], ['phpJsonDecode', phpJsonDecode], ['phpBase64DecodeStrict', phpBase64DecodeStrict],
    ['inetPton', inetPton], ['phpValidateIp', phpValidateIp], ['unmapIpv4', unmapIpv4], ['IpGuard.isPrivate', (s) => IpGuard.isPrivate(s)],
    ['phpValidateEmail', phpValidateEmail], ['Text.clean', (s) => Text.clean(s)], ['Text.validPage', (s) => Text.validPage(s)],
    ['Text.isArabic', (s) => Text.isArabic(s)], ['Text.lang', (s) => Text.lang(s)], ['Text.stripLead', (s) => Text.stripLead(s)],
    ['Text.stripNoInfo', (s) => Text.stripNoInfo(s)], ['Text.origin', (s) => Text.origin(s)], ['parseQuery', parseQuery],
    ['YuzuRequest.json', (s) => new YuzuRequest({ method: 'POST', path: '/', body: s }).json()],
    ['Crypto.setupCodeMatches', (s) => crypto.setupCodeMatches(s)], ['Crypto.hashIp', (s) => crypto.hashIp(s)],
    ['CallContext', (s) => { try { return new CallContext(null, s, 'chat'); } catch { return null; } }],
  ];
  for (const [name, fn] of fns) {
    await timed(name, fn);
  }
});
