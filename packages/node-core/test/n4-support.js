// @ts-check
/**
 * Test helpers for package N4 (providers and routing): ports of the fakes in
 * packages/php-core/tests/support.php (FakeTransport, ScriptedProvider, ThrowingProvider,
 * FakeGate) and a fresh SQLite Store with a shared fake clock.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESOURCES_DIR } from './support.js';
import { openDatabase } from './store-support.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { Defaults } from '../src/config/defaults.js';
import { Catalog } from '../src/providers/catalog.js';
import { Result } from '../src/providers/result.js';
import { Hold } from '../src/ai/hold.js';
import { NoPaidGate, monthWindow } from '../src/ai/budget-gate.js';
import { Router } from '../src/ai/router.js';
import { noResponse } from '../src/http/transport.js';

/** @typedef {import('../src/http/transport.js').OutRequest} OutRequest */
/** @typedef {import('../src/http/transport.js').OutResponse} OutResponse */
/** @typedef {import('../src/providers/provider.js').ChatMessage} ChatMessage */
/** @typedef {import('../src/providers/provider.js').GenerateOptions} GenerateOptions */
/** @typedef {import('../src/ai/chain-entry.js').ChainEntry} ChainEntry */

/** The synced providers.json, parsed. */
export const PROVIDERS_JSON = JSON.parse(readFileSync(join(RESOURCES_DIR, 'providers.json'), 'utf8'));

/** A fresh Catalog over the bundled providers.json (PHP: new Catalog()). */
export function catalog() {
  return new Catalog(PROVIDERS_JSON);
}

/** 2026-12-08 12:00:00 UTC */
export const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);

/**
 * A controllable clock (epoch ms) shared by Store, Router and adapters.
 * @param {number} [start]
 */
export function clock(start = T0) {
  let t = start;
  return {
    now: () => t,
    /** @param {number} ms */
    advance(ms) {
      t += ms;
    },
    /** @param {number} ms */
    set(ms) {
      t = ms;
    },
  };
}

/**
 * Port of PHP's FakeTransport: replays queued responses; records requests with the JSON body
 * decoded (`requests`), GET pages by exact URL (`page()`), and every raw OutRequest (`calls`).
 */
export class FakeTransport {
  constructor() {
    /** @type {OutResponse[]} */
    this.queue = [];
    /** @type {{ url: string, method: string, headers: Record<string, string>, body: any, pin?: string[], checkIp?: (ip: string) => boolean }[]} */
    this.requests = [];
    /** @type {OutRequest[]} */
    this.calls = [];
    /** @type {Map<string, { status: number, headers: Record<string, string>, body: string }>} */
    this.pages = new Map();
    /** @type {string[]} */
    this.fetched = [];
  }

  /**
   * @param {number} status
   * @param {unknown} [body] encoded with JSON.stringify ({} for PHP's [])
   * @param {Record<string, string>} [headers]
   * @returns {this}
   */
  push(status, body = {}, headers = {}) {
    this.queue.push({ status, headers, body: JSON.stringify(body), error: null, timedOut: false });
    return this;
  }

  /** @returns {this} */
  pushTimeout() {
    this.queue.push({ status: 0, headers: {}, body: '', error: 'cURL error 28', timedOut: true });
    return this;
  }

  /**
   * Serve body at url for GET (content type defaults to HTML).
   * @param {string} url
   * @param {string} body
   * @param {number} [status]
   * @param {Record<string, string>} [headers]
   * @returns {this}
   */
  page(url, body, status = 200, headers = { 'content-type': 'text/html; charset=utf-8' }) {
    this.pages.set(url, { status, headers, body });
    return this;
  }

  /**
   * @param {OutRequest} req
   * @returns {Promise<OutResponse>}
   */
  async send(req) {
    this.calls.push(req);
    if (req.method === 'GET') {
      this.fetched.push(req.url);
      const p = this.pages.get(req.url);
      if (p !== undefined) {
        return { status: p.status, headers: p.headers, body: p.body.slice(0, req.maxBytes ?? p.body.length), error: null, timedOut: false };
      }
      if (this.queue.length === 0) {
        return { status: 404, headers: { 'content-type': 'text/html' }, body: 'Not found', error: null, timedOut: false };
      }
    }
    /** @type {any} */
    let body = {};
    try {
      body = req.body === null ? null : JSON.parse(req.body);
    } catch {
      body = {};
    }
    /** @type {{ url: string, method: string, headers: Record<string, string>, body: any, pin?: string[], checkIp?: (ip: string) => boolean }} */
    const record = { url: req.url, method: req.method, headers: req.headers, body };
    if (req.pin !== undefined) {
      record.pin = req.pin;
    }
    if (req.checkIp !== undefined) {
      record.checkIp = req.checkIp;
    }
    this.requests.push(record);
    return this.queue.shift() ?? noResponse('no fake response queued');
  }

