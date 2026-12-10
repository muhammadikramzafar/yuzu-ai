// @ts-check
/**
 * Section 3 helpers (src/support/*.js) against spec/fixtures/php.json, which records PHP's own
 * behaviour (tools/fixtures/php.php). A failure here is a helper bug: fix the helper, never the
 * expectation. PHP `false` is null in the fixture and in the helpers. Typed inputs
 * ({ type: 'float', value: '-0' }) carry a float as its shortest text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  byteLength, mbStrlen, mbSubstr, mbStrrpos, phpTrim, phpLtrim, phpRtrim, asciiLower, asciiUpper,
  asciiUcfirst, phpStrcmp, phpExplode, phpNumberFormat, phpInt, phpFloat, phpString, phpFloatToString,
  phpBool, phpRound, phpIsNumeric, phpValidateInt, phpValidateFloat, phpValidateBool,
} from '../src/support/php.js';
import {
  phpJsonEncode, phpJsonDecode, JSON_UNESCAPED_UNICODE, JSON_UNESCAPED_SLASHES,
} from '../src/support/json.js';
import { inetPton, inetNtop, phpValidateIp } from '../src/support/inet.js';
import { phpBase64DecodeStrict, toHex } from '../src/support/bytes.js';
import { InvalidArgumentError } from '../src/support/errors.js';

const F = JSON.parse(readFileSync(new URL('../../../spec/fixtures/php.json', import.meta.url), 'utf8'));

/** @type {Record<string, number>} */
const FLAG_SETS = {
  '0': 0,
  JSON_UNESCAPED_UNICODE,
  'JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES': JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES,
  JSON_UNESCAPED_SLASHES,
};

/**
 * Label of a case for assertion messages.
 * @param {unknown} c
 */
const show = (c) => JSON.stringify(c);

/**
 * Runs `check` on every case of a group, collecting all failures into one assertion error.
 * @param {string} group
 * @param {(c: any) => void} check
 */
function each(group, check) {
  const cases = F[group];
  assert.ok(Array.isArray(cases) && cases.length > 0, `php.json has no "${group}" group`);
  /** @type {string[]} */
  const failures = [];
  for (const c of cases) {
    try {
      check(c);
    } catch (e) {
      failures.push(`${show(c)}\n    ${e instanceof Error ? e.message.split('\n').join('\n    ') : String(e)}`);
    }
  }
  assert.equal(failures.length, 0, `${failures.length} of ${cases.length} "${group}" cases differ from PHP:\n${failures.join('\n')}`);
}

test('php.json has a $comment first', () => {
  assert.equal(Object.keys(F)[0], '$comment');
});

test('round: phpRound', () => {
  each('round', (c) => assert.equal(phpRound(c.in[0], c.in[1]), c.out));
});

test('int_cast: phpInt', () => {
  each('int_cast', (c) => assert.equal(phpInt(c.in), c.out));
});

test('float_cast: phpFloat', () => {
  each('float_cast', (c) => assert.equal(phpFloat(c.in), c.out));
});

test('string_cast: phpString / phpFloatToString', () => {
  each('string_cast', (c) => {
    if (c.in.type === 'float') {
      assert.equal(phpFloatToString(Number(c.in.value)), c.out);
    } else {
      assert.equal(phpString(c.in.value), c.out);
    }
  });
});

test('bool_cast: phpBool', () => {
  each('bool_cast', (c) => {
    const v = c.in !== null && typeof c.in === 'object' && 'type' in c.in && c.in.type === 'float' ? Number(c.in.value) : c.in;
    assert.equal(phpBool(v), c.out);
  });
});

test('trim: phpTrim, phpLtrim, phpRtrim', () => {
  each('trim', (c) => {
    if (c.chars === undefined) {
      assert.equal(phpTrim(c.in), c.trim, 'trim');
      assert.equal(phpLtrim(c.in), c.ltrim, 'ltrim');
      assert.equal(phpRtrim(c.in), c.rtrim, 'rtrim');
    } else {
      assert.equal(phpTrim(c.in, c.chars), c.trim, 'trim');
      assert.equal(phpLtrim(c.in, c.chars), c.ltrim, 'ltrim');
      assert.equal(phpRtrim(c.in, c.chars), c.rtrim, 'rtrim');
    }
  });
});

test('lower: asciiLower/Upper/Ucfirst and toLowerCase/toUpperCase (PHP 8.3+ mb_* values)', () => {
  each('lower', (c) => {
    assert.equal(asciiLower(c.in), c.strtolower, 'strtolower');
    assert.equal(asciiUpper(c.in), c.strtoupper, 'strtoupper');
    assert.equal(asciiUcfirst(c.in), c.ucfirst, 'ucfirst');
    assert.equal(c.in.toLowerCase(), c.mb_strtolower, 'mb_strtolower');
    assert.equal(c.in.toUpperCase(), c.mb_strtoupper, 'mb_strtoupper');
  });
});

