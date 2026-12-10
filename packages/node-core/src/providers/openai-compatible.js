// @ts-check
/**
 * Port of Providers\OpenAiCompatible: any provider that speaks the OpenAI chat/completions format
 * (Groq, OpenRouter, Cloudflare Workers AI, Gemini's OpenAI endpoint, OpenAI, Mistral, DeepSeek,
 * xAI, Azure OpenAI (v1), the other presets in providers.json, and custom endpoints).
 *
 * Node differences (spec/v0.3.md 11): the body is built with JSON.stringify (providers parse it;
 * bytes need not match PHP). With `sendOptions` (custom endpoint) every request goes through
 * `send()` with those options: on Node the transport connects only to the pinned addresses; on the
 * Worker the options are `{}` (EndpointGuard checked the host by DNS-over-HTTPS). Provider error
 * text is matched as bytes, as PHP's patterns have no /u.
 */

import { phpJsonDecode } from '../support/json.js';
import { asciiLower, phpFloat, phpInt, phpIsNumeric, phpRtrim, phpString, phpTrim } from '../support/php.js';
import { InvalidArgumentError } from '../support/errors.js';
import { Scrub, binaryString } from '../support/scrub.js';
import { post, send } from '../http/transport.js';
import { Result } from './result.js';

/** @typedef {import('../http/transport.js').Transport} Transport */
/** @typedef {import('../http/transport.js').SendOptions} SendOptions */
/** @typedef {import('./provider.js').ChatMessage} ChatMessage */
/** @typedef {import('./provider.js').GenerateOptions} GenerateOptions */
/** @typedef {'bearer'|'api-key'|'x-api-key'} AuthMode */

/** '/quota|rate.?limit|exhausted|credits|neurons/i' without /u, matched on binaryString(). */
const QUOTA = /quota|rate[^\n]?limit|exhausted|credits|neurons/i;

/** @typedef {import('./provider.js').Provider} Provider */

/** @implements {Provider} */
export class OpenAiCompatible {
  /** @type {readonly AuthMode[]} */
  static AUTH_MODES = Object.freeze(/** @type {AuthMode[]} */ (['bearer', 'api-key', 'x-api-key']));

  /**
   * @param {string} provider
   * @param {string} baseUrl
   * @param {string} key
   * @param {string} model
   * @param {Transport} transport
   * @param {Record<string, unknown>} [extra] extra request fields (e.g. reasoning_effort)
   * @param {string} [maxTokensParam]
   * @param {Record<string, string>} [headers] extra request headers
   * @param {string} [auth] how the key is sent; no key = no auth header
   * @param {string[]} [omit] request fields the model rejects (only "temperature" today)
   * @param {string} [billing] 'free'|'paid': class of the chain entry; decides how quota errors are read
   * @param {SendOptions|null} [sendOptions] custom endpoint: every request is sent with these options
   * @param {string[]} [secrets] every credential value, scrubbed from error text (the key is always included)
   * @param {{ now?: () => number }} [options] clock for latencyMs (epoch ms; runtime.now)
   */
  constructor(provider, baseUrl, key, model, transport, extra = {}, maxTokensParam = 'max_tokens', headers = {},
    auth = 'bearer', omit = [], billing = 'free', sendOptions = null, secrets = [], options = {}) {
    if (!OpenAiCompatible.AUTH_MODES.includes(/** @type {AuthMode} */ (auth))) {
      throw new InvalidArgumentError('Yuzu: unknown auth mode ' + auth);
    }
    if (billing !== 'free' && billing !== 'paid') {
      throw new InvalidArgumentError('Yuzu: billing must be free or paid');
    }
    /** @private @readonly */ this.name = provider;
    /** @private @readonly */ this.baseUrl = baseUrl;
    /** @private @readonly */ this.key = key;
    /** @private @readonly */ this.modelId = model;
    /** @private @readonly */ this.transport = transport;
    /** @private @readonly */ this.extra = extra;
    /** @private @readonly */ this.maxTokensParam = maxTokensParam;
    /** @private @readonly */ this.headers = headers;
    /** @private @readonly @type {AuthMode} */ this.auth = /** @type {AuthMode} */ (auth);
    /** @private @readonly */ this.omit = omit;
    /** @private @readonly @type {'free'|'paid'} */ this.billing = billing;
    /** @private @readonly */ this.sendOptions = sendOptions;
    /** @private @readonly */ this.secrets = secrets;
    /** @private @readonly */ this.now = options.now ?? (() => Date.now());
  }

  /** @returns {string} */
  slot() {
    return this.name + ':' + this.modelId;
  }

  /** @returns {string} */
  provider() {
    return this.name;
  }

  /** @returns {string} */
  model() {
    return this.modelId;
  }

  /**
   * Request headers for this provider's auth mode (also used by the model lister).
   * @param {string} auth
   * @param {string} key
   * @returns {Record<string, string>}
   */
  static authHeaders(auth, key) {
    if (key === '') {
      return {};
    }
    switch (auth) {
      case 'api-key':
        return { 'api-key': key };
      case 'x-api-key':
        return { 'x-api-key': key };
      default:
        return { Authorization: 'Bearer ' + key };
    }
  }

