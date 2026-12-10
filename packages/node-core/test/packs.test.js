// @ts-check
// Port of PacksEcommerceTest (spec/v0.2.md section 5): the e-commerce pack shipped as
// resources/packs/ecommerce.json. PHP's `new Packs()` (the bundled packs) is
// `await Packs.load(fileResources())`. The parts that need the search index (N3), the
// PromptBuilder / make_yuzu()->pack() (N5) use N5's makeYuzu; the SettingsForm (N6) part runs once
// src/admin/settings-form.js exists.
import { makeYuzu } from './n5-support.js';
import { Index } from '../src/knowledge/index.js';
import { Synonyms } from '../src/knowledge/synonyms.js';
import { PromptBuilder } from '../src/chat/prompt-builder.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileResources, REPO_DIR, RESOURCES_DIR } from './support.js';
import { Packs } from '../src/packs/packs.js';
import { Text } from '../src/support/text.js';

const RESOURCES = fileResources();
const bundled = () => Packs.load(RESOURCES);

/** PHP's mb_strtolower(trim()) for the pack terms (Unicode lower case, PHP trim characters). @param {string} s */
const mbLowerTrim = (s) => s.toLowerCase().replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

/** @param {string} needle @param {string} haystack */
const count = (needle, haystack) => haystack.split(needle).length - 1;

test('ecommerce pack loads with 5 lead fields', async () => {
  const packs = await bundled();
  assert.ok(packs.has('ecommerce'), 'pack is listed');
  const p = packs.get('ecommerce');
  assert.equal(p.id, 'ecommerce');
  assert.deepEqual(p.label, { en: 'Online shop', ar: 'متجر إلكتروني' });
  assert.deepEqual(p.lead_fields.map((f) => f.id), ['enquiry', 'company', 'products', 'quantity', 'emirate']);
  assert.equal(p.lead_fields[0].required, true, 'enquiry is required');
  assert.deepEqual((p.lead_fields[0].options ?? []).map((o) => o.value), ['wholesale', 'bulk_order', 'reseller', 'partnership', 'other']);
  assert.deepEqual(
    (p.lead_fields[4].options ?? []).map((o) => o.value),
    ['abu_dhabi', 'dubai', 'sharjah', 'ajman', 'umm_al_quwain', 'ras_al_khaimah', 'fujairah', 'outside_uae'],
    'the seven emirates and outside the UAE',
  );
  assert.deepEqual([p.lead_fields[1].max, p.lead_fields[2].max, p.lead_fields[3].max], [80, 120, 40]);
  for (const f of p.lead_fields) {
    assert.equal(f.required && f.id !== 'enquiry', false, f.id + ' is optional');
    assert.ok(Text.isArabic(f.label.ar), f.id + ' has an Arabic label');
    for (const o of f.options ?? []) {
      assert.ok(Text.isArabic(o.label.ar), f.id + '.' + o.value + ' has an Arabic label');
    }
  }
  assert.ok(p.topics.includes('cash on delivery'));

  // The raw file normalises without losing anything (Packs.normalise() needed no change)
  const raw = JSON.parse(readFileSync(join(RESOURCES_DIR, 'packs', 'ecommerce.json'), 'utf8'));
  assert.equal(p.lead_fields.length, raw.lead_fields.length, 'no lead field dropped');
  assert.equal(p.synonyms.length, raw.synonyms.length, 'no synonym group dropped');
});

test('ecommerce: every synonym group has >= 2 terms after normalising', async () => {
  const p = (await bundled()).get('ecommerce');
  assert.ok(p.synonyms.length >= 30, 'about 30 synonym groups');
  for (const group of p.synonyms) {
    assert.ok(group.length >= 2, 'group ' + group.join('/'));
    for (const term of group) {
      assert.equal(term, mbLowerTrim(term), 'normalised term');
    }
  }
  // PHP goes on to check the groups reach the search (Index + Synonyms): see the todo below
});

test('ecommerce: every synonym group has >= 2 terms after normalising — the Index/Synonyms search part (Arabic COD, "cod", Arabic returns)', async (t) => {
  const p = (await bundled()).get('ecommerce');
  const y = await makeYuzu({}, { t });
  const index = new Index(y.db, new Synonyms(p.synonyms), { now: y.runtime.now });
  await index.put('https://shop.ae/#yuzu-store-facts', 'Store facts', 'en', [
    { heading: 'Payment methods', text: 'Payment methods at checkout: Card, Cash on delivery' + '\n' + 'Cash on delivery is available' },
    { heading: 'Return policy', text: 'Return and refund policy: https://shop.ae/refund_returns/' },
  ], 'store');
  await index.put('https://shop.ae/about', 'About us', 'en', [{ heading: 'Team', text: 'We are a small team in Dubai.' }]);
  assert.equal((await index.search('الدفع عند الاستلام'))[0]?.url ?? null, 'https://shop.ae/#yuzu-store-facts', 'Arabic COD');
  assert.equal((await index.search('cod'))[0]?.url ?? null, 'https://shop.ae/#yuzu-store-facts', 'COD abbreviation');
  assert.equal((await index.search('سياسة الإرجاع'))[0]?.url ?? null, 'https://shop.ae/#yuzu-store-facts', 'Arabic returns');
});

