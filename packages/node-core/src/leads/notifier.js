// @ts-check
/**
 * Port of Yuzu\Leads\Notifier: tells the owner about a new lead with a plain-text email, a signed
 * webhook and the host's onLead callback. Failures are logged without personal data and never
 * reach the visitor.
 *
 * Webhook signing (spec/week4.md): headers X-Yuzu-Timestamp (unix seconds), X-Yuzu-Delivery (32
 * random hex characters) and X-Yuzu-Signature "t=<timestamp>,v1=<hex>", where hex is HMAC-SHA256
 * of "<timestamp>.<delivery>.<raw body>" with the webhook key (WebhookKey). The host is resolved
 * and checked once (spec/v0.3.md 5.4):
 * - `capabilities.pinning` (Node): the request is pinned to the checked addresses and the
 *   connected address is checked again before any byte is sent;
 * - no pinning and no private egress (Cloudflare Workers): sent by host name after the same DNS
 *   check; the runtime has no route to private addresses;
 * - neither (a custom runtime that could reach a private network unpinned): refused with
 *   "failed: unpinnable" and logged. Stricter than PHP, whose plain Transport sends unpinned
 *   (invariant 7).
 *
 * Node has no system mailer (spec 12.2): with no `mailer` and a notify address set, the email
 * counts as "failed" and "no mailer configured" is logged once per process.
 */

import { asciiLower, phpArrayUnique, phpInt, phpRtrim, phpString, phpTrim, utcStamp } from '../support/php.js';
import { phpJsonEncode, JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE } from '../support/json.js';
import { phpValidateEmail } from '../support/email.js';
import { phpValidateIp } from '../support/inet.js';
import { IpGuard } from '../support/ip-guard.js';
import { parseUrl } from '../support/parse-url.js';
import { toHex } from '../support/bytes.js';
import { errorClass } from '../support/errors.js';
import { Crypto } from '../support/crypto.js';
import { webRandomBytes } from '../runtime/runtime.js';
import { send, post } from '../http/transport.js';

/** @typedef {import('../http/transport.js').Transport} Transport */
/** @typedef {import('../http/transport.js').OutResponse} OutResponse */
/** @typedef {import('./lead-form.js').LeadForm} LeadForm */
/** @typedef {{ get(path: string, fallback?: unknown): unknown }} NotifierSettings */
/** @typedef {{ webhookKey(): Promise<string> }} NotifierCrypto */
/** @typedef {(to: string, subject: string, body: string, headers: Record<string, string>) => Promise<boolean>|boolean} Mailer */
/** @typedef {(level: 'error'|'warn'|'info', message: string) => void} LogFn */

/**
 * @typedef {object} NotifierOptions
 * @property {Mailer|null} [mailer]  (to, subject, body, headers) → accepted; none = emails fail (logged once)
 * @property {((lead: Record<string, unknown>) => unknown)|null} [onLead] the host's own handler (may be async)
 * @property {((host: string) => string[]|Promise<string[]>)|null} [resolver] host → IPs (runtime.resolve); none = nothing resolves
 * @property {(() => Promise<string>|string)|null} [webhookKey] the signing key (default: Crypto.webhookKey())
 * @property {() => number} [now] clock in epoch ms (runtime.now)
 * @property {(n: number) => Uint8Array} [randomBytes] runtime.randomBytes
 * @property {LogFn} [log] runtime.log (adds the "Yuzu: " prefix)
 * @property {{ pinning: boolean, privateEgress: boolean }} [capabilities] runtime.capabilities (default: both true, as Node)
 */

const TIMEOUT = 5;
const SUBJECT = 'New lead from your website assistant';

let warnedNoMailer = false;

/**
 * Settings and lead values as PHP's (string) cast sees the scalar ones.
 * @param {unknown} v
 * @returns {string}
 */
function str(v) {
  if (typeof v === 'string') {
    return v;
  }
  if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) {
    return phpString(v ?? null);
  }
  return '';
}

/**
 * PHP empty().
 * @param {unknown} v
 * @returns {boolean}
 */
