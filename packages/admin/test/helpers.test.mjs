// Run: node --test packages/admin/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const A = require('../src/admin.js');

test('safeHref allows only absolute http(s) URLs', () => {
  assert.equal(A.safeHref('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(A.safeHref('  http://example.com  '), 'http://example.com');
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'mailto:a@b.c',
    '/relative', '//evil.com', 'https:/\\evil.com', 'https:evil.com', 'vbscript:x', '', null, undefined, 42, 'https://' + 'a'.repeat(3000)]) {
    assert.equal(A.safeHref(bad), null, String(bad));
  }
});

test('WhatsApp: phone numbers and wa.me links normalise to wa.me', () => {
  assert.deepEqual(A.normalizeWhatsapp(''), { ok: true, value: '' });
  assert.equal(A.normalizeWhatsapp('+971 50 123 4567').value, 'https://wa.me/971501234567');
  assert.equal(A.normalizeWhatsapp('00971-50-123-4567').value, 'https://wa.me/971501234567');
  assert.equal(A.normalizeWhatsapp('+971 (50) 123.4567').value, 'https://wa.me/971501234567');
  assert.equal(A.normalizeWhatsapp('https://wa.me/971501234567').value, 'https://wa.me/971501234567');
  assert.equal(A.normalizeWhatsapp('050 123 4567').ok, false, 'needs a country code');
  assert.equal(A.normalizeWhatsapp('http://wa.me/971501234567').ok, false);
  assert.equal(A.normalizeWhatsapp('https://evil.com/971').ok, false);
  assert.equal(A.normalizeWhatsapp('+12').ok, false);
  assert.equal(A.normalizeWhatsapp('call me').ok, false);
});

test('setup code formatting and check', () => {
  assert.equal(A.formatSetupCode('abcd efgh-jklm'), 'ABCD-EFGH-JKLM');
  assert.equal(A.formatSetupCode('abcdefghjklmXYZ'), 'ABCD-EFGH-JKLM');
  assert.equal(A.formatSetupCode('ab'), 'AB');
  assert.ok(A.isSetupCode('abcd-efgh-jklm'));
  assert.ok(A.isSetupCode('ABCD EFGH JKLM'));
  assert.ok(!A.isSetupCode('ABCD-EFGH'));
});

test('passwordError', () => {
  assert.match(A.passwordError('short'), /10/);
  assert.equal(A.passwordError('long enough pw'), '');
  assert.match(A.passwordError('long enough pw', 'other'), /match/);
  assert.equal(A.passwordError('long enough pw', 'long enough pw'), '');
});

test('settings rules mirror the spec', () => {
  const ok = {
    enabled: true, 'assistant.branding': false, 'site.name': 'Acme', 'assistant.name': 'Yuzu', 'site.url': 'https://acme.ae',
    'assistant.contact_url': '', 'site.description': 'x'.repeat(500), 'assistant.whatsapp': '+971 50 123 4567',
    'assistant.greeting.en': 'Hi', 'assistant.greeting.ar': 'مرحبا', 'assistant.starters.en': ['a', 'b', 'c', 'd'],
    'assistant.color': '#F5A623', 'assistant.position': 'left', allowed_origins: ['https://shop.acme.ae', 'http://localhost:8080'],
    'limits.per_ip_hour': 1, 'limits.per_ip_day': 5000, 'limits.per_conversation': 2, 'limits.max_input_chars': 8000, 'retention.chat_days': 365
  };
  assert.deepEqual(A.validateSettings(ok), {});
  const bad = A.validateSettings({
    enabled: 'yes', 'site.name': '  ', 'assistant.name': 'x'.repeat(81), 'site.url': 'example.com', 'assistant.contact_url': 'javascript:alert(1)',
    'site.description': 'x'.repeat(501), 'assistant.whatsapp': '0501234567', 'assistant.greeting.en': 'x'.repeat(301),
    'assistant.starters.ar': ['a', 'b', 'c', 'd', 'e'], 'assistant.starters.en': ['x'.repeat(81)], 'assistant.color': 'orange', 'assistant.position': 'top',
    allowed_origins: ['https://a.com/path'], 'limits.per_ip_hour': 501, 'limits.per_ip_day': 1.5, 'limits.per_conversation': 1,
    'limits.max_input_chars': NaN, 'retention.chat_days': 0, 'unknown.path': 1
  });
  assert.deepEqual(Object.keys(bad).sort(), [
    'allowed_origins', 'assistant.color', 'assistant.contact_url', 'assistant.greeting.en', 'assistant.name', 'assistant.position',
    'assistant.starters.ar', 'assistant.starters.en', 'assistant.whatsapp', 'enabled', 'limits.max_input_chars', 'limits.per_conversation',
    'limits.per_ip_day', 'limits.per_ip_hour', 'retention.chat_days', 'site.description', 'site.name', 'site.url', 'unknown.path'
  ]);
  assert.match(A.validateSetting('site.url', 'https://' + 'a'.repeat(300)), /full address/);
  assert.match(A.validateSetting('allowed_origins', new Array(11).fill('https://a.com')), /10/);
});

