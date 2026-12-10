// @ts-check
// Runner of spec/fixtures/hours.json (spec/v0.3.md 21.5) and port of the `hours:` tests of
// packages/php-core/tests/LeadTest.php.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hours, loadZones } from '../src/support/hours.js';
import { fileResources, loadFixture, memoryResources } from './support.js';

const fixtures = loadFixture('hours.json');
const zones = await loadZones(fileResources());

/**
 * @param {Record<string, unknown>} config
 * @param {number} [nowMs]
 */
const hours = (config, nowMs) => new Hours(config, { zones, now: nowMs === undefined ? undefined : () => nowMs });

test('hours.json: status, openNow, today, nextOpen, nextOpenLabel and promptLine at fixed instants', () => {
  assert.ok(fixtures.hours.length > 50, 'hours.json has its instants');
  for (const c of fixtures.hours) {
    const h = hours(fixtures.configs[c.config]);
    const at = c.at * 1000;
    const e = c.expected;
    const label = `${c.config} ${c.at_utc} (${c.what})`;
    assert.equal(at, Date.parse(c.at_utc), `${label}: at and at_utc agree`);
    assert.deepEqual(h.status(at), e.status, `${label} (status)`);
    assert.deepEqual(Object.keys(h.status(at)), Object.keys(e.status), `${label} (status key order)`);
    assert.equal(h.openNow(at), e.open_now, `${label} (openNow)`);
    assert.equal(h.today(at), e.today, `${label} (today)`);
    assert.equal(h.nextOpen(at), e.status.next_open, `${label} (nextOpen)`);
    assert.equal(h.nextOpenLabel('en', at), e.next_open_label.en, `${label} (label en)`);
    assert.equal(h.nextOpenLabel('ar', at), e.next_open_label.ar, `${label} (label ar)`);
    assert.equal(h.promptLine(at), e.prompt_line, `${label} (promptLine)`);
    // the clock option gives the same answers as an explicit instant
    const clocked = hours(fixtures.configs[c.config], at);
    assert.deepEqual(clocked.status(), e.status, `${label} (status from the clock)`);
    assert.equal(clocked.promptLine(), e.prompt_line, `${label} (promptLine from the clock)`);
  }
});

test('hours.json: validateWeek', () => {
  for (const c of fixtures.validate_week) {
    assert.deepEqual(Hours.validateWeek(c.input), { week: c.week, error: c.error, where: c.where }, c.name);
  }
});

test('hours.json: normaliseWeek', () => {
  for (const c of fixtures.normalise_week) {
    assert.deepEqual(Hours.normaliseWeek(c.input), c.expected, c.name);
  }
});

test('hours.json: validDate and validZone', () => {
  for (const c of fixtures.valid_date) {
    assert.equal(Hours.validDate(c.input), c.valid, JSON.stringify(c.input));
  }
  for (const c of fixtures.valid_zone) {
    assert.equal(Hours.validZone(c.input, zones), c.valid, JSON.stringify(c.input));
    assert.equal(Hours.validZone(c.input, [...zones]), c.valid, `${JSON.stringify(c.input)} (array)`);
  }
});

test('hours: loadZones reads the synced resources/timezones.json once per resources object', async () => {
  const resources = fileResources();
  const a = await loadZones(resources);
  assert.equal(a, await loadZones(resources), 'cached');
  assert.ok(a.size > 400);
  assert.ok(Hours.validZone('Asia/Kolkata', a));
  assert.ok(Hours.validZone('Asia/Dubai', a));
  // PHP's listIdentifiers() leaves out backward links such as Asia/Calcutta; Intl accepts them
  assert.equal(Hours.validZone('Asia/Calcutta', a), fixtures.valid_zone.find((/** @type {any} */ c) => c.input === 'Asia/Calcutta').valid);
  assert.equal(Hours.validZone('Asia/Calcutta', a), false);
  assert.equal(Hours.validZone('Asia/Calcutta'), true, 'without a list, whatever Intl accepts');
  assert.equal(new Hours({ enabled: true, timezone: 'Asia/Calcutta' }, { zones: a }).timezone(), 'Asia/Dubai');
  assert.equal(new Hours({ enabled: true, timezone: 'Asia/Kolkata' }, { zones: a }).timezone(), 'Asia/Kolkata');

  const small = memoryResources({ 'timezones.json': '["Asia/Dubai","Europe/London"]' });
  assert.deepEqual([...(await loadZones(small))], ['Asia/Dubai', 'Europe/London']);
  await assert.rejects(loadZones(memoryResources({})), /timezones\.json is missing/);
  await assert.rejects(loadZones(memoryResources({ 'timezones.json': '{"a":1}' })), /not a list/);
});

// ------------------------------------------------------------------ ports of LeadTest.php

/** @param {Record<string, unknown>} [extra] */
function officeHours(extra = {}) {
  return hours({
    enabled: true,
    timezone: 'Asia/Dubai',
    week: {
      mon: [['09:00', '13:00'], ['16:00', '20:00']], tue: [['09:00', '18:00']], wed: [['09:00', '18:00']],
      thu: [['09:00', '18:00']], fri: [], sat: [], sun: [['09:00', '18:00']],
    },
    closed_dates: [],
    closed_note: { en: 'Closed for Eid.', ar: 'مغلق للعيد.' },
    ...extra,
  });
}

/** @param {string} local "YYYY-MM-DD HH:MM" in Dubai (UTC+4) */
const dubai = (local) => Date.parse(local.replace(' ', 'T') + ':00+04:00');
/** @param {string} utc "YYYY-MM-DD HH:MM" in UTC */
const utc = (utc) => Date.parse(utc.replace(' ', 'T') + ':00Z');

