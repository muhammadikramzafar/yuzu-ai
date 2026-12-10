// @ts-check
/**
 * Port of Ai\BudgetMailer: the owner's budget emails (spec/v0.2.md 3.7), "80% used" and "paid AI
 * paused". Plain text, through the core `mailer` option (spec/v0.3.md 12.2). Failures are logged,
 * never thrown.
 *
 * Node has no system mailer: with no `mailer` and a recipient set, a send counts as failed and
 * "no mailer configured" is logged once per process (12.2).
 */

import { phpNumberFormat, phpString, phpTrim } from '../support/php.js';
import { phpValidateEmail } from '../support/email.js';
import { errorClass } from '../support/errors.js';

/** @typedef {import('../config/settings.js').Settings} Settings */
/** @typedef {import('./budget-gate.js').BudgetStatus} BudgetStatus */

/**
 * (to, subject, body, headers) → accepted. Same arguments as PHP's mailer option.
 * @typedef {(to: string, subject: string, body: string, headers: Record<string, string>) => Promise<boolean>|boolean} Mailer
 */

/** @typedef {(level: 'error'|'warn'|'info', message: string) => void} LogFn */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

let warnedNoMailer = false;

export class BudgetMailer {
  static KINDS = Object.freeze(['warning', 'stopped']);

  /** Fixed peg used for the AED figure next to USD. */
  static AED_PER_USD = 3.6725;

  /**
   * @param {Settings} settings
   * @param {Mailer|null} [mailer] (to, subject, body, headers); none = every send fails (logged once)
   * @param {string|null} [mailFrom] From address
   * @param {LogFn|null} [log] runtime.log
   */
  constructor(settings, mailer = null, mailFrom = null, log = null) {
    /** @private */ this.settings = settings;
    /** @private */ this.mailer = mailer;
    /** @private */ this.mailFrom = mailFrom;
    /** @private */ this.log = log ?? (() => {});
  }

  /**
   * Where budget emails go: ai.budget.notify_email, else leads.notify_email; '' = panel only.
   * @returns {string}
   */
  recipient() {
    for (const path of ['ai.budget.notify_email', 'leads.notify_email']) {
      const to = headerSafe(str(this.settings.get(path, '')));
      if (to !== '') {
        return phpValidateEmail(to) !== null ? to : '';
      }
    }
    return '';
  }

  /**
   * @param {string} kind 'warning' | 'stopped'
   * @param {BudgetStatus|Record<string, unknown>} status
   * @returns {Promise<boolean>} true when the mailer accepted the email
   */
  async send(kind, status) {
    let ok = false;
    try {
      if (!BudgetMailer.KINDS.includes(kind)) {
        return false;
      }
      const to = this.recipient();
      if (to === '') {
        return false;
      }
      if (this.mailer === null) {
        if (!warnedNoMailer) {
          warnedNoMailer = true;
          this.log('warn', 'no mailer configured: budget and lead emails are not sent');
        }
        return false;
      }
      /** @type {Record<string, string>} */
      const headers = {
        'Content-Type': 'text/plain; charset=UTF-8',
        'Content-Transfer-Encoding': '8bit',
        'MIME-Version': '1.0',
        'X-Mailer': 'Yuzu',
      };
      const from = this.mailFrom !== null ? headerSafe(this.mailFrom) : '';
      if (from !== '' && phpValidateEmail(from) !== null) {
        headers.From = from;
      }
      ok = Boolean(await this.mailer(to, this.subject(kind, status), this.body(kind, status), headers));
    } catch (e) {
      ok = false;
      void errorClass(e);
    }
    if (!ok) {
      this.log('error', 'budget email (' + (BudgetMailer.KINDS.includes(kind) ? kind : 'unknown') + ') could not be sent');
    }
    return ok;
  }

  /**
   * @param {string} kind
   * @param {BudgetStatus|Record<string, unknown>} status
   * @returns {string}
   */
  subject(kind, status) {
    const site = headerSafe(str(this.settings.get('site.name', '')));
    const prefix = '[' + (site !== '' ? site : 'Yuzu') + '] Yuzu: ';
    return headerSafe(kind === 'warning'
      ? prefix + "80% of this month's AI budget used"
      : prefix + 'paid AI paused until ' + date(str(/** @type {Record<string, unknown>} */ (status).resets_at ?? '')));
  }

  /**
   * @param {string} kind
   * @param {BudgetStatus|Record<string, unknown>} status
   * @returns {string}
   */
  body(kind, status) {
    const s = /** @type {Record<string, unknown>} */ (status);
    const budget = intOf(s.budget_micros);
    const spent = intOf(s.spent_micros);
    const mode = str(this.settings.get('ai.mode', 'free_only'));
    const resets = date(str(s.resets_at ?? ''));
    const next = mode === 'paid_only'
      ? 'Visitors will see the usual "busy" message, because paid_only mode uses no free models.'
      : 'Yuzu falls back to the free models in your chain; visitors keep getting answers.';

    /** @type {string[]} */
    const out = [];
    if (kind === 'warning') {
      out.push("Yuzu has used 80% or more of this month's AI budget.");
      out.push('');
      out.push('When the budget is used up, paid AI pauses until ' + resets + '. ' + next);
    } else {
      out.push("Yuzu has paused paid AI for the rest of the month: this month's AI budget is used up.");
      out.push('');
      out.push(next);
      out.push('Paid AI starts again on ' + resets + ', or as soon as you raise the budget in the Yuzu panel.');
    }
    out.push('');
    out.push('Month (UTC): ' + str(s.month ?? ''));
    out.push('Spent: ' + BudgetMailer.money(spent));
    out.push('Budget: ' + BudgetMailer.money(budget));
    out.push('Mode: ' + mode);
    out.push('');
    out.push("Amounts are Yuzu's own estimate, kept on the high side. Please also set a spending limit in each");
    out.push("AI provider's dashboard, so the provider stops charging even if something goes wrong.");
    return out.join('\n') + '\n';
  }

  /**
   * "USD 12.35 (AED 45.34)".
   * @param {number} micros
   * @returns {string}
   */
  static money(micros) {
    const usd = micros / 1_000_000;
    return 'USD ' + phpNumberFormat(usd, 2, '.', ',') + ' (AED ' + phpNumberFormat(usd * BudgetMailer.AED_PER_USD, 2, '.', ',') + ')';
  }
}

/**
 * Settings values as PHP's (string) cast sees them for the cases that occur (strings, numbers).
 * @param {unknown} v
 * @returns {string}
 */
function str(v) {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) {
    return phpString(v ?? null);
  }
  return '';
}

/** @param {unknown} v */
function intOf(v) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/**
 * Control characters become a space, then trimmed (BudgetMailer::headerSafe()).
 * @param {string} value
 * @returns {string}
 */
function headerSafe(value) {
  return phpTrim(value.replace(/[\x00-\x1f\x7f]+/g, ' '));
}

/**
 * "1 January 2027, 00:00 UTC" from "2027-01-01 00:00:00".
 * @param {string} utc
 * @returns {string}
 */
function date(utc) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(utc);
  if (m === null) {
    return 'the start of next month';
  }
  // createFromFormat('!Y-m-d H:i:s') accepts overflowing parts and rolls them over, as Date.UTC does
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])));
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}