test('strlen: byteLength, mbStrlen', () => {
  each('strlen', (c) => {
    assert.equal(byteLength(c.in), c.strlen, 'strlen');
    assert.equal(mbStrlen(c.in), c.mb_strlen, 'mb_strlen');
  });
});

test('mb_substr: mbSubstr', () => {
  each('mb_substr', (c) => assert.equal(mbSubstr(c.in[0], c.in[1], c.in[2]), c.out));
});

test('mb_strrpos: mbStrrpos', () => {
  each('mb_strrpos', (c) => {
    if (c.error !== undefined) {
      assert.throws(() => mbStrrpos(c.in[0], c.in[1], c.in[2]), InvalidArgumentError);
    } else {
      assert.equal(mbStrrpos(c.in[0], c.in[1], c.in[2]), c.out);
    }
  });
});

test('strcmp: phpStrcmp sign', () => {
  each('strcmp', (c) => assert.equal(phpStrcmp(c.in[0], c.in[1]), c.out));
});

test('explode: phpExplode', () => {
  each('explode', (c) => {
    const out = c.in[2] === null ? phpExplode(c.in[0], c.in[1]) : phpExplode(c.in[0], c.in[1], c.in[2]);
    assert.deepEqual(out, c.out);
  });
});

test('number_format: phpNumberFormat', () => {
  each('number_format', (c) => assert.equal(phpNumberFormat(c.in[0], c.in[1], c.in[2], c.in[3]), c.out));
});

test('is_numeric: phpIsNumeric', () => {
  each('is_numeric', (c) => assert.equal(phpIsNumeric(c.in), c.out));
});

test('validate_int: phpValidateInt', () => {
  each('validate_int', (c) => {
    const out = c.range === undefined ? phpValidateInt(c.in) : phpValidateInt(c.in, c.range);
    assert.equal(out, c.out);
  });
});

test('validate_float: phpValidateFloat', () => {
  each('validate_float', (c) => assert.equal(phpValidateFloat(c.in), c.out));
});

test('validate_bool: phpValidateBool (FILTER_NULL_ON_FAILURE)', () => {
  each('validate_bool', (c) => assert.equal(phpValidateBool(c.in), c.out));
});

test('json_encode: phpJsonEncode under the four flag sets', () => {
  each('json_encode', (c) => {
    const value = JSON.parse(c.json);
    for (const [name, expected] of Object.entries(c.out)) {
      assert.ok(name in FLAG_SETS, `unknown flag set ${name}`);
      assert.equal(phpJsonEncode(value, FLAG_SETS[name]), expected, name);
    }
  });
});

test('json_decode: phpJsonDecode (depth, invalid input)', () => {
  each('json_decode', (c) => {
    if (c.nest !== undefined) {
      const n = c.nest;
      const text = c.objects
        ? '{"a":'.repeat(n - 1) + '[1]' + '}'.repeat(n - 1)
        : '['.repeat(n) + '1' + ']'.repeat(n);
      assert.equal(phpJsonDecode(text) !== null, c.valid);
      return;
    }
    const decoded = phpJsonDecode(c.json);
    if (!c.valid) {
      assert.equal(decoded, null);
      return;
    }
    assert.equal(phpJsonEncode(decoded, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), c.encoded);
  });
});

test('base64_decode_strict: phpBase64DecodeStrict', () => {
  each('base64_decode_strict', (c) => {
    const out = phpBase64DecodeStrict(c.in);
    assert.equal(out === null ? null : toHex(out), c.out);
  });
});

test('inet: inetPton, inetNtop, phpValidateIp', () => {
  each('inet', (c) => {
    const packed = inetPton(c.in);
    assert.equal(packed === null ? null : toHex(packed), c.pton, 'inet_pton');
    assert.equal(packed === null ? null : inetNtop(packed), c.ntop, 'inet_ntop');
    assert.equal(phpValidateIp(c.in) !== null, c.filter, 'FILTER_VALIDATE_IP');
  });
});

/** @type {((value: unknown) => string|null)|null} */
let phpValidateEmail = null;
try {
  ({ phpValidateEmail } = await import('../src/support/email.js'));
} catch {
  phpValidateEmail = null;
}

test('email: phpValidateEmail (FILTER_VALIDATE_EMAIL)', { skip: phpValidateEmail === null ? 'src/support/email.js is not there yet' : false }, () => {
  const validate = /** @type {(value: unknown) => string|null} */ (phpValidateEmail);
  each('email', (c) => {
    const out = validate(c.in);
    assert.equal(out !== null, c.valid);
    if (out !== null) {
      assert.equal(out, c.in);
    }
  });
});
