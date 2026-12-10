// @ts-check
/**
 * phpValidateEmail(): PHP filter_var($x, FILTER_VALIDATE_EMAIL) without flags. Every expectation
 * below was produced by PHP 8.2 (PCRE2 10.40, JIT) and the port was checked against that PHP on
 * ~40,000 generated addresses (quoted local parts, escapes, IP literals, label and length limits,
 * non-ASCII, and addresses near PCRE's backtrack limit).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phpValidateEmail } from '../src/support/email.js';

/** @type {[string, boolean][]} [address, valid in PHP] */
const CASES = [
  ["a@b.c", true],
  ["A@B.C", true],
  ["a@b", false],
  ["a@b.", false],
  ["a@b.c.", false],
  ["a@-b.c", false],
  ["", false],
  ["@b.c", false],
  ["a@", false],
  ["first.last@example.com", true],
  ["first..last@example.com", false],
  [".a@example.com", false],
  ["a.@example.com", false],
  ["\"a b\"@example.com", false],
  ["\"a\\\"b\"@example.com", true],
  ["\"a\\\\b\"@example.com", true],
  ["\"a\"b@example.com", false],
  ["\"a\".b@example.com", true],
  ["a.\"b\"@example.com", true],
  ["\"\u0001\"@example.com", true],
  ["\"\"@example.com", true],
  ["\"\t\"@example.com", false],
  ["\"\r\"@example.com", false],
  ["\"\u00e9\"@example.com", false],
  ["\u00e9@example.com", false],
  ["a@\u00e9.com", false],
  ["x+tag@example.com", true],
  ["a!#$%&'*+/=?^_`{|}~-@example.com", true],
  ["(c)a@example.com", false],
  ["a b@example.com", false],
  ["a@b@example.com", false],
  ["\"a@b\"@example.com", true],
  ["\"\\\u0080\"@example.com", false],
  ["\"a\u0000\"@example.com", false],
  ["\"\\\u0000\"@example.com", true],
  ["a@ex-ample.com", true],
  ["a@ex--ample.com", true],
  ["a@-ex.com", false],
  ["a@ex-.com", false],
  ["a@ex..com", false],
  ["a@.ex.com", false],
  ["a@ex.c0m", true],
  ["a@ex.0com", false],
  ["a@ex.1", false],
  ["a@1.2.3.4", false],
  ["a@xn--ls8h.la", true],
  ["a@xn--ls8h.xn--la", true],
  ["a@ex.xn--p1ai", true],
  ["a@ex.xn--", false],
  ["a@xn--.com", false],
  ["a@ex.co--m", true],
  ["a@ex.com-", false],
  ["a@EX.XN--P1AI", true],
  ["a@ex_ample.com", false],
  ["a@localhost", false],
  ["a@[1.2.3.4]", true],
  ["a@[256.1.1.1]", false],
  ["a@[01.2.3.4]", false],
  ["a@[1.2.3]", false],
  ["a@[IPv6:::1]", true],
  ["a@[IPv6:::]", true],
  ["a@[IPv6:1:2:3:4:5:6:7:8]", true],
  ["a@[IPv6:1:2:3:4:5:6:7]", false],
  ["a@[IPv6:1:2:3:4:5:6:7::]", false],
  ["a@[IPv6:1::8]", true],
  ["a@[IPv6:1:2:3:4:5:6::7]", false],
  ["a@[IPv6:1:2:3:4:5:6:7:8:9]", false],
  ["a@[IPv6:::ffff:1.2.3.4]", true],
  ["a@[IPv6:1:2:3:4:5:6:1.2.3.4]", true],
  ["a@[IPv6:1:2:3:4:5::1.2.3.4]", false],
  ["a@[IPv6:12345::1]", false],
  ["a@[ipv6:::1]", true],
  ["a@[IPV6:ABCD::EF]", true],
  ["a@[::1]", false],
  ["a@[IPv6:1::2\r:3:4:5:6:7]", false],
  ["a@b.c\n", false],
  ["a@b.c\r", false],
  [" a@b.c", false],
  ["a@b.c ", false],
  ["xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx@example.com", true],
  ["xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx@example.com", false],
  ["\"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\"@example.com", true],
  ["\"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\"@example.com", true],
  ["\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9@example.com", false],
  ["\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9@example.com", false],
  ["a@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.com", true],
  ["a@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.com", false],
  ["a@com.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", true],
  ["a@com.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", false],
  ["\"a\".\"b\".\"c\".\"d\".\"e\".\"f\".\"g\"@b.c", true],
  ["\"a\".\"b\".\"c\".\"d\".\"e\".\"f\".\"g\".\"h\"@b.c", false],
];

