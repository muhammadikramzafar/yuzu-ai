// @ts-check
// spec/fixtures/search.json (synonyms_expand).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFixture, REPO_DIR } from './support.js';
import { Synonyms } from '../src/knowledge/synonyms.js';
import { Tokens } from '../src/knowledge/tokens.js';

/** @param {string} name */
const pack = (name) => JSON.parse(readFileSync(join(REPO_DIR, 'spec', 'packs', name + '.json'), 'utf8')).synonyms;

test('search.json: synonyms_expand', () => {
  for (const c of loadFixture('search.json').synonyms_expand) {
    const syn = new Synonyms(c.pack !== null ? pack(c.pack) : []);
    assert.deepEqual(syn.expand(Tokens.of(c.query)), c.groups, c.query);
  }
});

test('groups need two distinct alternatives; non-strings are ignored', () => {
  const syn = new Synonyms([['villa', 'villas'], ['a', 'b'], ['marina', 'dubai marina', 7], 'x']);
  assert.deepEqual(syn.groups(), [[['marina'], ['dubai', 'marina']]]);
});