  /**
   * @param {ChatMessage[]} messages
   * @param {GenerateOptions} [options]
   * @returns {Promise<Result>}
   */
  async generate(messages, options = {}) {
    const r = new Result();
    r.provider = this.name;
    r.model = this.modelId;
    r.billing = this.billing;

    /** @type {Record<string, unknown>} */
    const body = { ...this.extra };
    body.model = this.modelId;
    body.messages = messages;
    body[this.maxTokensParam] = phpInt(options.max_tokens ?? 800);
    body.temperature = phpFloat(options.temperature ?? 0.4);
    for (const field of this.omit) {
      delete body[field];
    }

    // Fixed headers last, so nothing from the catalog can replace the auth or content type
    /** @type {Record<string, string>} */
    const headers = {
      ...this.headers,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...OpenAiCompatible.authHeaders(this.auth, this.key),
    };
    if (this.key === '') {
      delete headers.Authorization;
      delete headers['api-key'];
      delete headers['x-api-key'];
    }

    const url = phpRtrim(this.baseUrl, '/') + '/chat/completions';
    const payload = JSON.stringify(body);
    const connect = phpInt(options.connect_timeout ?? 5);
    const timeout = phpInt(options.timeout ?? 25);

    const start = this.now();
    const response = this.sendOptions !== null
      ? await send(this.transport, 'POST', url, headers, payload, connect, timeout, this.sendOptions)
      : await post(this.transport, url, headers, payload, connect, timeout);
    r.latencyMs = Math.round(this.now() - start);

    if (response.status === 0) {
      r.status = response.timedOut ? 'timeout' : 'network';
      r.error = this.scrub(phpString(response.error ?? 'No response'));
      return r;
    }

    r.httpStatus = response.status;
    const retry = response.headers['retry-after'];
    if (typeof retry === 'string' && /^[0-9]+$/u.test(retry)) {
      r.retryAfter = phpInt(retry);
    }

    const decoded = phpJsonDecode(response.body);
    /** @type {Record<string, any>} */
    const json = decoded !== null && typeof decoded === 'object' ? decoded : {};

    if (response.status !== 200) {
      const code = response.status;
      r.status = code === 429 ? 'rate_limited'
        : code === 401 || code === 403 ? 'auth'
          : code === 404 ? 'not_found'
            : code >= 500 ? 'server_error'
              : 'bad_request';
      const error = isArr(dig(json, 'error')) ? dig(json, 'error') : (isArr(dig(json, 0, 'error')) ? dig(json, 0, 'error') : {});
      const message = typeof dig(error, 'message') === 'string' ? dig(error, 'message') : '';
      const errorCode = asciiLower((typeof dig(error, 'code') === 'string' ? dig(error, 'code') : '')
        + ' ' + (typeof dig(error, 'type') === 'string' ? dig(error, 'type') : ''));
      if (this.billing === 'paid' && (code === 402 || errorCode.includes('insufficient_quota'))) {
        // The owner's account can't pay: rest this entry, don't retry it
        r.status = 'billing';
      } else if (r.status === 'bad_request' && QUOTA.test(binaryString(message + ' ' + errorCode))) {
        // Free tiers report an exhausted quota as 400/402 with a quota message
        r.status = 'rate_limited';
      }
      r.error = this.scrub('HTTP ' + code + (message !== '' ? ': ' + message : ''));
      return r;
    }

    const choice = dig(json, 'choices', 0);
    /** @type {unknown} */
    let text = dig(choice, 'message', 'content') ?? null;
    if (Array.isArray(text) || isArr(text)) { // content parts
      text = Object.values(/** @type {object} */ (text))
        .map((p) => (isArr(p) ? phpString(dig(p, 'text') ?? '') : ''))
        .join('');
    }
    const finish = phpString(dig(choice, 'finish_reason') ?? '');

    const u = dig(json, 'usage');
    if (isArr(u)) {
      r.inputTokens = tokenCount(u, 'prompt_tokens');
      r.outputTokens = tokenCount(u, 'completion_tokens');
      r.totalTokens = tokenCount(u, 'total_tokens');
    }

    if (typeof text !== 'string' || phpTrim(text) === '') {
      r.status = finish === 'content_filter' ? 'refused' : 'malformed';
      r.error = 'Empty reply' + (finish !== '' ? ' (finish_reason ' + this.scrub(finish) + ')' : '');
      return r;
    }

    r.ok = true;
    r.status = 'ok';
    r.text = phpTrim(text);
    return r;
  }

  /**
   * Never let a key echoed back in an error message reach the logs.
   * @private
   * @param {string} message
   * @returns {string}
   */
  scrub(message) {
    return Scrub.secrets(message, [this.key, ...this.secrets]);
  }
}

/**
 * isset($u[$k]) && is_numeric($u[$k]) ? max(0, (int) $u[$k]) : null
 * @param {Record<string, unknown>} u
 * @param {string} k
 * @returns {number|null}
 */
export function tokenCount(u, k) {
  const v = dig(u, k);
  return v !== undefined && v !== null && phpIsNumeric(v) ? Math.max(0, phpInt(v)) : null;
}

/**
 * is_array() for decoded JSON.
 * @param {unknown} x
 * @returns {x is Record<string, any>}
 */
function isArr(x) {
  return x !== null && typeof x === 'object';
}

/**
 * $x[k1][k2]… on decoded JSON; undefined where PHP's `?? null` gives null (strings are not
 * indexed: every such access here uses a non-numeric key after the string, which finds nothing).
 * @param {unknown} x
 * @param {...(string|number)} keys
 * @returns {any}
 */
function dig(x, ...keys) {
  /** @type {any} */
  let cur = x;
  for (const k of keys) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, k)) {
      return undefined;
    }
    cur = cur[k];
  }
  return cur;
}