test('only changed, unlocked leaves are sent', () => {
  const orig = A.flatten({ site: { name: 'A', url: 'https://a.com' }, assistant: { starters: { en: ['x'] } }, enabled: true });
  assert.deepEqual(orig, { 'site.name': 'A', 'site.url': 'https://a.com', 'assistant.starters.en': ['x'], enabled: true });
  const cur = { ...orig, 'site.name': 'B', 'site.url': 'https://b.com', 'assistant.starters.en': ['x'] };
  const changed = A.changedSettings(orig, cur, ['site.url']);
  assert.deepEqual(changed, { 'site.name': 'B' });
  assert.deepEqual(A.unflatten({ 'site.name': 'B', 'assistant.greeting.ar': 'م' }), { site: { name: 'B' }, assistant: { greeting: { ar: 'م' } } });
  assert.deepEqual(A.changedSettings(orig, { ...orig, 'assistant.starters.en': ['x', 'y'] }, []), { 'assistant.starters.en': ['x', 'y'] });
});

test('server field paths map to the nearest form field', () => {
  const known = ['assistant.starters.en', 'allowed_origins', 'site.url'];
  assert.equal(A.closestPath('assistant.starters.en.2', known), 'assistant.starters.en');
  assert.equal(A.closestPath('allowed_origins.0', known), 'allowed_origins');
  assert.equal(A.closestPath('site.url', known), 'site.url');
  assert.equal(A.closestPath('nope', known), null);
});

test('lines() splits textareas into clean items', () => {
  assert.deepEqual(A.lines(' a \r\n\n b\n'), ['a', 'b']);
  assert.deepEqual(A.lines(''), []);
});

test('fact rules', () => {
  assert.deepEqual(A.validateFact({ topic: 'Hours', fact: '9 to 5', lang: 'en', url: '' }), {});
  const e = A.validateFact({ topic: '', fact: 'x'.repeat(2001), lang: 'fr', url: 'javascript:alert(1)' });
  assert.deepEqual(Object.keys(e).sort(), ['fact', 'lang', 'topic', 'url']);
  assert.ok(A.validateFact({ topic: 'x'.repeat(191), fact: 'a', lang: 'ar' }).topic);
});

test('credential checks', () => {
  assert.equal(A.credentialError('key', 'gsk_abc'), '');
  assert.match(A.credentialError('key', ''), /Paste/);
  assert.match(A.credentialError('key', 'gsk abc'), /spaces/);
  assert.match(A.credentialError('key', 'x'.repeat(401)), /long/);
  assert.match(A.credentialError('account', 'nothex', '^[0-9a-f]{32}$'), /account/);
  assert.equal(A.credentialError('account', 'a'.repeat(32), '^[0-9a-f]{32}$'), '');
});

