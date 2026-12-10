// @ts-check
// Notifier: the lead email (plain text, header-injection safe; spec/v0.3.md 19 row 33), the
// "no mailer configured" rule (12.2), test() answers (19 row 8) and the onLead callback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeTransport, memorySettingsStore, REPO_DIR, TEST_SECRET } from './support.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { LeadForm } from '../src/leads/lead-form.js';
import { Notifier } from '../src/leads/notifier.js';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const realEstate = JSON.parse(readFileSync(join(REPO_DIR, 'spec', 'packs', 'real_estate.json'), 'utf8'));

/**
 * @typedef {{ to: string, subject: string, body: string, headers: Record<string, string> }} Mail
 * @param {Record<string, unknown>} [config] host config (merged over a site and a notify address)
 * @param {import('../src/leads/notifier.js').NotifierOptions & { mailFrom?: string|null, pack?: object, status?: number }} [opts]
 */
async function setup(config = {}, opts = {}) {
  const crypto = await Crypto.create(TEST_SECRET);
  const settings = await Settings.load(memorySettingsStore(), crypto, Settings.merge({
    site: { name: 'Palm Homes', url: 'https://example.ae/' },
    leads: { notify_email: 'sales@example.ae' },
  }, config));
  const form = new LeadForm(settings, /** @type {any} */ (opts.pack ?? realEstate));
  /** @type {Mail[]} */
  const mails = [];
  /** @type {{ level: string, message: string }[]} */
  const logs = [];
  const transport = fakeTransport({ status: opts.status ?? 200 });
  const { mailFrom = null, pack: _pack, status: _status, ...rest } = opts;
  const notifier = new Notifier(settings, crypto, transport, form, {
    mailer: (to, subject, body, headers) => {
      mails.push({ to, subject, body, headers });
      return true;
    },
    resolver: () => ['93.184.216.34'],
    now: () => NOW,
    log: (level, message) => logs.push({ level, message }),
    ...rest,
  }, mailFrom);
  return { notifier, mails, logs, transport, form, settings };
}

/**
 * A lead as LeadStore.get() returns it, from visitor input cleaned by LeadForm.
 * @param {LeadForm} form
 * @param {Record<string, unknown>} input
 */
function leadFrom(form, input) {
  const [clean, errors] = form.validate(input, 'en');
  assert.deepEqual(Object.keys(errors), []);
  return {
    id: 7, created_at: '2026-12-09 12:00:00', updated_at: '2026-12-09 12:00:00', name: clean.name, phone: clean.phone,
    email: clean.email, message: clean.message, fields: { ...clean.fields }, status: 'new', note: null, page: '/listings/123',
    lang: 'en', conversation_id: 3, ref: 'YZ-AB2C', notified: false, consent_at: '2026-12-09 12:00:00', consent_version: 'v1',
  };
}

// First in the file: the warning is logged once per process.
test('notifier: no mailer configured counts as failed and is logged once per process', async () => {
  const a = await setup({}, { mailer: null });
  const lead = leadFrom(a.form, { name: 'Sara', phone: '0501234567', interest: 'buy' });
  assert.equal(await a.notifier.sendEmail(lead, false), 'failed');
  assert.equal(await a.notifier.sendEmail(lead, false), 'failed');
  assert.deepEqual(a.logs, [{ level: 'warn', message: 'no mailer configured: budget and lead emails are not sent' }]);
  assert.deepEqual(await a.notifier.test(), { email: 'failed', webhook: 'off' }, 'test-notify shows the owner it fails');

  const b = await setup({}, { mailer: undefined });
  assert.equal(await b.notifier.sendEmail(lead, false), 'failed');
  assert.deepEqual(b.logs, [], 'once per process, not per instance');

  const off = await setup({ leads: { notify_email: '' } }, { mailer: null });
  assert.equal(await off.notifier.sendEmail(lead, false), 'off', 'no address: off, as in PHP');
  assert.equal(await off.notifier.notify(lead), false);
});