test('ecommerce: starters EN/AR 4 each', async () => {
  const p = (await bundled()).get('ecommerce');
  assert.deepEqual(p.starters.en, ['Where is my order?', 'Do you deliver to all emirates?', 'Can I pay cash on delivery?', 'What is your return policy?']);
  assert.equal(p.starters.ar.length, 4);
  for (const s of p.starters.ar) {
    assert.ok(Text.isArabic(s), 'Arabic starter: ' + s);
  }
});

test('ecommerce: prompt contains the order-lookup rule', async () => {
  const prompt = (await bundled()).get('ecommerce').prompt;
  for (const needle of [
    'You cannot see orders, payments, deliveries, stock systems or customer accounts',
    'never make up order numbers, tracking numbers or delivery dates',
    'My account > Orders',
    "Don't ask for order numbers, card details, passwords, OTP codes or Emirates ID",
    'Never say a visitor will be approved',
    'UAE VAT is 5%',
    'Never invent coupon codes',
    'wholesale, bulk or corporate orders',
  ]) {
    assert.ok(prompt.includes(needle), needle);
  }
  assert.equal(count('\n- ', prompt) + 1, 9, 'nine rules, one per line');
  // PHP goes on to build the system prompt with the pack chosen: see the todo below
});

test('ecommerce: prompt contains the order-lookup rule — in the system prompt when the pack is chosen', async (t) => {
  const y = await makeYuzu({ config: { pack: 'ecommerce' } }, { t });
  const yuzu = await y.yuzu();
  const template = await y.runtime.resources.text('prompts/system.txt');
  const system = new PromptBuilder(yuzu.settings(), template, yuzu.pack(), { now: y.runtime.now }).build('## Fact', '/');
  assert.ok(system.includes('You cannot see orders'));
  assert.ok(system.includes('cash on delivery and pay-later services'), 'pack topics while the owner kept the default');
});

test('ecommerce: settings accept pack ecommerce', async (t) => {
  const y = await makeYuzu({}, { t });
  const yuzu = await y.yuzu();
  // The SettingsForm part needs package N6 (src/admin/settings-form.js); it runs once that exists
  /** @type {any} */
  let mod = null;
  try {
    const path = '../src/admin/settings-form.js';
    mod = await import(path);
  } catch {
    mod = null;
  }
  if (mod !== null) {
    const form = new mod.SettingsForm(yuzu.settings(), yuzu.packs().ids());
    const [clean, errors] = form.validate({ pack: 'ecommerce' });
    assert.deepEqual({ ...errors }, {});
    assert.deepEqual({ ...clean }, { pack: 'ecommerce' });
    const [, bad] = form.validate({ pack: 'e-commerce' });
    assert.ok(Object.hasOwn(bad, 'pack'), 'unknown pack refused');
  }
  assert.ok(yuzu.packs().ids().includes('ecommerce'));
  const chosen = await makeYuzu({ config: { pack: 'ecommerce' } }, { t });
  assert.equal((await chosen.yuzu()).pack().id, 'ecommerce');
});

test('packs: Node-only: Packs.FILES equals the spec/packs/*.json basenames', () => {
  const files = readdirSync(join(REPO_DIR, 'spec', 'packs'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
  assert.deepEqual([...Packs.FILES], files);
});

test('packs: Node-only: Packs.load(fileResources()) gives the same packs as normalising each file', async () => {
  const packs = await bundled();
  assert.ok((await bundled()) === packs, 'loaded once per resources object');
  /** @type {Map<string, unknown>} */
  const expected = new Map();
  for (const name of Packs.FILES) {
    const pack = Packs.normalise(JSON.parse(readFileSync(join(REPO_DIR, 'spec', 'packs', name + '.json'), 'utf8')));
    assert.ok(pack !== null, name + ' normalises');
    assert.equal(pack.id, name, name + ': id equals the file name');
    expected.set(pack.id, pack);
  }
  const ids = [...expected.keys()].sort();
  assert.deepEqual(packs.ids(), [Packs.DEFAULT, ...ids.filter((id) => id !== Packs.DEFAULT)], '"general" first, then by id');
  assert.deepEqual([...packs.all().keys()], packs.ids());
  for (const [id, pack] of expected) {
    assert.deepEqual(packs.get(id), pack, id);
  }
});
