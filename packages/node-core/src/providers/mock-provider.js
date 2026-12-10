// @ts-check
/**
 * Port of Providers\MockProvider. Development and tests only: answers without any AI service.
 * A message containing "#429", "#timeout" or "#500" makes this mock fail that way, so the
 * fallback to the next provider can be tried by hand. "#lead" and "#noinfo" end the reply with the
 * [[lead]] or [[no-info]] marker, to try the lead form.
 */

import { mbStrlen, mbSubstr, phpTrim } from '../support/php.js';
import { Result } from './result.js';

/** @typedef {import('./provider.js').ChatMessage} ChatMessage */
/** @typedef {import('./provider.js').GenerateOptions} GenerateOptions */

/** @type {readonly [string, string, number|null][]} */
const FAILURES = Object.freeze([['#429', 'rate_limited', 429], ['#timeout', 'timeout', null], ['#500', 'server_error', 500]]);

/** @typedef {import('./provider.js').Provider} Provider */

/** @implements {Provider} */
export class MockProvider {
  /** @param {string} [name] */
  constructor(name = 'mock') {
    /** @private @readonly */
    this.name = name;
  }

  /** @returns {string} */
  slot() {
    return this.name + ':mock';
  }

  /** @returns {string} */
  provider() {
    return this.name;
  }

  /** @returns {string} */
  model() {
    return 'mock';
  }

  /**
   * @param {ChatMessage[]} messages
   * @param {GenerateOptions} [_options]
   * @returns {Promise<Result>}
   */
  async generate(messages, _options = {}) {
    const r = new Result();
    r.provider = this.name;
    r.model = 'mock';
    r.latencyMs = 1;

    let last = '';
    let system = '';
    for (const m of messages) {
      if (m.role === 'user') {
        last = m.content;
      } else if (m.role === 'system') {
        system = m.content;
      }
    }

    // Only the first mock in the chain fails on demand, so the next one can answer
    if (this.name === 'mock') {
      for (const [tag, status, http] of FAILURES) {
        if (last.includes(tag)) {
          r.status = status;
          r.httpStatus = http;
          r.error = 'Simulated ' + status;
          return r;
        }
      }
    }

    let facts = '';
    const marker = '\nSITE FACTS\n';
    const pos = system.indexOf(marker);
    if (pos !== -1) {
      facts = phpTrim(mbSubstr(system.slice(pos + marker.length), 0, 600));
    }

    r.ok = true;
    r.status = 'ok';
    r.text = `**Test mode** — no AI key is set, so this is a sample reply from the \`${this.name}\` provider.\n\n`
      + 'You asked: "' + mbSubstr(last, 0, 200) + '"'
      + (facts !== '' ? '\n\nThe AI would see these site facts:\n\n' + facts : '');
    if (last.includes('#lead')) {
      r.text += '\n\nI can pass your details to the team.\n[[lead]]';
    }
    if (last.includes('#noinfo')) {
      r.text += '\n[[no-info]]';
    }
    r.inputTokens = Math.ceil(mbStrlen(system + last) / 4);
    r.outputTokens = Math.ceil(mbStrlen(r.text) / 4);
    r.totalTokens = r.inputTokens + r.outputTokens;
    return r;
  }
}
