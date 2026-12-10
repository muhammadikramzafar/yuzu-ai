// @ts-check
// scheduled() (spec 15.1): the plain-PHP cron.php logic behind the Docker timer, Worker Cron
// Triggers and Next.js yuzuCron.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeYuzu } from './n5-support.js';
import { FakeTransport } from './n4-support.js';
import { LOCK } from '../src/scheduler.js';
import { VERSION } from '../src/yuzu.js';
import { dbNow } from '../src/store/database.js';

const PAGE = '<!DOCTYPE html><html><head><title>Home</title></head><body><main><h1>Welcome</h1><p>'
  + 'We sell villas and apartments in Dubai Marina and Jumeirah Village Circle. '.repeat(12) + '</p></main></body></html>';

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [options]
 */
async function site(t, options = {}) {
  const tr = new FakeTransport();
  tr.page('https://example.ae/', PAGE);
  return makeYuzu(options, { t, runtime: { transport: tr, resolve: { 'example.ae': ['93.184.215.14'] } } });
}

test('scheduled: clean-up, then waits for the first crawl from the panel', async (t) => {
  const y = await site(t);
  const r = await y.app.scheduled();
  assert.equal(r.ok, true);
  assert.equal(r.version, VERSION);
  assert.deepEqual(r.cleanup, [0, 0, 0, 0]);
  assert.equal(r.crawl, 'waiting for the first crawl from the admin panel');
  assert.equal(await (await y.yuzu()).store().state(LOCK), null, 'the lock is released');
});

test('scheduled: another run holding the lock is not overlapped', async (t) => {
  const y = await site(t);
  await (await y.yuzu()).store().setState(LOCK, '1', 300);
  assert.deepEqual(await y.app.scheduled(), { ok: true, skipped: 'another run is still working' });
  y.runtime.advance(301_000);
  assert.equal((await y.app.scheduled()).ok, true, 'a stale lock expires');
});

test('scheduled: no site address, crawl off, clean-up off', async (t) => {
  const y = await site(t, { config: { site: { url: '' } } });
  assert.equal((await y.app.scheduled()).crawl, 'no site address set');
  const off = await y.app.scheduled({ crawl: false, cleanup: false });
  assert.equal(off.crawl, 'off');
  assert.equal(off.cleanup, 'off');
});

test('scheduled: fresh pages are kept; a stale crawl is refreshed within the budget; 0 days turns refresh off', async (t) => {
  const y = await site(t);
  const store = (await y.yuzu()).store();
  await store.setMeta('crawl_finished_at', dbNow(y.runtime.now(), -86400));
  assert.match(String((await y.app.scheduled()).crawl), /^pages are fresh \(last crawl /);
  assert.equal((await y.app.scheduled({ recrawlDays: 0 })).crawl, 'refresh turned off');

  await store.setMeta('crawl_finished_at', dbNow(y.runtime.now(), -8 * 86400));
  const r = await y.app.scheduled({ budgetSeconds: 20 });
  const crawl = /** @type {Record<string, unknown>} */ (r.crawl);
  assert.equal(crawl.started, true);
  assert.equal(crawl.done, true);
  assert.equal(crawl.indexed, 1);
  const hits = await (await y.yuzu()).index().search('villas marina');
  assert.equal(hits[0]?.url, 'https://example.ae/');
});

test('scheduled: recrawl_days comes from the host config cron group', async (t) => {
  const y = await site(t, { config: { cron: { recrawl_days: 30 } } });
  const store = (await y.yuzu()).store();
  await store.setMeta('crawl_finished_at', dbNow(y.runtime.now(), -8 * 86400));
  assert.match(String((await y.app.scheduled()).crawl), /^pages are fresh/);
});

test('scheduled: clean-up deletes old chats', async (t) => {
  const y = await site(t);
  const db = y.db;
  await db.insert('conversations', { token: 'a'.repeat(32), ip_hash: 'x', start_page: null, lang: 'en', message_count: 0, created_at: dbNow(y.runtime.now(), -40 * 86400), last_message_at: dbNow(y.runtime.now(), -40 * 86400) });
  const r = await y.app.scheduled({ crawl: false });
  assert.equal(/** @type {number[]} */ (r.cleanup)[0], 1, 'the 40-day-old chat is deleted');
});
