// Run: node --test packages/widget/test/
// Lead form helpers; the phone rules mirror spec/week4.md section 4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizePhone, formatPhone, validEmail, planFields, checkField, formatNextOpen } = require('../src/yuzu.js');

test('normalizePhone turns local UAE and international numbers into E.164', () => {
  const ok = {
    '050 123 4567': '+971501234567',
    '0501234567': '+971501234567',
    '50 123 4567': '+971501234567',
    '+971 50 123 4567': '+971501234567',
    '+971-50-123-4567': '+971501234567',
    '(050) 123-4567': '+971501234567',
    '00971501234567': '+971501234567',
    '971501234567': '+971501234567',
    '04 123 4567': '+97141234567',
    '02 123 4567': '+97121234567',
    '+44 7700 900123': '+447700900123',
    '0044 7700 900123': '+447700900123',
    '+971 58 000 0000': '+971580000000',
  };
  for (const [input, want] of Object.entries(ok)) assert.equal(normalizePhone(input), want, input);
});

test('normalizePhone rejects bad UAE mobiles, short, long and junk', () => {
  for (const bad of [
    '+971 59 123 4567', '0591234567', '+971 50 123 456', '+971 50 123 45678', '0501234',
    '12345', '+1234567', '+1234567890123456', '050 123 4567 ext 2', 'abc', '', null, undefined, '+', '0012',
  ]) {
    assert.equal(normalizePhone(bad), null, String(bad));
  }
});

test('formatPhone shows UAE numbers grouped and leaves others alone', () => {
  assert.equal(formatPhone('+971501234567'), '+971 50 123 4567');
  assert.equal(formatPhone('+97141234567'), '+971 4 123 4567');
  assert.equal(formatPhone('+447700900123'), '+447700900123');
  assert.equal(formatPhone(''), '');
});

test('validEmail', () => {
  for (const good of ['sara@example.com', 'a.b+tag@mail.example.ae', "o'neil@example.co.uk"]) assert.ok(validEmail(good), good);
  for (const bad of [
    '', 'sara', 'sara@', '@example.com', 'sara@example', 'sara@@example.com', 'sa ra@example.com',
    '.sara@example.com', 'sa..ra@example.com', 'sara.@example.com', 'sara@-example.com', 'سارة@example.com',
    'a'.repeat(181) + '@example.com', 'a'.repeat(65) + '@example.com', '<script>@example.com',
  ]) {
    assert.ok(!validEmail(bad), bad);
  }
});

const REAL_ESTATE = [
  { id: 'name', type: 'text', required: true, max: 80, label: { en: 'Name', ar: 'الاسم' } },
  { id: 'phone', type: 'phone', required: true, label: { en: 'Mobile number', ar: 'رقم الجوال' } },
  { id: 'email', type: 'email', required: false, label: { en: 'Email', ar: 'البريد الإلكتروني' } },
  { id: 'interest', type: 'choice', required: true, label: { en: 'I want to', ar: 'أرغب في' },
    options: [{ value: 'buy', label: { en: 'Buy', ar: 'شراء' } }, { value: 'rent', label: { en: 'Rent', ar: 'استئجار' } }] },
  { id: 'type', type: 'choice', required: false, label: { en: 'Property type' },
    options: ['apartment', 'villa', 'townhouse', 'penthouse', 'plot'].map((v) => ({ value: v, label: { en: v } })) },
  { id: 'message', type: 'textarea', required: false, max: 500, label: { en: 'Anything else?' } },
];

test('planFields keeps order and picks controls', () => {
  const plan = planFields(REAL_ESTATE, 'ar');
  assert.deepEqual(plan.map((p) => p.id), ['name', 'phone', 'email', 'interest', 'type', 'message']);
  assert.deepEqual(plan.map((p) => p.control), ['input', 'input', 'input', 'segmented', 'select', 'textarea']);
  assert.equal(plan[0].label, 'الاسم');
  assert.equal(plan[4].label, 'Property type'); // no Arabic label: English
  assert.equal(plan[3].options[1].label, 'استئجار');
  assert.equal(plan[0].max, 80);
  assert.equal(plan[2].max, 190);
  assert.equal(plan[1].required, true);
});

test('planFields drops bad ids, unknown types, duplicates and empty choices', () => {
  const plan = planFields([
    { id: 'Name', type: 'text' }, { id: 'x-y', type: 'text' }, { id: 'ok', type: 'date' }, { id: 'a', type: 'text' },
    { id: 'a', type: 'text' }, { id: 'c', type: 'choice', options: [] }, { id: 'd', type: 'choice', options: [{ value: '' }] },
    null, 'name', { id: 'b'.repeat(33), type: 'text' },
  ], 'en');
  assert.deepEqual(plan.map((p) => p.id), ['a']);
  assert.equal(plan[0].label, 'a');
  assert.equal(plan[0].max, 120);
  assert.deepEqual(planFields(undefined, 'en'), []);
});

test('checkField mirrors the server checks', () => {
  const [name, phone, email, interest, type] = planFields(REAL_ESTATE, 'en');
  assert.equal(checkField(name, ''), 'required');
  assert.equal(checkField(name, '   '), 'required');
  assert.equal(checkField(name, 'Sara'), '');
  assert.equal(checkField(name, 'x'.repeat(81)), 'long');
  assert.equal(checkField(phone, '050 123 4567'), '');
  assert.equal(checkField(phone, '+971 59 123 4567'), 'phone');
  assert.equal(checkField(email, ''), '');
  assert.equal(checkField(email, 'nope'), 'email');
  assert.equal(checkField(interest, ''), 'required');
  assert.equal(checkField(interest, 'buy'), '');
  assert.equal(checkField(interest, 'steal'), 'required');
  assert.equal(checkField(type, ''), '');
});

test('formatNextOpen uses the business timezone and today/tomorrow', () => {
  const now = '2026-12-07T20:00:00+04:00'; // Monday evening in Dubai
  assert.equal(formatNextOpen('2026-12-08T09:00:00+04:00', 'en', 'Asia/Dubai', now), '9:00 tomorrow');
  assert.equal(formatNextOpen('2026-12-08T09:00:00+04:00', 'ar', 'Asia/Dubai', now), 'غداً الساعة 9:00');
  assert.equal(formatNextOpen('2026-12-07T21:30:00+04:00', 'en', 'Asia/Dubai', now), '21:30 today');
  assert.equal(formatNextOpen('2026-12-13T09:00:00+04:00', 'en', 'Asia/Dubai', now), 'Sun 9:00');
  assert.equal(formatNextOpen('2026-12-13T09:00:00+04:00', 'ar', 'Asia/Dubai', now), 'يوم الأحد الساعة 9:00');
  // 01:00 Tuesday in Dubai is still Monday in London
  assert.equal(formatNextOpen('2026-12-08T01:00:00+04:00', 'en', 'Asia/Dubai', now), '1:00 tomorrow');
  assert.equal(formatNextOpen('2026-12-08T01:00:00+04:00', 'en', 'Europe/London', now), '21:00 today');
  // Unknown timezone falls back instead of throwing; bad dates give ''
  assert.ok(formatNextOpen('2026-12-13T09:00:00+04:00', 'en', 'Mars/Base', now).length > 0);
  assert.equal(formatNextOpen('soon', 'en', 'Asia/Dubai', now), '');
  assert.equal(formatNextOpen('', 'en', 'Asia/Dubai', now), '');
});