test('formatting helpers', () => {
  assert.equal(A.formatNumber(1234567), '1,234,567');
  assert.equal(A.formatNumber(undefined), '0');
  assert.equal(A.formatPercent(0.04), '4%');
  assert.equal(A.formatPercent(0.004), '0.4%');
  assert.equal(A.formatDuration(42), '42 s');
  assert.equal(A.formatDuration(90), '2 min');
  assert.equal(A.formatDuration(5400), '1.5 h');
  const d = A.parseUtc('2026-12-07 14:05:00');
  assert.equal(d.toISOString(), '2026-12-07T14:05:00.000Z');
  assert.equal(A.parseUtc('garbage'), null);
  const now = Date.UTC(2026, 11, 7, 14, 10, 0);
  assert.equal(A.timeAgo('2026-12-07 14:05:00', now), '5 min ago');
  assert.equal(A.timeAgo('2026-12-07 14:09:30', now), 'just now');
  assert.equal(A.timeAgo('2026-12-06 14:00:00', now), 'yesterday');
  assert.equal(A.timeAgo('2026-12-01 14:00:00', now), '6 days ago');
  assert.ok(A.hasArabic('كم السعر؟'));
  assert.ok(!A.hasArabic('price?'));
});

test('chain status, crawl progress, route parsing', () => {
  assert.deepEqual(A.chainStatus({ status: 'ok' }), { text: 'Working', tone: 'ok' });
  assert.deepEqual(A.chainStatus({ status: 'resting', resting_for: 120 }), { text: 'Resting for 2 min', tone: 'warn' });
  assert.equal(A.chainStatus({ status: 'capped' }).tone, 'warn');
  assert.deepEqual(A.crawlProgress({ total: 40, done: 10, error: 1, skipped: 9, queued: 20 }), { finished: 20, total: 40, pct: 50 });
  assert.deepEqual(A.crawlProgress(null), { finished: 0, total: 0, pct: 0 });
  assert.deepEqual(A.parseRoute('#/conversations/12'), { id: 'conversations', arg: '12' });
  assert.deepEqual(A.parseRoute(''), { id: 'overview', arg: '' });
  assert.deepEqual(A.parseRoute('#/knowledge/pages'), { id: 'knowledge', arg: 'pages' });
});

test('usage chart: days are filled and bars scaled', () => {
  const days = A.fillDays([{ date: '2026-12-07', ok: 8, failed: 2, calls: 10 }, { date: '2026-12-05', ok: 3, failed: 0 }], 4, '2026-12-07');
  assert.deepEqual(days.map((d) => d.date), ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
  assert.deepEqual(days.map((d) => d.ok + d.failed), [0, 3, 0, 10]);
  const L = A.barLayout(days, 400, 100);
  assert.equal(L.max, 10);
  const last = L.bars[3];
  assert.equal(last.okH, 80);
  assert.equal(last.failH, 20);
  assert.equal(last.failY, 0);
  assert.equal(L.bars[0].okH, 0);
  assert.equal(A.barLayout([{ date: 'x', ok: 0, failed: 0 }], 10, 10).max, 4);
});

// A tiny fake DOM to check that h() only ever produces text
function fakeDocument() {
  const mk = (tag) => ({
    tag, attrs: {}, children: [], listeners: {}, textContent: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, fn) { this.listeners[t] = fn; }
  });
  return { createElement: mk, createTextNode: (t) => ({ text: t }) };
}

test('h() renders data as text and refuses HTML sinks', () => {
  A._setDocument(fakeDocument());
  const evil = '<img src=x onerror=alert(1)>';
  const p = A.h('p', { text: evil });
  assert.equal(p.textContent, evil);
  const div = A.h('div', null, evil, 3);
  assert.deepEqual(div.children, [{ text: evil }, { text: '3' }]);
  for (const k of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'srcdoc', 'style', 'src']) {
    assert.throws(() => A.h('div', { [k]: evil }), /Blocked property/, k);
  }
  for (const t of ['script', 'iframe', 'SCRIPT', 'object', 'style']) assert.throws(() => A.h(t), /Blocked tag/, t);
  assert.throws(() => A.h('button', { onclick: 'alert(1)' }), /function/);
  assert.equal(A.h('a', { href: 'javascript:alert(1)' }).attrs.href, undefined);
  assert.equal(A.h('a', { href: 'https://ok.com' }).attrs.href, 'https://ok.com');
  assert.equal(A.h('a', { href: '#/keys' }).attrs.href, '#/keys');
  assert.equal(A.h('a', { href: '#"><x' }).attrs.href, undefined);
  assert.equal(A.propKind('onClick'), 'event');
  assert.equal(A.propKind('innerHTML'), 'blocked');
});
