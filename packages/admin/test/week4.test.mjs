// Week 4 helpers: hours, closed dates, phones, CSV link, new settings rules, markdown.
// Run: node --test packages/admin/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const A = require('../src/admin.js');

test('working hours: up to 2 ranges, HH:MM, start < end, no overlap', () => {
  assert.equal(A.dayError([]), '');
  assert.equal(A.dayError([['09:00', '18:00']]), '');
  assert.equal(A.dayError([['09:00', '13:00'], ['14:00', '18:00']]), '');
  assert.match(A.dayError([['09:00', '10:00'], ['11:00', '12:00'], ['13:00', '14:00']]), /at most 2/);
  assert.match(A.dayError([['18:00', '09:00']]), /before/);
  assert.match(A.dayError([['09:00', '09:00']]), /before/);
  assert.match(A.dayError([['9:00', '18:00']]), /like 09:00/);
  assert.match(A.dayError([['24:00', '25:00']]), /like 09:00/);
  assert.match(A.dayError([['', '']]), /like 09:00/);
  assert.match(A.dayError([['09:00', '14:00'], ['13:00', '18:00']]), /overlap/);
  assert.match(A.dayError('09:00-18:00'), /opening times/);
  const week = { mon: [['09:00', '18:00']], tue: [['18:00', '09:00']], wed: [], thu: [], fri: [], sat: [], sun: [] };
  assert.deepEqual(Object.keys(A.hoursErrors(week)), ['tue']);
  assert.deepEqual(Object.keys(A.hoursErrors({})).length, 7, 'missing days are errors');
  assert.match(A.validateSetting('hours.week', week), /^Tuesday: /);
  assert.equal(A.validateSetting('hours.week', { ...week, tue: [] }), '');
});