test('hours: open now, split days, today label and next opening', () => {
  const h = officeHours();
  // 2026-12-07 is a Monday
  assert.equal(h.openNow(dubai('2026-12-07 10:00')), true);
  assert.equal(h.openNow(dubai('2026-12-07 14:00')), false, 'lunch break');
  assert.equal(h.openNow(dubai('2026-12-07 16:00')), true, 'start is inclusive');
  assert.equal(h.openNow(dubai('2026-12-07 20:00')), false, 'end is exclusive');
  assert.equal(h.today(dubai('2026-12-07 08:00')), '09:00–13:00, 16:00–20:00');
  assert.equal(h.status(dubai('2026-12-07 14:00')).next_open, '2026-12-07T16:00:00+04:00');
  assert.equal(h.status(dubai('2026-12-07 10:00')).next_open, null, 'no next opening while open');
  // Thursday evening: Friday and Saturday closed, Sunday opens
  const s = h.status(dubai('2026-12-10 19:00'));
  assert.equal(s.open_now, false);
  assert.equal(s.next_open, '2026-12-13T09:00:00+04:00');
  assert.equal(h.nextOpenLabel('en', dubai('2026-12-10 19:00')), 'Sun 9:00');
  assert.equal(h.nextOpenLabel('ar', dubai('2026-12-10 19:00')), 'الأحد 9:00');
  assert.equal(h.today(dubai('2026-12-11 12:00')), '', 'closed on Friday');
  assert.deepEqual(s.closed_note, { en: 'Closed for Eid.', ar: 'مغلق للعيد.' });
});

test('hours: closed dates, time zone, 14-day search and disabled hours', () => {
  const h = officeHours({ closed_dates: ['2026-12-13', '2026-12-14'] });
  assert.equal(h.status(dubai('2026-12-10 19:00')).next_open, '2026-12-15T09:00:00+04:00', 'closed dates are skipped');
  assert.equal(h.today(dubai('2026-12-14 10:00')), '');
  assert.equal(h.openNow(dubai('2026-12-14 10:00')), false);

  // The same instant given in UTC: 05:30 UTC = 09:30 in Dubai on a Tuesday
  assert.equal(h.openNow(utc('2026-12-08 05:30')), true);
  const london = officeHours({ timezone: 'Europe/London' });
  assert.equal(london.openNow(utc('2026-12-08 05:30')), false);
  assert.equal(london.status(utc('2026-12-08 05:30')).next_open, '2026-12-08T09:00:00+00:00');
  // Across a DST change (London, 29 March 2026): still 09:00 local
  const weekdays = { mon: [['09:00', '17:00']], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
  const dst = hours({ enabled: true, timezone: 'Europe/London', week: weekdays });
  assert.equal(dst.status(utc('2026-03-27 12:00')).next_open, '2026-03-30T09:00:00+01:00');

  const never = hours({ enabled: true, week: [] });
  assert.equal(never.status(dubai('2026-12-07 10:00')).next_open, null, 'nothing within 14 days');
  assert.equal(never.openNow(dubai('2026-12-07 10:00')), false);

  const off = new Hours({ enabled: false });
  assert.equal(off.openNow(), true);
  const st = off.status();
  assert.deepEqual({ enabled: st.enabled, open_now: st.open_now, today: st.today, next_open: st.next_open }, { enabled: false, open_now: true, today: '', next_open: null });
  assert.deepEqual(Object.keys(st).slice(0, 4), ['enabled', 'open_now', 'today', 'next_open']);
  assert.equal(off.promptLine(), '');
});

test('hours: week validation refuses overnight, overlapping and malformed ranges', () => {
  const overnight = Hours.validateWeek({ fri: [['22:00', '02:00']] });
  assert.equal(overnight.week, null, 'overnight');
  assert.match(String(overnight.error), /end after it starts/);
  assert.equal(Hours.validateWeek({ mon: [['09:00', '13:00'], ['12:00', '18:00']] }).week, null, 'overlap');
  assert.equal(Hours.validateWeek({ mon: [['9:00', '13:00']] }).week, null, 'H:MM');
  assert.equal(Hours.validateWeek({ mon: [['09:00', '24:00']] }).week, null, '24:00');
  assert.equal(Hours.validateWeek({ mon: [['09:00', '10:00'], ['11:00', '12:00'], ['13:00', '14:00']] }).week, null, '3 ranges');
  assert.equal(Hours.validateWeek({ funday: [] }).week, null);
  assert.equal(Hours.validateWeek([['09:00', '10:00']]).week, null, 'a list, not days');
  const ok = Hours.validateWeek({ mon: [['16:00', '20:00'], ['09:00', '13:00']] }).week;
  assert.ok(ok !== null);
  assert.deepEqual(ok.mon, [['09:00', '13:00'], ['16:00', '20:00']], 'sorted');
  assert.deepEqual(ok.sun, [], 'missing days are closed');
  assert.equal(Object.keys(ok).length, 7);
});

test('hours: prompt line summarises the week and says open or closed', () => {
  const h = officeHours({ closed_dates: ['2026-12-25', '2020-01-01'] });
  const line = h.promptLine(dubai('2026-12-10 19:00'));
  assert.ok(line.includes('Opening hours (Asia/Dubai time): Mon 09:00–13:00, 16:00–20:00; Tue–Thu 09:00–18:00; Fri, Sat closed; Sun 09:00–18:00.'), line);
  assert.ok(line.includes('Also closed on 2026-12-25.'), line);
  assert.ok(!line.includes('2020-01-01'), 'past dates left out');
  assert.ok(line.includes('Right now: closed, opens Sun 13 Dec 9:00.'), line);
  assert.ok(line.includes('Closed for Eid.'), line);
  assert.ok(h.promptLine(dubai('2026-12-08 10:00')).includes('Right now: open.'));
});
