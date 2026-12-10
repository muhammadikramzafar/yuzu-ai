// @ts-check
// spec 20.2: every file in spec/fixtures/ runs against the Node core. Each area has its own
// runner (php-helpers, crypto-json, url, search, extractor, cost, catalog, leads-fixtures,
// hours, …); this file makes sure none is forgotten, and runs the shared core.json `messages`
// cases (Text.clean) that the API test only checks by error code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_DIR, REPO_DIR, loadFixture } from './support.js';
import { Text } from '../src/support/text.js';

/** @param {string} dir @returns {string[]} */
function testFiles(dir) {
  /** @type {string[]} */
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...testFiles(p));
    } else if (e.name.endsWith('.js')) {
      out.push(p);
    }
  }
  return out;
}

test('fixtures: every spec/fixtures/*.json file has a Node runner', () => {
  const sources = testFiles(join(PACKAGE_DIR, 'test')).map((f) => readFileSync(f, 'utf8')).join('\n');
  const files = readdirSync(join(REPO_DIR, 'spec', 'fixtures')).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 15);
  for (const f of files) {
    const base = f.replace(/\.json$/, '');
    const used = sources.includes(`'${f}'`) || sources.includes(`"${f}"`) || sources.includes(`'${base}'`) || sources.includes(`fixtures/${f}`);
    assert.ok(used, `no Node test reads spec/fixtures/${f}`);
  }
});

test('fixtures: core.json messages are cleaned as PHP cleans them', () => {
  for (const c of loadFixture('core.json').messages) {
    if (c.clean !== undefined) {
      assert.equal(Text.clean(c.message), c.clean, c.name);
    }
  }
});
