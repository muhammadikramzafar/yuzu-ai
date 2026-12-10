// @ts-check
// spec/fixtures/search.json (normalise_arabic, terms, stem) and the Tokens cases of IndexTest/KnowledgeTest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './support.js';
import { Tokens, ARABIC_MAP } from '../src/knowledge/tokens.js';

const fx = loadFixture('search.json');

test('search.json: normalise_arabic', () => {
  for (const c of fx.normalise_arabic) {
    assert.equal(Tokens.normaliseArabic(c.input), c.normalised, c.input);
  }
});

test('search.json: terms (ordered [term, count] pairs)', () => {
  for (const c of fx.terms) {
    assert.deepEqual([...Tokens.terms(c.text)], c.terms, c.text);
  }
});

test('search.json: stem', () => {
  for (const c of fx.stem) {
    assert.equal(Tokens.stem(c.word), c.stem, c.word);
  }
});

test('every strtr key of normaliseArabic is one code point', () => {
  for (const k of Object.keys(ARABIC_MAP)) {
    assert.equal([...k].length, 1, k);
  }
});

test('stemming: plurals and Arabic prefixes/suffixes meet', () => {
  assert.deepEqual(Tokens.of('villas apartments'), Tokens.of('villa apartment'));
  assert.deepEqual(Tokens.of('الشقق'), Tokens.of('شقق'));
  assert.deepEqual(Tokens.of('والفلل'), Tokens.of('فلل'));
  assert.deepEqual(Tokens.of('٢٠٢٦'), ['2026']);
});

test('arabic spelling variants match after normalisation', () => {
  assert.deepEqual(Tokens.of('الشقة في دبي مارينا'), Tokens.of('الشقه في دبي مارينا'));
  assert.deepEqual(Tokens.of('أسعار'), Tokens.of('اسعار'));
  assert.ok(Tokens.overlap(Tokens.of('فلل دبي هيلز'), Tokens.of('الفلل المتوفرة في دبي هيلز')) > 0.9);
});

test('english plurals match by prefix', () => {
  assert.ok(Tokens.overlap(Tokens.of('villas'), Tokens.of('villa in Dubai Hills')) > 0.5);
});

test('integer-like terms keep first-occurrence order (Map, not object)', () => {
  assert.deepEqual(Tokens.of('villa 2026 apartment 12'), ['villa', '2026', 'apartment', '12']);
});

test('Greek final sigma follows PHP 8.3+ (spec 23; not in the fixture)', () => {
  assert.deepEqual(Tokens.of('ΣΑΣ'), ['σας']);
});