function phpEmpty(v) {
  if (v === undefined || v === null || v === false || v === 0 || v === '' || v === '0') {
    return true;
  }
  if (Array.isArray(v)) {
    return v.length === 0;
  }
  return false;
}

/**
 * The entries PHP's (array) cast gives for a value (lists by index, objects by key).
 * @param {unknown} v
 * @returns {[string, unknown][]}
 */
function arrayEntries(v) {
  if (v === null || v === undefined) {
    return [];
  }
  if (Array.isArray(v)) {
    return v.map((x, i) => [String(i), x]);
  }
  if (v instanceof Map) {
    return Array.from(v.entries(), ([k, x]) => [String(k), x]);
  }
  if (typeof v === 'object') {
    return Object.entries(v);
  }
  return [['0', v]];
}

/**
 * One line of the email body: control characters (except tab, LF, CR) become a space, trimmed.
 * @param {unknown} v
 * @returns {string}
 */
function line(v) {
  return phpTrim(str(v).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, ' '));
}

/**
 * @param {Record<string, unknown>} lead
 * @param {string} key
 * @returns {unknown}
 */
function at(lead, key) {
  return Object.hasOwn(lead, key) ? lead[key] : undefined;
}

export class Notifier {
  /**
   * @param {NotifierSettings} settings
   * @param {NotifierCrypto} crypto
   * @param {Transport} transport
   * @param {LeadForm} form
   * @param {NotifierOptions} [options]
   * @param {string|null} [mailFrom]
   */
  constructor(settings, crypto, transport, form, options = {}, mailFrom = null) {
    /** @private */ this.settings = settings;
    /** @private */ this.transport = transport;
    /** @private */ this.form = form;
    /** @private */ this.mailFrom = mailFrom;
    /** @private */ this.mailer = options.mailer ?? null;
    /** @private */ this.onLead = options.onLead ?? null;
    /** @private */ this.resolver = options.resolver ?? null;
    /** @private */ this.webhookKey = options.webhookKey ?? (() => crypto.webhookKey());
    /** @private */ this.clock = options.now ?? (() => Date.now());
    /** @private */ this.random = options.randomBytes ?? webRandomBytes;
    /** @private */ this.log = options.log ?? (() => {});
    /** @private */ this.capabilities = options.capabilities ?? { pinning: true, privateEgress: true };
  }

  /**
   * Sends every configured notification. True when at least one channel succeeded.
   * @param {Record<string, unknown>} lead decrypted (LeadStore.get())
   * @returns {Promise<boolean>}
   */
  async notify(lead) {
    const email = await this.sendEmail(lead, false);
    const webhook = await this.sendWebhook(lead, 'lead.created');
    let callback = false;
    if (this.onLead !== null) {
      try {
        callback = (await this.onLead(lead)) !== false;
      } catch (e) {
        this.log('error', 'on_lead callback failed: ' + errorClass(e));
      }
    }
    return email === 'sent' || webhook === 'sent' || callback;
  }

  /**
   * Test send with made-up data (admin). Only "sent", "off" or "failed": the reason is logged,
   * not returned, so the test can't be used to probe the network.
   * @returns {Promise<{ email: string, webhook: string }>}
   */
  async test() {
    const stamp = utcStamp(Math.floor(this.clock() / 1000));
    const lead = {
      id: 0, created_at: stamp, updated_at: stamp,
      name: 'Test Visitor', phone: '+971500000000', email: 'visitor@example.com',
      message: 'This is a test lead from the Yuzu admin panel.', fields: [], status: 'new',
      note: null, page: '/', lang: 'en', conversation_id: null, ref: 'YZ-TEST',
      notified: false, consent_at: stamp, consent_version: 'v1',
    };
    /** @param {string} r */
    const short = (r) => (r.startsWith('failed') ? 'failed' : r);
    return { email: short(await this.sendEmail(lead, true)), webhook: short(await this.sendWebhook(lead, 'lead.test')) };
  }

