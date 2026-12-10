// @ts-check
// Port of packages/php-core/tests/TextTest.php (the Text parts; Crypto is in crypto.test.js) and the
// runner of spec/fixtures/text.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Text } from '../src/support/text.js';
import { loadFixture } from './support.js';

const core = loadFixture('core.json');
const text = loadFixture('text.json');

test('page validation follows the spec fixtures', () => {
  for (const c of core.pages) {
    assert.equal(Text.validPage(c.page) !== null, c.valid, c.page);
  }
});

test('no-info marker is stripped as in the spec fixtures', () => {
  for (const c of core.no_info) {
    const [clean, found] = Text.stripNoInfo(c.reply);
    assert.equal(clean, c.clean);
    assert.equal(found, c.no_info);
  }
});

test('message cleaning keeps newlines and removes control characters', () => {
  for (const c of core.messages) {
    if ('clean' in c) {
      assert.equal(Text.clean(c.message), c.clean, c.name);
    }
  }
});

test('language detection prefers the message script', () => {
  assert.equal(Text.lang('مرحبا'), 'ar');
  assert.equal(Text.lang('hello', 'ar'), 'en');
  assert.equal(Text.lang('', 'ar'), 'ar');
  assert.equal(Text.lang('hi, عندكم شقق؟'), 'ar');
});

test('origin parsing', () => {
  assert.equal(Text.origin('https://Example.ae/path?x=1'), 'https://example.ae');
  assert.equal(Text.origin('http://localhost:8080'), 'http://localhost:8080');
  assert.equal(Text.origin('javascript:alert(1)'), null);
  assert.equal(Text.origin('example.ae'), null);
});

test('text.json: clean', () => {
  for (const c of text.clean) {
    assert.equal(Text.clean(c.input), c.clean, JSON.stringify(c.input));
  }
});

test('text.json: validPage', () => {
  for (const c of text.valid_page) {
    assert.equal(Text.validPage(c.page), c.valid, JSON.stringify(c.page));
  }
});

test('text.json: isArabic and lang', () => {
  for (const c of text.is_arabic) {
    assert.equal(Text.isArabic(c.input), c.arabic, c.input);
  }
  for (const c of text.lang) {
    assert.equal(Text.lang(c.message, c.hint), c.lang, JSON.stringify(c));
  }
});

test('text.json: stripLead and stripNoInfo', () => {
  for (const c of text.strip_lead) {
    assert.deepEqual(Text.stripLead(c.reply), c.result, c.reply);
  }
  for (const c of text.strip_no_info) {
    assert.deepEqual(Text.stripNoInfo(c.reply), c.result, c.reply);
  }
});

test('text.json: origin', () => {
  for (const c of text.origin) {
    assert.equal(Text.origin(c.url), c.origin, c.url);
  }
});