  /**
   * An OpenAI-format answer (PHP FakeTransport::ok()).
   * @param {string} text
   */
  static ok(text) {
    return {
      choices: [{ message: { content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
  }
}

/** Port of ScriptedProvider: returns scripted results and counts calls. */
export class ScriptedProvider {
  /**
   * @param {string} name
   * @param {string[]} statuses "ok" or a failure status, used in order (last one repeats)
   * @param {number|null} [retryAfter]
   */
  constructor(name, statuses, retryAfter = null) {
    this.name = name;
    this.statuses = [...statuses];
    this.retryAfter = retryAfter;
    this.calls = 0;
    /** @type {GenerateOptions[]} */
    this.options = [];
    /** @type {ChatMessage[][]} */
    this.messages = [];
  }

  /**
   * @param {ChatMessage[]} messages
   * @param {GenerateOptions} [options]
   * @returns {Promise<Result>}
   */
  async generate(messages, options = {}) {
    this.calls++;
    this.options.push(options);
    this.messages.push(messages);
    const status = this.statuses.length > 1 ? /** @type {string} */ (this.statuses.shift()) : this.statuses[0];
    const r = new Result();
    r.provider = this.name;
    r.model = 'm';
    r.status = status;
    r.ok = status === 'ok';
    r.text = r.ok ? 'answer from ' + this.name : '';
    r.retryAfter = this.retryAfter;
    return r;
  }

  slot() {
    return this.name + ':m';
  }

  provider() {
    return this.name;
  }

  model() {
    return 'm';
  }
}

/** Port of ThrowingProvider: throws (a broken adapter); counts calls. */
export class ThrowingProvider {
  /** @param {string} name */
  constructor(name) {
    this.name = name;
    this.calls = 0;
  }

  /** @returns {Promise<Result>} */
  async generate() {
    this.calls++;
    throw new Error('adapter exploded');
  }

  slot() {
    return this.name + ':m';
  }

  provider() {
    return this.name;
  }

  model() {
    return 'm';
  }
}

/** Port of FakeGate: allows or refuses, hands out holds, records every reserve and settle. */
export class FakeGate {
  /**
   * @param {boolean} [allowed]
   * @param {boolean} [room]
   * @param {number} [holdMicros]
   * @param {() => number} [now]
   */
  constructor(allowed = true, room = true, holdMicros = 5000, now = () => T0) {
    this.allowed = allowed;
    this.room = room;
    this.holdMicros = holdMicros;
    this.now = now;
    /** @type {{ slot: string, input: number, max_output: number }[]} */
    this.reserved = [];
    /** @type {{ hold: Hold, status: string, cost: number, billing: string, result: Result }[]} */
    this.settled = [];
    this.next = 1;
    /** Throw from settle() (a broken gate). */
    this.throwOnSettle = false;
  }

  async paidAllowed() {
    return this.allowed;
  }

  /**
   * @param {ChainEntry} entry
   * @param {number} inputTokens
   * @param {number} maxOutputTokens
   */
  async reserve(entry, inputTokens, maxOutputTokens) {
    this.reserved.push({ slot: entry.slot(), input: inputTokens, max_output: maxOutputTokens });
    if (!this.room) {
      return null;
    }
    return new Hold(this.next++, monthWindow(this.now()).month, this.holdMicros, entry.slot());
  }

  /**
   * @param {Hold} hold
   * @param {Result} result
   * @param {number} costMicros
   */
  async settle(hold, result, costMicros) {
    this.settled.push({ hold, status: result.status, cost: costMicros, billing: result.billing, result });
    if (this.throwOnSettle) {
      throw new Error('gate exploded');
    }
  }

  async status() {
    return new NoPaidGate(this.now).status();
  }

  /** Holds handed out and not yet settled. */
  open() {
    return (this.next - 1) - this.settled.length;
  }
}

/** Default limits (PHP: Defaults::all()['limits']). @returns {Record<string, unknown>} */
export function defaultLimits() {
  return /** @type {Record<string, unknown>} */ ({ ...Defaults.all().limits });
}

/**
 * A fresh, installed SQLite database and a Store on the given clock (PHP: make_yuzu()->store()).
 * Call `cleanup()` when done (t.after).
 * @param {{ now: () => number }} [clk]
 */
export async function freshStore(clk = clock()) {
  const opened = await openDatabase('sqlite');
  await new Schema(opened.db).migrate();
  const store = new Store(opened.db, { now: clk.now });
  return { store, db: opened.db, clock: clk, cleanup: opened.cleanup };
}

/**
 * PHP's router_with() helpers: a Router over a fresh store, sharing one clock.
 * @param {import('node:test').TestContext} t closes the database after the test
 * @param {readonly any[]} entries
 * @param {Record<string, unknown>} [limits] merged over the defaults
 * @param {any} [gate]
 * @param {string} [mode]
 */
export async function routerWith(t, entries, limits = {}, gate = null, mode = 'free_only') {
  const env = await freshStore();
  t.after(env.cleanup);
  const logs = /** @type {{ level: string, message: string }[]} */ ([]);
  const router = new Router(entries, env.store, { ...defaultLimits(), ...limits }, gate, mode, {
    now: env.clock.now,
    log: (level, message) => logs.push({ level, message }),
  });
  return { router, store: env.store, db: env.db, clock: env.clock, logs };
}
