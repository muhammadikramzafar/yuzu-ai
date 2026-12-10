// @ts-check
/**
 * Fixture runners (spec/v0.3.md 20.2, 21.5) for package N5: phone.json, mentions.json,
 * leads.json and messages.json, generated from the PHP core by tools/fixtures/<area>.php.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadFixture, memorySettingsStore, PACKAGE_DIR, REPO_DIR, TEST_SECRET } from './support.js';
import { Phone } from '../src/leads/phone.js';
import { LeadForm } from '../src/leads/lead-form.js';
import { Store } from '../src/store/store.js';
import { Messages } from '../src/support/messages.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';

/**
 * A value as JSON sees it, with PHP's empty array ([]) and an empty object ({}) made equal.
 * @param {unknown} v
 * @returns {unknown}
 */
function plain(v) {
  const x = JSON.parse(JSON.stringify(v));
  /** @param {unknown} y @returns {unknown} */
  const fix = (y) => {
    if (Array.isArray(y)) {
      return y.length === 0 ? {} : y.map(fix);
    }
    if (y !== null && typeof y === 'object') {
      return Object.fromEntries(Object.entries(y).map(([k, z]) => [k, fix(z)]));
    }
    return y;
  };
  return fix(x);
}

/** @type {Map<string, any>} */
const packs = new Map();
/** @param {string} id */
function pack(id) {
  if (!packs.has(id)) {
    packs.set(id, JSON.parse(readFileSync(join(REPO_DIR, 'spec', 'packs', id + '.json'), 'utf8')));
  }
  return packs.get(id);
}

/**
 * @param {string} packId
 * @param {Record<string, unknown>} leads host config under "leads"
 */
async function form(packId, leads) {
  const crypto = await Crypto.create(TEST_SECRET);
  const settings = await Settings.load(memorySettingsStore(), crypto, Object.keys(leads).length === 0 ? {} : { leads });
  return new LeadForm(settings, pack(packId));
}

test('phone.json: Phone.normalise', () => {
  const cases = loadFixture('phone.json').normalise;
  assert.ok(cases.length >= 30);
  for (const c of cases) {
    assert.equal(Phone.normalise(c.input), c.e164, JSON.stringify(c.input));
  }
});

test('mentions.json: Store.mentionsEmail', () => {
  for (const c of loadFixture('mentions.json').email) {
    assert.equal(Store.mentionsEmail(c.text, c.email), c.match, JSON.stringify(c));
  }
});

test('mentions.json: Store.mentionsPhone (with Phone.normalise)', () => {
  for (const c of loadFixture('mentions.json').phone) {
    assert.equal(Store.mentionsPhone(c.text, c.e164, Phone.normalise), c.match, JSON.stringify(c));
  }
});

test('leads.json: LeadForm.validate', async () => {
  const cases = loadFixture('leads.json').validate;
  assert.ok(cases.length > 50);
  for (const c of cases) {
    const f = await form(c.pack, c.settings);
    const [clean, errors] = f.validate(c.input, c.lang);
    assert.deepEqual(plain(clean), plain(c.clean), c.name + ' (clean)');
    // errors in PHP's order
    assert.deepEqual(Object.entries(/** @type {object} */ (plain(errors))), Object.entries(/** @type {object} */ (plain(c.errors))), c.name + ' (errors)');
    assert.deepEqual(Object.keys(clean.fields), Object.keys(/** @type {object} */ (plain(c.clean.fields))), c.name + ' (fields order)');
  }
});

test('leads.json: LeadForm fields, enabled, valueLabel and packLabels', async () => {
  const data = loadFixture('leads.json');
  for (const c of data.fields) {
    const f = await form(c.pack, c.settings);
    assert.equal(f.enabled(), c.enabled, c.pack);
    assert.deepEqual(plain(f.fields()), plain(c.fields), c.pack + ' ' + JSON.stringify(c.settings));
  }
  for (const c of data.value_label) {
    assert.equal((await form(c.pack, {})).valueLabel(c.id, c.value, c.lang), c.label, JSON.stringify(c));
  }
  for (const c of data.pack_labels) {
    assert.deepEqual(Object.entries((await form(c.pack, {})).packLabels()), Object.entries(/** @type {object} */ (plain(c.labels))), c.pack);
  }
});

// csvCell is Admin\AdminApi's (package N6). Runs once N6's module exists and exports it.
const ADMIN_API = join(PACKAGE_DIR, 'src', 'admin', 'admin-api.js');
test('leads.json: csvCell (N6 admin API)', { skip: existsSync(ADMIN_API) ? false : 'csvCell belongs to N6 (src/admin/admin-api.js not present yet)' }, async () => {
  const mod = await import(pathToFileURL(ADMIN_API).href);
  const csvCell = mod.AdminApi?.csvCell ?? mod.csvCell;
  if (typeof csvCell !== 'function') {
    assert.fail('src/admin/admin-api.js exports neither AdminApi.csvCell nor csvCell');
  }
  for (const c of loadFixture('leads.json').csv_cell) {
    assert.equal(csvCell(c.input), c.output, JSON.stringify(c.input));
  }
});

test('messages.json: Messages.keys() in PHP order and every text', () => {
  const data = loadFixture('messages.json');
  assert.deepEqual(Messages.keys(), data.keys);
  for (const c of data.messages) {
    assert.equal(Messages.get(c.key, c.lang, c.vars), c.text, c.key + '/' + c.lang);
  }
});