test('lead: email notification is plain text and header-injection safe', async () => {
  const { notifier, mails, form, logs } = await setup();
  const lead = leadFrom(form, { name: 'Sara\r\nBcc: victim@example.com', phone: '050 123 4567', email: 'Sara@Example.com', interest: 'off_plan', area: 'JVC', message: '<b>hi</b>' });
  assert.equal(await notifier.notify(lead), true);
  assert.equal(mails.length, 1);
  const mail = mails[0];
  assert.equal(mail.to, 'sales@example.ae');
  assert.equal(mail.subject, 'New lead from your website assistant - Ref YZ-AB2C');
  assert.deepEqual(mail.headers, { 'Content-Type': 'text/plain; charset=UTF-8', 'Content-Transfer-Encoding': '8bit', 'MIME-Version': '1.0', 'X-Mailer': 'Yuzu' });
  for (const [k, v] of Object.entries(mail.headers)) {
    assert.doesNotMatch(k + v, /[\r\n]/, 'no CR/LF in headers');
  }
  assert.equal(mail.body, [
    'A visitor asked to be contacted through the assistant on Palm Homes.',
    '',
    'Name: Sara Bcc: victim@example.com',
    'Phone: +971501234567',
    'Email: Sara@Example.com',
    'I want to: Buy off-plan',
    'Area or community: JVC',
    '',
    'Message:',
    '<b>hi</b>',
    '',
    'Page: https://example.ae/listings/123',
    'Language: en',
    'Chat reference: YZ-AB2C (search it under Conversations in the Yuzu admin)',
    'Received: 2026-12-09 12:00:00 UTC',
    '',
    'The visitor agreed to be contacted about this request. Please handle their details with care.',
    '',
  ].join('\n'));
  assert.ok(!mail.body.includes('\r'));
  assert.ok(!mail.body.includes('\nBcc:'), 'name was cleaned to one line');
  assert.deepEqual(logs, []);

  assert.equal(Notifier.headerSafe('Sara\r\nBcc: victim@example.com'), 'Sara Bcc: victim@example.com');
  assert.equal(Notifier.headerSafe('\t a\x00\x1fb\x7f '), 'a b');
});

test('notifier: CR/LF in the subject, recipient and From never reach the headers', async () => {
  const { notifier, mails } = await setup({ leads: { notify_email: 'sales@example.ae\r\nBcc: victim@example.com' } });
  // The address with an injected header is not a valid address once made safe: refused
  assert.equal(await notifier.sendEmail({ name: 'x', ref: 'YZ-AB2C' }, false), 'failed');
  assert.equal(mails.length, 0);

  const ok = await setup({}, { mailFrom: 'yuzu@example.ae' });
  assert.equal(await ok.notifier.sendEmail({ name: 'x', ref: 'YZ-AB2C\r\nBcc: victim@example.com' }, true), 'sent');
  const m = ok.mails[0];
  assert.equal(m.subject, '[Test] New lead from your website assistant - Ref YZ-AB2C Bcc: victim@example.com');
  assert.equal(m.headers.From, 'yuzu@example.ae');
  assert.deepEqual(Object.keys(m.headers), ['Content-Type', 'Content-Transfer-Encoding', 'MIME-Version', 'X-Mailer', 'From']);
  assert.ok(m.body.startsWith('This is a test notification from Yuzu. The details below are made up.\n'));
});

test('notifier: mail_from is used only when it is a valid address after removing control characters', async () => {
  for (const [from, expected] of /** @type {[string|null, string|undefined][]} */ ([
    ['yuzu@example.ae', 'yuzu@example.ae'],
    ['  yuzu@example.ae\n', 'yuzu@example.ae'],
    ['yuzu@example.ae\r\nBcc: victim@example.com', undefined],
    ['Yuzu <yuzu@example.ae>', undefined],
    ['not an address', undefined],
    ['', undefined],
    [null, undefined],
  ])) {
    const { notifier, mails } = await setup({}, { mailFrom: from });
    assert.equal(await notifier.sendEmail({ name: 'x' }, false), 'sent');
    assert.equal(mails[0].headers.From, expected, String(from));
  }
});