test('closed dates: real YYYY-MM-DD, once each, at most 60', () => {
  assert.equal(A.closedDatesError([]), '');
  assert.equal(A.closedDatesError(['2026-12-02', '2026-12-03']), '');
  assert.match(A.closedDatesError(['2026-02-30']), /like 2026-12-02/);
  assert.match(A.closedDatesError(['2/12/2026']), /like/);
  assert.match(A.closedDatesError(['2026-12-02', '2026-12-02']), /twice/);
  const many = Array.from({ length: 61 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  assert.match(A.closedDatesError(many), /60/);
  assert.equal(A.closedDatesError(many.slice(0, 60)), '');
  assert.match(A.closedDatesError('2026-12-02'), /one by one/);
});

test('phones: display, WhatsApp and tel links from E.164', () => {
  assert.equal(A.phoneText('+971501234567'), '+971 50 123 4567');
  assert.equal(A.phoneText('+97143334444'), '+971 4 333 4444');
  assert.equal(A.phoneText('+447700900123'), '+447700900123');
  assert.equal(A.waLink('+971501234567'), 'https://wa.me/971501234567');
  assert.equal(A.waLink('0501234567'), null);
  assert.equal(A.waLink('+971 50 123'), null);
  assert.equal(A.waLink('+12'), null);
  assert.equal(A.waLink('javascript:alert(1)'), null);
  assert.equal(A.linkHref('tel:+971501234567'), 'tel:+971501234567');
  assert.equal(A.linkHref('tel:+9715;x'), null);
  assert.equal(A.linkHref('mailto:sara@example.ae'), 'mailto:sara@example.ae');
  assert.equal(A.linkHref('mailto:a@b.c?bcc=x@y.z'), null);
  assert.equal(A.linkHref('mailto:"><img>@x.y'), null);
  assert.equal(A.linkHref('javascript:alert(1)'), null);
});

test('CSV export link', () => {
  assert.equal(A.exportHref('https://x.ae/yuzu-admin/api/', 'new'), 'https://x.ae/yuzu-admin/api/leads/export.csv?status=new');
  assert.equal(A.exportHref('https://x.ae/a/api/', ''), 'https://x.ae/a/api/leads/export.csv?status=all');
  assert.equal(A.exportHref('/api/', 'a&b=c'), '/api/leads/export.csv?status=a%26b%3Dc');
});

test('pack fields summary uses labels and option labels', () => {
  const defs = [
    { id: 'interest', type: 'choice', label: { en: 'I want to', ar: 'أرغب في' }, options: [{ value: 'buy', label: { en: 'Buy', ar: 'شراء' } }] },
    { id: 'area', type: 'text', label: { en: 'Area or community' } }
  ];
  assert.deepEqual(A.fieldsSummary({ interest: 'buy', area: 'JVC', budget: '', move_in: 'soon' }, defs),
    [['I want to', 'Buy'], ['Area or community', 'JVC'], ['move in', 'soon']]);
  assert.deepEqual(A.fieldsSummary(null, defs), []);
});

test('new settings rules mirror spec/week4.md', () => {
  const ok = {
    pack: 'real_estate', 'leads.enabled': true, 'leads.offer_on_no_info': false, 'leads.fields.email': 'required', 'leads.fields.message': 'off',
    'leads.notify_email': 'sales@marina.ae', 'leads.webhook_url': 'https://hooks.example.com/yuzu', 'hours.enabled': true,
    'hours.timezone': 'Asia/Dubai', 'hours.closed_dates': ['2026-12-02'], 'hours.closed_note.ar': 'م'.repeat(400),
    'privacy.require_consent': true, 'privacy.notice.en': '', 'privacy.policy_url': 'http://x.ae/privacy', 'retention.lead_days': 1095
  };
  assert.deepEqual(A.validateSettings(ok), {});
  assert.equal(A.validateSetting('leads.notify_email', ''), '');
  assert.equal(A.validateSetting('leads.webhook_url', ''), '');
  assert.equal(A.validateSetting('hours.timezone', 'America/Argentina/Buenos_Aires'), '');
  assert.equal(A.validateSetting('hours.timezone', 'UTC'), '');
  const bad = A.validateSettings({
    pack: 'Real Estate!', 'leads.enabled': 'yes', 'leads.fields.email': 'maybe', 'leads.notify_email': 'not-an-email',
    'leads.webhook_url': 'http://hooks.example.com', 'hours.timezone': 'Dubai time', 'hours.closed_dates': ['tomorrow'],
    'hours.closed_note.en': 'x'.repeat(401), 'privacy.notice.ar': 'x'.repeat(401), 'privacy.policy_url': 'javascript:alert(1)',
    'retention.lead_days': 1096, 'hours.week': { mon: [['10:00', '09:00']] }
  });
  assert.deepEqual(Object.keys(bad).sort(), ['hours.closed_dates', 'hours.closed_note.en', 'hours.timezone', 'hours.week', 'leads.enabled',
    'leads.fields.email', 'leads.notify_email', 'leads.webhook_url', 'pack', 'privacy.notice.ar', 'privacy.policy_url', 'retention.lead_days']);
  assert.match(A.validateSetting('retention.lead_days', 0), /1 to 1095/);
});

test('settings diff: the week is one value, other new groups are leaves', () => {
  const s = {
    pack: 'general',
    leads: { enabled: true, fields: { email: 'optional', message: 'optional' }, notify_email: '' },
    hours: { enabled: false, timezone: 'Asia/Dubai', week: { mon: [['09:00', '18:00']], sat: [] }, closed_dates: [], closed_note: { en: '', ar: '' } },
    retention: { chat_days: 30, lead_days: 365 }
  };
  const orig = A.flatten(s);
  assert.deepEqual(orig['hours.week'], { mon: [['09:00', '18:00']], sat: [] });
  assert.equal(orig['leads.fields.email'], 'optional');
  assert.ok(!('hours.week.mon' in orig));
  const cur = { ...orig, 'hours.week': { mon: [['09:00', '18:00']], sat: [['10:00', '14:00']] }, 'leads.fields.email': 'required', 'hours.closed_dates': ['2026-12-02'] };
  const changed = A.changedSettings(orig, cur, ['pack']);
  assert.deepEqual(Object.keys(changed).sort(), ['hours.closed_dates', 'hours.week', 'leads.fields.email']);
  assert.deepEqual(A.unflatten(changed), {
    hours: { week: { mon: [['09:00', '18:00']], sat: [['10:00', '14:00']] }, closed_dates: ['2026-12-02'] },
    leads: { fields: { email: 'required' } }
  });
  assert.deepEqual(A.changedSettings(orig, { ...orig, 'hours.week': { mon: [['09:00', '18:00']], sat: [] } }, []), {});
  assert.equal(A.closestPath('hours.week.mon.0', Object.keys(orig)), 'hours.week');
});

// ---- markdown ----

const P = A.parseMarkdown;

test('markdown: paragraphs, emphasis, code, lists, links', () => {
  assert.deepEqual(P('Hello **big** and *small* and `x<y`'), [{ t: 'p', c: ['Hello ', { t: 'b', c: ['big'] }, ' and ', { t: 'i', c: ['small'] }, ' and ', { t: 'code', text: 'x<y' }] }]);
  assert.deepEqual(P('a\nb\n\nc').map((b) => b.c), [['a\nb'], ['c']]);
  assert.deepEqual(P('- one\n- **two**\n\n1. first\n2) second'), [
    { t: 'ul', items: [['one'], [{ t: 'b', c: ['two'] }]] },
    { t: 'ol', items: [['first'], ['second']] }
  ]);
  assert.deepEqual(P('```js\nlet a = "<b>";\n```\nafter'), [{ t: 'pre', text: 'let a = "<b>";' }, { t: 'p', c: ['after'] }]);
  assert.deepEqual(P('## Fees'), [{ t: 'h', c: ['Fees'] }]);
  assert.deepEqual(P('See [Rentals](https://x.ae/rent).'), [{ t: 'p', c: ['See ', { t: 'a', href: 'https://x.ae/rent', c: ['Rentals'] }, '.'] }]);
  assert.deepEqual(P('snake_case_name stays'), [{ t: 'p', c: ['snake_case_name stays'] }]);
  assert.deepEqual(P('2 * 3 * 4'), [{ t: 'p', c: ['2 * 3 * 4'] }]);
  assert.deepEqual(P('ابحث عن **شقة** في دبي'), [{ t: 'p', c: ['ابحث عن ', { t: 'b', c: ['شقة'] }, ' في دبي'] }]);
});

test('markdown: hostile input stays text', () => {
  const flat = (x) => JSON.stringify(x);
  assert.deepEqual(P('<img src=x onerror=alert(1)>'), [{ t: 'p', c: ['<img src=x onerror=alert(1)>'] }]);
  for (const s of ['[Click](javascript:alert(1))', '[x](JAVASCRIPT:alert(1))', '[x](data:text/html,<b>)', '[x](//evil.com)', '[x]( javascript:alert(1))', '[x](https:/\\evil.com)']) {
    assert.ok(!flat(P(s)).includes('"t":"a"'), s);
  }
  assert.ok(!flat(P('```\n<script>alert(1)</script>')).includes('"t":"a"'), 'unclosed fence');
  assert.deepEqual(P('```\n<script>x</script>'), [{ t: 'pre', text: '<script>x</script>' }]);
});

test('markdown: nested and broken input never hangs', () => {
  const inputs = [
    '*'.repeat(20000), '**'.repeat(10000), '_'.repeat(20000), '`'.repeat(20000), '['.repeat(20000), '[a]('.repeat(5000),
    '*a'.repeat(10000), '**a *b _c `d'.repeat(2000), '- '.repeat(10000), '```\n'.repeat(5000), '# '.repeat(10000),
    '[x](https://a.com/' + '('.repeat(5000), ('**' + '*'.repeat(50) + 'x').repeat(300), '\n'.repeat(20000), 'x'.repeat(100000)
  ];
  const t0 = Date.now();
  for (const s of inputs) P(s);
  assert.ok(Date.now() - t0 < 2000, 'took ' + (Date.now() - t0) + ' ms');
  let deep = 'x';
  for (let i = 0; i < 200; i++) deep = '**' + deep + '**';
  assert.ok(Array.isArray(P(deep)));
});

function fakeDocument() {
  const mk = (tag) => ({
    tag, attrs: {}, children: [], textContent: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener() {}
  });
  return { createElement: mk, createTextNode: (t) => ({ text: t }) };
}

test('renderMarkdown builds elements with text only', () => {
  A._setDocument(fakeDocument());
  const nodes = A.renderMarkdown('Hi <b>x</b> **bold**\n\n- [ok](https://ok.ae)\n- [bad](javascript:alert(1))\n\n```\n<img onerror=x>\n```');
  assert.deepEqual(nodes.map((n) => n.tag), ['p', 'ul', 'pre']);
  assert.deepEqual(nodes[0].children[0], { text: 'Hi <b>x</b> ' });
  assert.equal(nodes[0].children[1].tag, 'strong');
  const [ok, bad] = nodes[1].children;
  assert.equal(ok.children[0].tag, 'a');
  assert.equal(ok.children[0].attrs.href, 'https://ok.ae');
  assert.equal(ok.children[0].attrs.rel, 'noopener noreferrer');
  assert.deepEqual(bad.children, [{ text: '[bad](javascript:alert(1))' }]);
  assert.equal(nodes[2].children[0].tag, 'code');
  assert.equal(nodes[2].children[0].textContent, '<img onerror=x>');
  const walk = (n) => [n.tag, ...(n.children || []).flatMap(walk)].filter(Boolean);
  const tags = nodes.flatMap(walk);
  assert.ok(tags.every((t) => ['p', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'a'].includes(t)), tags.join());
});
