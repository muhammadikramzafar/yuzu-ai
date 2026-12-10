// @ts-check
/**
 * scheduled() (spec 15.1): the plain-PHP cron.php logic. A {state} lock so two runs never
 * overlap, install, clean-up (budget sweep first), then the crawl: continue a running crawl, or
 * start a refresh when the last finished crawl is older than recrawlDays (never the first crawl:
 * the owner starts that in the panel). The report has cron.php's keys.
 */

import { errorClass } from './support/errors.js';
import { VERSION } from './yuzu.js';
import { parseUtcStamp, phpInt, phpString, phpTrim, unixSeconds } from './support/php.js';

/** @typedef {import('./yuzu.js').Shared} Shared */
/** @typedef {import('./yuzu.js').Yuzu} Yuzu */

/**
 * @typedef {object} ScheduledOptions
 * @property {number} [budgetSeconds]  crawl time (default 50)
 * @property {boolean} [crawl]         default true
 * @property {boolean} [cleanup]       default true (the Worker's 5-minute trigger passes false)
 * @property {number} [recrawlDays]    default config.cron.recrawl_days, else 7
 */

export const LOCK = 'scheduled_lock';
export const LOCK_SECONDS = 300;

/**
 * @param {Shared} shared
 * @param {() => Promise<Yuzu>} scope
 * @param {ScheduledOptions} opts
 * @param {() => Promise<void>} install
 * @returns {Promise<Record<string, unknown>>}
 */
export async function scheduled(shared, scope, opts, install) {
  const store = shared.store;
  const budget = Math.max(1, Number.isFinite(opts.budgetSeconds) ? Number(opts.budgetSeconds) : 50);
  if ((await safeState(store, LOCK)) !== null) {
    return { ok: true, skipped: 'another run is still working' };
  }
  await install();
  await store.setState(LOCK, '1', LOCK_SECONDS);
  try {
    const yuzu = await scope();
    /** @type {Record<string, unknown>} */
    const report = { ok: true, version: VERSION };
    report.cleanup = opts.cleanup === false ? 'off' : await yuzu.cleanup();
    report.crawl = opts.crawl === false ? 'off' : await crawl(yuzu, shared, budget, recrawlDays(shared, opts));
    return report;
  } catch (e) {
    shared.runtime.log('error', 'scheduled run failed (' + errorClass(e) + ')');
    return { ok: false, error: 'The scheduled run failed. See the error log.' };
  } finally {
    await store.clearState(LOCK);
  }
}

/**
 * @param {Shared} shared
 * @param {ScheduledOptions} opts
 * @returns {number}
 */
function recrawlDays(shared, opts) {
  if (opts.recrawlDays !== undefined) {
    return phpInt(opts.recrawlDays);
  }
  const cron = shared.config.cron;
  if (cron !== null && typeof cron === 'object' && Object.hasOwn(cron, 'recrawl_days')) {
    return phpInt(/** @type {Record<string, unknown>} */ (cron).recrawl_days);
  }
  return 7;
}

/**
 * Before install the {state} table may not exist: treat that as "no lock".
 * @param {import('./store/store.js').Store} store
 * @param {string} name
 */
async function safeState(store, name) {
  try {
    return await store.state(name);
  } catch {
    return null;
  }
}

/**
 * Continues a crawl in progress, or starts a refresh when the last finished crawl is too old.
 * @param {Yuzu} yuzu
 * @param {Shared} shared
 * @param {number} budget seconds
 * @param {number} days
 * @returns {Promise<Record<string, unknown>|string>}
 */
async function crawl(yuzu, shared, budget, days) {
  if (phpTrim(phpString(yuzu.settings().get('site.url', ''))) === '') {
    return 'no site address set';
  }
  const store = shared.store;
  const now = shared.runtime.now;
  const max = phpInt((await store.meta('admin_crawl_max_pages')) ?? 200);
  const crawler = yuzu.crawler({ max_pages: max > 0 ? max : 200 });
  const state = (await store.meta('crawl_state')) ?? 'idle';
  let started = false;

  if (state !== 'running') {
    const finished = phpString((await store.meta('crawl_finished_at')) ?? '');
    if (days <= 0 || finished === '') {
      return finished === '' ? 'waiting for the first crawl from the admin panel' : 'refresh turned off';
    }
    const age = unixSeconds(now()) - (parseUtcStamp(finished) ?? 0);
    if (age < days * 86400) {
      return 'pages are fresh (last crawl ' + finished + ' UTC)';
    }
    await crawler.start();
    started = true;
  }

  const began = now();
  const totals = { processed: 0, indexed: 0, errors: 0, skipped: 0 };
  /** @type {Record<string, any>} */
  let step;
  do {
    const left = budget - (now() - began) / 1000;
    step = /** @type {Record<string, any>} */ (await crawler.step(Math.max(1, Math.min(15, left))));
    for (const k of /** @type {const} */ (['processed', 'indexed', 'errors', 'skipped'])) {
      totals[k] += phpInt(step[k]);
    }
  } while (!step.done && (now() - began) / 1000 < budget);

  return { started, done: step.done, queued: step.queued, ...totals };
}