  /**
   * "sent", "off" or "failed".
   * @param {Record<string, unknown>} lead
   * @param {boolean} test
   * @returns {Promise<string>}
   */
  async sendEmail(lead, test) {
    let to = phpTrim(str(this.settings.get('leads.notify_email', '')));
    if (to === '') {
      return 'off';
    }
    to = Notifier.headerSafe(to);
    if (phpValidateEmail(to) === null) {
      return 'failed';
    }
    const mailer = this.mailer;
    if (mailer === null) {
      if (!warnedNoMailer) {
        warnedNoMailer = true;
        this.log('warn', 'no mailer configured: budget and lead emails are not sent');
      }
      return 'failed';
    }
    const refValue = at(lead, 'ref');
    const ref = typeof refValue === 'string' ? refValue : '';
    const subject = Notifier.headerSafe((test ? '[Test] ' : '') + SUBJECT + (ref !== '' ? ' - Ref ' + ref : ''));
    /** @type {Record<string, string>} */
    let headers = {
      'Content-Type': 'text/plain; charset=UTF-8',
      'Content-Transfer-Encoding': '8bit',
      'MIME-Version': '1.0',
      'X-Mailer': 'Yuzu',
    };
    const from = this.mailFrom !== null ? Notifier.headerSafe(this.mailFrom) : '';
    if (from !== '' && phpValidateEmail(from) !== null) {
      headers.From = from;
    }
    headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [Notifier.headerSafe(k), Notifier.headerSafe(v)]));
    let ok;
    try {
      ok = Boolean(await mailer(to, subject, this.emailBody(lead, test), headers));
    } catch {
      ok = false;
    }
    if (!ok) {
      this.log('error', 'lead email could not be sent');
    }
    return ok ? 'sent' : 'failed';
  }

  /**
   * "sent", "off" or "failed: <why>" (the reason is for logs only).
   * @param {Record<string, unknown>} lead
   * @param {string} event
   * @returns {Promise<string>}
   */
  async sendWebhook(lead, event) {
    const url = phpTrim(str(this.settings.get('leads.webhook_url', '')));
    if (url === '') {
      return 'off';
    }
    const target = await this.vet(url);
    if (target.problem !== null) {
      this.log('error', 'lead webhook refused (' + target.problem + ')');
      return 'failed: ' + target.problem;
    }
    const { pinning, privateEgress } = this.capabilities;
    if (!pinning && privateEgress) {
      this.log('error', 'lead webhook refused (unpinnable)');
      return 'failed: unpinnable';
    }
    const body = this.body(lead, event);
    const timestamp = String(Math.floor(this.clock() / 1000));
    const delivery = toHex(this.random(16));
    /** @type {Record<string, string>} */
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'Yuzu-Webhook/1',
      'X-Yuzu-Event': event,
      'X-Yuzu-Timestamp': timestamp,
      'X-Yuzu-Delivery': delivery,
      'X-Yuzu-Signature': 't=' + timestamp + ',v1=' + (await Notifier.sign(str(await this.webhookKey()), timestamp, delivery, body)),
    };
    /** @type {Pick<OutResponse, 'status'|'timedOut'>} */
    let r;
    try {
      if (pinning) {
        // Connect only to the addresses checked above (no second DNS lookup: no rebinding)
        /** @type {import('../http/transport.js').SendOptions} */
        const options = { checkIp: IpGuard.isPublic };
        if (target.pin !== null) {
          options.pin = [target.pin];
        }
        r = await send(this.transport, 'POST', url, headers, body, TIMEOUT, TIMEOUT, options);
      } else {
        // Cloudflare Workers: no private egress (spec 5.4), so by host name after the check above
        r = await post(this.transport, url, headers, body, TIMEOUT, TIMEOUT);
      }
    } catch {
      r = { status: 0, timedOut: false };
    }
    const status = phpInt(r?.status ?? 0);
    if (status >= 200 && status < 300) {
      return 'sent';
    }
    const why = status > 0 ? String(status) : (r?.timedOut ? 'timeout' : 'network');
    this.log('error', 'lead webhook failed (' + why + ')');
    return 'failed: ' + why;
  }

  /**
   * The X-Yuzu-Signature "v1" value: hex HMAC-SHA256 of "<timestamp>.<delivery>.<body>"
   * (Crypto.sign). Receivers recompute it with the webhook key, compare in constant time and
   * reject timestamps more than 5 minutes from their clock (and delivery ids they have seen).
   * @param {string} key
   * @param {string} timestamp
   * @param {string} delivery
   * @param {string} body
   * @returns {Promise<string>}
   */
  static sign(key, timestamp, delivery, body) {
    return Crypto.sign(key, timestamp, delivery, body);
  }

  /**
   * Null when the webhook URL may be called: https, a public host. Every address the host
   * resolves to is checked (no loopback, private, link-local or unique-local addresses).
   * @param {string} url
   * @returns {Promise<string|null>}
   */
  async checkUrl(url) {
    return (await this.vet(url)).problem;
  }

  /**
   * True for addresses a webhook must never reach (also for anything unparseable). See IpGuard.
   * @param {string} ip
   * @returns {boolean}
   */
  static privateIp(ip) {
    return IpGuard.isPrivate(ip);
  }

  /**
   * No CR, LF or other control characters in anything that goes into a mail header.
   * @param {string} value
   * @returns {string}
   */
  static headerSafe(value) {
    return phpTrim(String(value).replace(/[\x00-\x1f\x7f]+/g, ' '));
  }

  /**
   * Resolves and checks the URL once. `pin` is the CURLOPT_RESOLVE-style entry that makes the
   * request use exactly the checked addresses (null for an IP-literal host).
   * @private
   * @param {string} url
   * @returns {Promise<{ problem: string|null, pin: string|null }>}
   */
  async vet(url) {
    const p = typeof url === 'string' ? parseUrl(url) : null;
    if (p === null || asciiLower(p.scheme ?? '') !== 'https' || p.host === undefined || p.host === '' || p.host === '0'
      || p.user !== undefined || p.pass !== undefined || /[ \t\n\x0B\f\r<>"'\\]/.test(url)) {
      return { problem: 'not https', pin: null };
    }
    const host = asciiLower(phpTrim(p.host, '[]'));
    if (host === 'localhost' || host.endsWith('.localhost')) {
      return { problem: 'blocked', pin: null };
    }
    const literal = phpValidateIp(host) !== null;
    /** @type {unknown[]} */
    let ips;
    if (literal) {
      ips = [host];
    } else {
      ips = [];
      if (this.resolver !== null) {
        try {
          const found = await this.resolver(host);
          ips = Array.isArray(found) ? found : (found === null || found === undefined ? [] : [found]);
        } catch {
          ips = [];
        }
      }
    }
    if (ips.length === 0) {
      return { problem: 'unresolved', pin: null };
    }
    /** @type {string[]} */
    const addresses = [];
    for (const ip of ips) {
      if (typeof ip !== 'string' || IpGuard.isPrivate(ip)) {
        return { problem: 'blocked', pin: null };
      }
      addresses.push(ip.includes(':') ? '[' + ip + ']' : ip);
    }
    const port = phpInt(p.port ?? 443);
    return { problem: null, pin: literal ? null : host + ':' + port + ':' + phpArrayUnique(addresses).join(',') };
  }

  /**
   * The JSON body, as PHP's json_encode(..., UNESCAPED_SLASHES | UNESCAPED_UNICODE) writes it.
   * `lead.fields` is always an object (PHP's (object) cast), even when empty. '' when a value
   * can't be encoded (a lone surrogate), as PHP's (string) json_encode(...) gives ''.
   * @private
   * @param {Record<string, unknown>} lead
   * @param {string} event
   * @returns {string}
   */
  body(lead, event) {
    const flags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE;
    /** @param {unknown} v */
    const enc = (v) => {
      const s = phpJsonEncode(v, flags);
      if (s === false) {
        throw new Error('webhook body could not be encoded');
      }
      return s;
    };
    /** @param {[string, string][]} entries already-encoded values */
    const obj = (entries) => '{' + entries.map(([k, v]) => enc(k) + ':' + v).join(',') + '}';
    const fieldsValue = at(lead, 'fields');
    /** @type {[string, unknown][]} */
    const fields = typeof fieldsValue === 'object' || fieldsValue === undefined || fieldsValue === null
      ? arrayEntries(fieldsValue)
      : [['scalar', fieldsValue]];
    try {
      return this.encodeBody(lead, event, enc, obj, fields);
    } catch {
      return '';
    }
  }

  /**
   * @private
   * @param {Record<string, unknown>} lead
   * @param {string} event
   * @param {(v: unknown) => string} enc
   * @param {(entries: [string, string][]) => string} obj
   * @param {[string, unknown][]} fields
   * @returns {string}
   */
  encodeBody(lead, event, enc, obj, fields) {
    const siteUrl = phpRtrim(str(this.settings.get('site.url', '')), '/');
    const pageValue = at(lead, 'page');
    const page = typeof pageValue === 'string' ? pageValue : null;
    /** @param {string} key */
    const opt = (key) => at(lead, key) ?? null;
    const payload = obj([
      ['id', enc(phpInt(at(lead, 'id') ?? 0))],
      ['created_at', enc(str(at(lead, 'created_at') ?? ''))],
      ['ref', enc(opt('ref'))],
      ['name', enc(opt('name'))],
      ['phone', enc(opt('phone'))],
      ['email', enc(opt('email'))],
      ['message', enc(opt('message'))],
      ['fields', obj(fields.map(([k, v]) => [k, enc(v)]))],
      ['page', enc(page)],
      ['page_url', enc(page !== null && siteUrl !== '' ? siteUrl + page : null)],
      ['lang', enc(opt('lang'))],
      ['consent_at', enc(opt('consent_at'))],
    ]);
    const site = obj([
      ['name', enc(str(this.settings.get('site.name', '')))],
      ['url', enc(str(this.settings.get('site.url', '')))],
    ]);
    return obj([['event', enc(event)], ['lead', payload], ['site', site]]);
  }

  /**
   * Plain text only: visitor values are written as text, never as HTML.
   * @private
   * @param {Record<string, unknown>} lead
   * @param {boolean} test
   * @returns {string}
   */
  emailBody(lead, test) {
    const siteName = str(this.settings.get('site.name', ''));
    const siteUrl = phpRtrim(str(this.settings.get('site.url', '')), '/');
    /** @type {string[]} */
    const out = [];
    out.push(test ? 'This is a test notification from Yuzu. The details below are made up.' : 'A visitor asked to be contacted through the assistant on ' + (siteName !== '' ? siteName : 'your website') + '.');
    out.push('');
    out.push('Name: ' + line(at(lead, 'name') ?? ''));
    out.push('Phone: ' + line(at(lead, 'phone') ?? ''));
    if (!phpEmpty(at(lead, 'email'))) {
      out.push('Email: ' + line(at(lead, 'email')));
    }
    const labels = this.form.packLabels();
    for (const [id, value] of arrayEntries(at(lead, 'fields'))) {
      out.push((Object.hasOwn(labels, id) ? labels[id] : id) + ': ' + line(this.form.valueLabel(id, str(value))));
    }
    if (!phpEmpty(at(lead, 'message'))) {
      out.push('');
      out.push('Message:');
      out.push(line(at(lead, 'message')));
    }
    out.push('');
    if (!phpEmpty(at(lead, 'page'))) {
      out.push('Page: ' + line((siteUrl !== '' ? siteUrl : '') + str(at(lead, 'page'))));
    }
    out.push('Language: ' + line(at(lead, 'lang') ?? ''));
    if (!phpEmpty(at(lead, 'ref'))) {
      out.push('Chat reference: ' + line(at(lead, 'ref')) + ' (search it under Conversations in the Yuzu admin)');
    }
    out.push('Received: ' + line(at(lead, 'created_at') ?? '') + ' UTC');
    out.push('');
    out.push('The visitor agreed to be contacted about this request. Please handle their details with care.');
    return out.join('\n') + '\n';
  }
}
