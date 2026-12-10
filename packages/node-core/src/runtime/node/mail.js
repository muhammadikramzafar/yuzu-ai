// @ts-check
/**
 * SMTP mailer for Node (spec/v0.3.md 12.2) on `nodemailer` (optional peer, loaded on first send).
 *
 *   smtpMailer('smtps://user:pass@smtp.example:465')
 *   smtpMailer({ url: process.env.YUZU_SMTP_URL, from: 'Yuzu <no-reply@example.ae>' })
 *
 * The result is the core's `mailer` option: `(to, subject, body, headers) => Promise<boolean>`,
 * the same arguments as PHP's. The sender is the `From` header the core passes (`mailFrom`), else
 * the `from` option. `Reply-To` and `X-*` headers are kept; MIME headers are nodemailer's own. CR
 * and LF are removed from every header value (header injection). Errors are logged by class, the
 * send counts as failed, and nothing is thrown.
 */

/**
 * @typedef {(to: string, subject: string, body: string, headers?: Record<string, string>) => Promise<boolean>} Mailer
 *
 * @typedef {object} SmtpMailerOptions
 * @property {string} url smtp:// or smtps:// URL with credentials (e.g. YUZU_SMTP_URL)
 * @property {string} [from] default sender when the core passes no From header
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 * @property {() => Promise<any>} [load] loads nodemailer (tests)
 */

/** @param {string} s */
const headerSafe = (s) => String(s).replace(/[\r\n]+/g, ' ').trim();

/**
 * @param {string|SmtpMailerOptions} config
 * @returns {Mailer}
 */
export function smtpMailer(config) {
  const opts = typeof config === 'string' ? { url: config } : { ...config };
  if (typeof opts.url !== 'string' || !/^smtps?:\/\//i.test(opts.url)) {
    throw new TypeError('Yuzu: smtpMailer() needs an smtp:// or smtps:// URL');
  }
  const log = opts.log ?? ((level, message) => (level === 'error' ? console.error : console.warn)('Yuzu: ' + message));
  const peer = 'nodemailer'; // a variable: nodemailer ships no types and stays optional
  const load = opts.load ?? (() => import(peer));
  /** @type {Promise<any>|null} */
  let transporter = null;
  let missingLogged = false;

  return async function send(to, subject, body, headers = {}) {
    try {
      if (transporter === null) {
        transporter = load().then((m) => (m.default ?? m).createTransport(opts.url));
      }
      const t = await transporter.catch((/** @type {unknown} */ e) => {
        transporter = null;
        throw e;
      });
      /** @type {Record<string, string>} */
      const extra = {};
      let from = opts.from ?? '';
      let replyTo = '';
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
      /** @type {Record<string, unknown>} */
      const message = { to: headerSafe(to), subject: headerSafe(subject), text: String(body), headers: extra };
      if (from !== '') {
        message.from = headerSafe(from);
      }
      if (replyTo !== '') {
        message.replyTo = replyTo;
      }
      await t.sendMail(message);
      return true;
    } catch (e) {
      const code = e !== null && typeof e === 'object' && 'code' in e ? String(/** @type {{ code: unknown }} */ (e).code) : '';
      if (code === 'ERR_MODULE_NOT_FOUND') {
        if (!missingLogged) {
          missingLogged = true;
          log('error', 'Install nodemailer to send email: npm install nodemailer');
        }
      } else {
        log('error', 'email could not be sent (' + (e instanceof Error ? e.name : typeof e) + (code !== '' ? ' ' + code.replace(/[^A-Z0-9_]/g, '') : '') + ')');
      }
      return false;
    }
  };
}
