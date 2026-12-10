// @ts-check
/**
 * Mailer for Cloudflare's `send_email` binding (spec/v0.3.md 12.2). The only shared-core file
 * allowed to import `cloudflare:email`; it does so lazily, on the first send, so this module (and
 * `@yuzu-ai/core/worker`) also loads on Node for tests.
 *
 *   cloudflareMailer(env.MAIL, { from: env.YUZU_MAIL_FROM })
 *
 * The message is plain text, RFC 5322: From, To, Subject (RFC 2047 when not ASCII), Date,
 * Message-ID, MIME-Version, Content-Type text/plain UTF-8, base64 body. Cloudflare delivers only to
 * addresses verified in Email Routing. CR and LF are removed from header values.
 */

import { base64Encode, toHex, utf8 } from '../../support/bytes.js';

/**
 * @typedef {(to: string, subject: string, body: string, headers?: Record<string, string>) => Promise<boolean>} Mailer
 * @typedef {{ send(message: unknown): Promise<unknown> }} SendEmailBinding
 * @typedef {new (from: string, to: string, raw: string) => unknown} EmailMessageClass
 *
 * @typedef {object} CloudflareMailerOptions
 * @property {string} from sender address (verified in Email Routing); a From header from the core wins
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 * @property {EmailMessageClass} [EmailMessage] default: cloudflare:email's (tests pass their own)
 * @property {() => number} [now]
 * @property {(n: number) => Uint8Array} [randomBytes]
 */

/** @param {string} s */
const headerSafe = (s) => String(s).replace(/[\r\n]+/g, ' ').trim();

/**
 * The bare address of "Name <a@b>" or "a@b".
 * @param {string} s
 * @returns {string}
 */
export function bareAddress(s) {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(s);
  return (m ? m[1] : s).trim();
}

/**
 * RFC 2047 encoded words (B encoding, UTF-8) for a non-ASCII header value, each at most 75
 * characters, split at character boundaries and folded with CRLF SP; ASCII values unchanged.
 * @param {string} value
 * @returns {string}
 */
export function encodeHeaderValue(value) {
  if (/^[\x20-\x7e]*$/.test(value)) {
    return value;
  }
  /** @type {string[]} */
  const words = [];
  let chunk = '';
  for (const ch of value) {
    if (utf8(chunk + ch).length > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk !== '') {
    words.push(chunk);
  }
  return words.map((w) => '=?UTF-8?B?' + base64Encode(utf8(w)) + '?=').join('\r\n ');
}

/**
 * RFC 5322 date: "Wed, 09 Dec 2026 10:00:00 +0000".
 * @param {number} ms
 * @returns {string}
 */
export function rfc5322Date(ms) {
  const d = new Date(ms);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]}, ${p(d.getUTCDate())} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} `
    + `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

/**
 * Builds the raw message.
 * @param {{ from: string, to: string, subject: string, body: string, replyTo?: string,
 *   extra?: Record<string, string>, date: number, messageId: string }} m
 * @returns {string}
 */
export function buildRawEmail(m) {
  const lines = [
    'From: ' + encodeHeaderValue(headerSafe(m.from)),
    'To: ' + headerSafe(m.to),
    'Subject: ' + encodeHeaderValue(headerSafe(m.subject)),
    'Date: ' + rfc5322Date(m.date),
    'Message-ID: ' + m.messageId,
  ];
  if (m.replyTo) {
    lines.push('Reply-To: ' + encodeHeaderValue(headerSafe(m.replyTo)));
  }
  for (const [name, value] of Object.entries(m.extra ?? {})) {
    lines.push(name + ': ' + encodeHeaderValue(headerSafe(value)));
  }
  lines.push('MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64');
  const b64 = base64Encode(utf8(String(m.body).replace(/\r?\n/g, '\r\n')));
  const bodyLines = b64.match(/.{1,76}/g) ?? [''];
  return lines.join('\r\n') + '\r\n\r\n' + bodyLines.join('\r\n') + '\r\n';
}

/**
 * @param {SendEmailBinding} binding env.MAIL (a send_email binding)
 * @param {CloudflareMailerOptions} opts
 * @returns {Mailer}
 */
export function cloudflareMailer(binding, opts) {
  if (binding === null || typeof binding !== 'object' || typeof binding.send !== 'function') {
    throw new TypeError('Yuzu: cloudflareMailer() needs a send_email binding');
  }
  const log = opts.log ?? ((level, message) => console.error('Yuzu: ' + message));
  const now = opts.now ?? (() => Date.now());
  const random = opts.randomBytes ?? ((/** @type {number} */ n) => crypto.getRandomValues(new Uint8Array(n)));

  return async function send(to, subject, body, headers = {}) {
    try {
      let from = opts.from ?? '';
      let replyTo = '';
      /** @type {Record<string, string>} */
      const extra = {};
      for (const [name, value] of Object.entries(headers ?? {})) {
        const lower = name.toLowerCase();
        if (lower === 'from') {
          from = headerSafe(value);
        } else if (lower === 'reply-to') {
          replyTo = headerSafe(value);
        } else if (lower.startsWith('x-') && /^[A-Za-z0-9-]+$/.test(name)) {
          extra[name] = headerSafe(value);
        }
      }
      const sender = bareAddress(headerSafe(from));
      if (!/^[^@\s]+@[^@\s]+$/.test(sender)) {
        log('error', 'email could not be sent (set YUZU_MAIL_FROM)');
        return false;
      }
      const recipient = bareAddress(headerSafe(to));
      const domain = sender.slice(sender.lastIndexOf('@') + 1);
      const raw = buildRawEmail({
        from,
        to: recipient,
        subject,
        body,
        replyTo,
        extra,
        date: now(),
        messageId: '<' + toHex(random(16)) + '@' + domain + '>',
      });
      let EmailMessage = opts.EmailMessage;
      if (EmailMessage === undefined) {
        const specifier = 'cloudflare:email';
        EmailMessage = /** @type {EmailMessageClass} */ ((await import(specifier)).EmailMessage);
      }
      await binding.send(new EmailMessage(sender, recipient, raw));
      return true;
    } catch (e) {
      log('error', 'email could not be sent (' + (e instanceof Error ? e.name : typeof e) + ')');
      return false;
    }
  };
}