/**
 * A name domain of exactly `bytes` bytes: labels of up to 63 "d"s, then ".com".
 * @param {number} bytes
 * @returns {string}
 */
function domain(bytes) {
  let d = '';
  while (d.length < bytes - 4) {
    d += 'd'.repeat(Math.min(63, bytes - 4 - d.length));
    if (d.length < bytes - 4) {
      d = d.slice(0, -1) + '.';
    }
  }
  return d + '.com';
}

test('addresses as PHP judges them', () => {
  for (const [address, valid] of CASES) {
    assert.equal(phpValidateEmail(address), valid ? address : null, JSON.stringify(address));
  }
});

test('length limits: 320 bytes, and fewer than 255 look-ahead units (PHP)', () => {
  /** @type {[string, boolean][]} */
  const cases = [];
  /** @type {[number, boolean][]} */
  const totals = [[254, true], [255, false], [256, false], [319, false], [320, false], [321, false]];
  for (const local of [60, 64]) {
    for (const [total, valid] of totals) {
      cases.push(['l'.repeat(local) + '@' + domain(total - local - 1), valid]);
    }
  }
  // An escaped pair is one unit: 64 of them fit, and the address can reach the 320-byte limit.
  const escaped = '"' + '\\a'.repeat(64) + '"';
  cases.push([escaped + '@' + domain(189), true], [escaped + '@' + domain(190), false]);
  cases.push(['"' + '\\a'.repeat(63) + '"@' + domain(190), true], [escaped + '@' + domain(188), true]);
  cases.push(['a@' + 'ab.'.repeat(105) + 'c', false], ['a@' + 'a.'.repeat(158) + 'c', false]);
  for (const [address, valid] of cases) {
    assert.equal(phpValidateEmail(address), valid ? address : null, `${address.length} bytes: ${address.slice(0, 40)}…`);
  }
  assert.equal(new TextEncoder().encode(escaped + '@' + domain(189)).length, 320);
});

test('PCRE backtrack limit: PHP rejects valid addresses with many quoted words', () => {
  assert.equal(phpValidateEmail('"a"."b"."c"."d"."e"."f"."g"@b.c'), '"a"."b"."c"."d"."e"."f"."g"@b.c');
  assert.equal(phpValidateEmail('"a"."b"."c"."d"."e"."f"."g"."h"@b.c'), null);
  assert.equal(phpValidateEmail('"a"."b"."c"."d"."e"."f"."g"@' + 'b'.repeat(40) + '.c'), null);
});

test('non-string input converts as filter_var does', () => {
  assert.equal(phpValidateEmail(12345), null);
  assert.equal(phpValidateEmail(1.5), null);
  assert.equal(phpValidateEmail(true), null);
  assert.equal(phpValidateEmail(null), null);
  assert.equal(phpValidateEmail(undefined), null);
  assert.equal(phpValidateEmail(['a@b.c']), null);
  assert.equal(phpValidateEmail({ toString: () => 'a@b.c' }), null);
});

test('adversarial input stays fast (spec/v0.3.md 3.2: 50 ms budget)', () => {
  const bs = '\\';
  const inputs = [
    '"a".'.repeat(79) + '"b"@b.c',
    '"'.repeat(320),
    '"a'.repeat(160),
    ('"' + bs + '"').repeat(106) + '@',
    'a@' + 'a.'.repeat(158) + '-',
    'a@' + 'a-'.repeat(158) + '!',
    'a@' + 'xn--a.'.repeat(52) + '-',
    'a@' + 'xn--'.repeat(79) + '!',
    'a@' + 'a'.repeat(316) + '.',
    'a@' + ('a'.repeat(63) + '.').repeat(4) + '-',
    'a@[IPv6:' + '1:'.repeat(155) + ']',
    'a@[IPv6:' + 'a:'.repeat(4) + '::' + 'b:'.repeat(150),
    'a@[IPv6:' + '1:'.repeat(5) + '::' + '1.'.repeat(150),
    'a@[' + '1.'.repeat(158) + ']',
    'x'.repeat(64) + '@' + 'x'.repeat(255),
    '"' + (bs + 'x').repeat(158) + '"',
    '"a".'.repeat(25_000) + '@b.c',
    'a@' + 'a.'.repeat(50_000) + '-',
  ];
  for (const input of inputs) {
    const start = performance.now();
    phpValidateEmail(input);
    const ms = performance.now() - start;
    assert.ok(ms < 50, `${ms.toFixed(1)} ms for ${input.slice(0, 30)}… (${input.length} chars)`);
  }
});