test('notifier: test() answers only sent, off or failed; reasons go to the log without personal data', async () => {
  const sent = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } });
  assert.deepEqual(await sent.notifier.test(), { email: 'sent', webhook: 'sent' });
  assert.equal(sent.transport.calls[0].headers['X-Yuzu-Event'], 'lead.test');
  assert.ok(sent.mails[0].subject.startsWith('[Test] '));
  assert.ok(sent.mails[0].body.includes('Received: 2026-12-09 12:00:00 UTC'));
  assert.ok(sent.mails[0].body.includes('Phone: +971500000000'));

  const off = await setup({ leads: { notify_email: '' } });
  assert.deepEqual(await off.notifier.test(), { email: 'off', webhook: 'off' });

  for (const [url, ips, status, reason] of /** @type {[string, string[], number, string][]} */ ([
    ['https://hooks.example.com/x', ['93.184.216.34'], 404, 'lead webhook failed (404)'],
    ['https://internal.example.com/x', ['10.0.0.5'], 200, 'lead webhook refused (blocked)'],
    ['https://nowhere.example.com/x', [], 200, 'lead webhook refused (unresolved)'],
    ['http://hooks.example.com/x', ['93.184.216.34'], 200, 'lead webhook refused (not https)'],
  ])) {
    const s = await setup({ leads: { webhook_url: url } }, { resolver: () => ips, mailer: () => false, status });
    const answer = await s.notifier.test();
    assert.deepEqual(answer, { email: 'failed', webhook: 'failed' }, url);
    assert.deepEqual(s.logs.map((l) => l.message), ['lead email could not be sent', reason]);
    for (const l of s.logs) {
      assert.doesNotMatch(l.message, /Test Visitor|971500000000|visitor@example|sales@example/, 'no personal data in logs');
    }
  }

  const throwing = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, {
    mailer: () => { throw new Error('smtp said no to sales@example.ae'); },
  });
  // A throwing transport counts as no response
  const t2 = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, { mailer: () => { throw new Error('boom'); } });
  const broken = new Notifier(/** @type {any} */ (t2.settings), await Crypto.create(TEST_SECRET), { send: async () => { throw new Error('ECONNRESET'); } }, t2.form, {
    mailer: () => { throw new Error('boom'); }, resolver: () => ['93.184.216.34'], log: (level, message) => t2.logs.push({ level, message }),
  });
  assert.deepEqual(await broken.test(), { email: 'failed', webhook: 'failed' });
  assert.deepEqual(t2.logs.map((l) => l.message), ['lead email could not be sent', 'lead webhook failed (network)']);
  assert.deepEqual(await throwing.notifier.test(), { email: 'failed', webhook: 'sent' });
  assert.ok(throwing.logs.every((l) => !l.message.includes('smtp')), 'the error message is never logged');

  const slow = new Notifier(/** @type {any} */ (t2.settings), await Crypto.create(TEST_SECRET), fakeTransport({ status: 0, timedOut: true, error: 'timeout' }), t2.form, {
    resolver: () => ['93.184.216.34'], log: (level, message) => t2.logs.push({ level, message }),
  });
  assert.equal(await slow.sendWebhook({ id: 1 }, 'lead.created'), 'failed: timeout');
});

test('notifier: on_lead callback result and errors', async () => {
  const lead = { id: 1, name: 'Sara', phone: '+971501234567' };
  /** @type {unknown[]} */
  const seen = [];
  const a = await setup({ leads: { notify_email: '' } }, { onLead: (l) => { seen.push(l.phone); } });
  assert.equal(await a.notifier.notify(lead), true, 'a callback that returns nothing counts as handled');
  assert.deepEqual(seen, ['+971501234567']);

  const b = await setup({ leads: { notify_email: '' } }, { onLead: () => false });
  assert.equal(await b.notifier.notify(lead), false, 'false = not handled');

  const c = await setup({ leads: { notify_email: '' } }, { onLead: async () => { await new Promise((r) => setTimeout(r, 1)); return 'ok'; } });
  assert.equal(await c.notifier.notify(lead), true, 'async callbacks are awaited');

  const d = await setup({ leads: { notify_email: '' } }, { onLead: () => { throw new TypeError('host bug with Sara'); } });
  assert.equal(await d.notifier.notify(lead), false, 'a throwing callback never fails the request');
  assert.deepEqual(d.logs, [{ level: 'error', message: 'on_lead callback failed: TypeError' }]);

  const e = await setup({ leads: { notify_email: '' } }, { onLead: async () => { throw new RangeError('x'); } });
  assert.equal(await e.notifier.notify(lead), false);
  assert.deepEqual(e.logs.map((l) => l.message), ['on_lead callback failed: RangeError']);

  const f = await setup({}, { onLead: () => false });
  assert.equal(await f.notifier.notify(lead), true, 'the email counts');
  const g = await setup({}, { onLead: () => false, mailer: () => false });
  assert.equal(await g.notifier.notify(lead), false, 'nothing succeeded');
});
