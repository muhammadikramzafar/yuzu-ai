// @ts-check
/**
 * Port of Providers\AnthropicMessages: Anthropic's Messages API (spec/v0.2.md 1.5), POST
 * {base}messages with the key in x-api-key. Always a paid provider: there is no free tier.
 * The body is built with JSON.stringify (spec/v0.3.md 11).
 */

import { phpJsonDecode } from '../support/json.js';
import { phpFloat, phpInt, phpIsNumeric, phpRtrim, phpString, phpTrim } from '../support/php.js';
import { Scrub, binaryString } from '../support/scrub.js';
import { post } from '../http/transport.js';
import { Result } from './result.js';

/** @typedef {import('../http/transport.js').Transport} Transport */
/** @typedef {import('./provider.js').ChatMessage} ChatMessage */
/** @typedef {import('./provider.js').GenerateOptions} GenerateOptions */

/** '/credit balance|billing/i' without /u, matched on binaryString(). */
const BILLING = /credit balance|billing/i;

/** @typedef {import('./provider.js').Provider} Provider */

/** @implements {Provider} */
export class AnthropicMessages {
  /**
   * @param {string} provider
   * @param {string} baseUrl
   * @param {string} key
   * @param {string} model
   * @param {Transport} transport
   * @param {Record<string, unknown>} [extra] model options merged into the body (from the catalog)
   * @param {string} [maxTokensParam]
   * @param {Record<string, string>} [headers] catalog headers (anthropic-version)
   * @param {string[]} [omit] request fields the model rejects (only "temperature" today)
   * @param {string[]} [secrets] every credential value, scrubbed from error text (the key is always included)
   * @param {{ now?: () => number }} [options] clock for latencyMs (epoch ms; runtime.now)
   */
  constructor(provider, baseUrl, key, model, transport, extra = {}, maxTokensParam = 'max_tokens', headers = {},
    omit = [], secrets = [], options = {}) {
    /** @private @readonly */ this.name = provider;
    /** @private @readonly */ this.baseUrl = baseUrl;
    /** @private @readonly */ this.key = key;
    /** @private @readonly */ this.modelId = model;
    /** @private @readonly */ this.transport = transport;
    /** @private @readonly */ this.extra = extra;
    /** @private @readonly */ this.maxTokensParam = maxTokensParam;
    /** @private @readonly */ this.headers = headers;
    /** @private @readonly */ this.omit = omit;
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
   * OpenAI-style messages to Anthropic's shape: system messages joined into "system", leading
   * assistant messages dropped, same-role neighbours joined with a blank line.
   * @param {readonly unknown[]} messages
   * @returns {{ system: string, messages: { role: string, content: string }[] }}
   */
  static convert(messages) {
    /** @type {string[]} */
    const system = [];
    /** @type {{ role: string, content: string }[]} */
    const out = [];
    for (const m of messages) {
      const role = phpString(field(m, 'role') ?? '');
      const content = phpString(field(m, 'content') ?? '');
      if (role === 'system') {
        if (phpTrim(content) !== '') {
          system.push(content);
        }
        continue;
      }
      if (role !== 'user' && role !== 'assistant') {
        continue;
      }
      if (out.length === 0 && role === 'assistant') {
        continue; // the API wants the first message from the user
      }
      const last = out.length - 1;
      if (last >= 0 && out[last].role === role) {
        out[last].content += '\n\n' + content;
        continue;
      }
      out.push({ role, content });
    }
    return { system: system.join('\n\n'), messages: out };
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
    r.billing = 'paid';

    const converted = AnthropicMessages.convert(messages);
    /** @type {Record<string, unknown>} */
    const body = { ...this.extra };
    body.model = this.modelId;
    body[this.maxTokensParam] = phpInt(options.max_tokens ?? 800);
    body.temperature = phpFloat(options.temperature ?? 0.4);
    body.messages = converted.messages;
    if (converted.system !== '') {
      body.system = converted.system;
    }
    for (const f of this.omit) {
      delete body[f];
    }

    /** @type {Record<string, string>} */
    const headers = {
      ...this.headers,
      'x-api-key': this.key,
      'content-type': 'application/json',
      accept: 'application/json',
    };
    headers['anthropic-version'] ??= '2023-06-01';

    const start = this.now();
    const response = await post(
      this.transport,
      phpRtrim(this.baseUrl, '/') + '/messages',
      headers,
      JSON.stringify(body),
      phpInt(options.connect_timeout ?? 5),
      phpInt(options.timeout ?? 25),
    );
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
      const error = isArr(field(json, 'error')) ? field(json, 'error') : {};
      const type = typeof field(error, 'type') === 'string' ? field(error, 'type') : '';
      const message = typeof field(error, 'message') === 'string' ? field(error, 'message') : '';
      if (code === 429 || type === 'rate_limit_error') {
        r.status = 'rate_limited';
      } else if (code === 529 || type === 'overloaded_error' || type === 'api_error' || code >= 500) {
        r.status = 'server_error';
      } else if (code === 401 || code === 403 || type === 'authentication_error' || type === 'permission_error') {
        r.status = 'auth';
      } else if (code === 402 || (code === 400 && BILLING.test(binaryString(message)))) {
        r.status = 'billing';
      } else if (code === 404 || type === 'not_found_error') {
        r.status = 'not_found';
      } else {
        r.status = 'bad_request';
      }
      r.error = this.scrub('HTTP ' + code + (message !== '' ? ': ' + message : ''));
      return r;
    }

    let text = '';
    const content = field(json, 'content') ?? [];
    for (const block of (isArr(content) ? Object.values(content) : [content])) {
      if (isArr(block) && field(block, 'type') === 'text' && typeof field(block, 'text') === 'string') {
        text += field(block, 'text');
      }
    }

    const u = isArr(field(json, 'usage')) ? field(json, 'usage') : null;
    if (u !== null) {
      const has = (/** @type {string} */ k) => field(u, k) !== undefined && field(u, k) !== null && phpIsNumeric(field(u, k));
      const part = (/** @type {string} */ k) => (has(k) ? Math.max(0, phpInt(field(u, k))) : 0);
      if (has('input_tokens')) {
        r.inputTokens = part('input_tokens') + part('cache_creation_input_tokens') + part('cache_read_input_tokens');
      }
      if (has('output_tokens')) {
        r.outputTokens = part('output_tokens');
      }
      if (r.inputTokens !== null && r.outputTokens !== null) {
        r.totalTokens = r.inputTokens + r.outputTokens;
      }
    }

    const stop = typeof field(json, 'stop_reason') === 'string' ? field(json, 'stop_reason') : '';
    if (stop === 'refusal') {
      r.status = 'refused';
      r.error = 'Refused (stop_reason refusal)';
      return r;
    }
    if (phpTrim(text) === '') {
      r.status = 'malformed';
      r.error = 'Empty reply' + (stop !== '' ? ' (stop_reason ' + this.scrub(stop) + ')' : '');
      return r;
    }

    r.ok = true;
    r.status = 'ok';
    r.text = phpTrim(text);
    return r;
  }

  /**
   * @private
   * @param {string} message
   * @returns {string}
   */
  scrub(message) {
    return Scrub.secrets(message, [this.key, ...this.secrets]);
  }
}

/**
 * @param {unknown} x
 * @returns {x is Record<string, any>}
 */
function isArr(x) {
  return x !== null && typeof x === 'object';
}

/**
 * $x[$k] ?? undefined on decoded JSON (own keys only).
 * @param {unknown} x
 * @param {string} k
 * @returns {any}
 */
function field(x, k) {
  return x !== null && typeof x === 'object' && Object.hasOwn(x, k) ? /** @type {any} */ (x)[k] : undefined;
}
