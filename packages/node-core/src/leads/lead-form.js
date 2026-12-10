// @ts-check
/**
 * Port of Yuzu\Leads\LeadForm: the lead form's fields (built-in + the pack's), as sent to the
 * widget, and their validation. Pinned by spec/fixtures/leads.json.
 */

import { mbStrlen, phpInt, phpString, phpTrim, safeKey, PCRE } from '../support/php.js';
import { phpValidateEmail } from '../support/email.js';
import { Messages } from '../support/messages.js';
import { Text } from '../support/text.js';
import { Phone } from './phone.js';

/** @typedef {{ get(path: string, fallback?: unknown): unknown, bool(path: string, fallback?: boolean): boolean }} FormSettings */

/**
 * Clean lead values (LeadStore.create() input fields).
 * @typedef {object} CleanLead
 * @property {string} name
 * @property {string} phone        E.164, or '' when invalid
 * @property {string|null} email
 * @property {string|null} message
 * @property {Record<string, string>} fields  pack field id → value (null prototype, PHP insertion order)
 */

/** PHP's /\s+/u (Unicode spaces; see phone.js for U+0085 and U+180E). */
const SPACES = new RegExp('[' + PCRE.U_SPACE_CHARS + '\\u0085\\u180E]+', 'gu');

/**
 * PHP empty(): false, 0, 0.0, '', '0', null, [] (and a missing key).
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
 * $input[$key] ?? null for any decoded JSON value (non-objects and lists hold no field ids).
 * @param {unknown} input
 * @param {string} key
 * @returns {unknown}
 */
function field(input, key) {
  if (input === null || typeof input !== 'object' || Array.isArray(input) || !safeKey(key)) {
    return null;
  }
  return Object.hasOwn(input, key) ? /** @type {Record<string, unknown>} */ (input)[key] : null;
}

/**
 * $str: strings through Text::clean, integers as their digits, anything else ''. PHP's is_int:
 * JSON integers decode to int, other numbers to float (''). JavaScript can't tell "1.0" from "1"
 * after JSON.parse, so integral numbers count as integers here.
 * @param {unknown} v
 * @returns {string}
 */
function str(v) {
  if (typeof v === 'string') {
    return Text.clean(v);
  }
  if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) < 2 ** 63) {
    return phpString(v);
  }
  return '';
}

/**
 * One line: runs of whitespace become one space, trimmed.
 * @param {string} v
 * @returns {string}
 */
function line(v) {
  return phpTrim(v.replace(SPACES, ' '));
}

export class LeadForm {
  static NAME_MAX = 80;
  static EMAIL_MAX = 190;
  static MESSAGE_MAX = 500;

  /**
   * @param {FormSettings} settings
   * @param {Record<string, unknown>} pack the active pack (its lead_fields are added)
   */
  constructor(settings, pack) {
    /** @private */ this.settings = settings;
    /** @private */ this.pack = pack ?? {};
  }

  /** @returns {boolean} */
  enabled() {
    return this.settings.bool('leads.enabled', true);
  }

  /**
   * "optional", "required" or "off" for email / message.
   * @param {string} field
   * @returns {'optional'|'required'|'off'}
   */
  mode(field) {
    const v = this.settings.get('leads.fields.' + field, 'optional');
    return v === 'optional' || v === 'required' || v === 'off' ? v : 'optional';
  }

  /**
   * The pack's lead fields, as PHP's (array) cast lists them.
   * @private
   * @returns {Record<string, any>[]}
   */
  packFields() {
    const f = this.pack.lead_fields;
    if (Array.isArray(f)) {
      return f;
    }
    if (f !== null && typeof f === 'object') {
      return Object.values(f);
    }
    return f === undefined || f === null ? [] : [/** @type {any} */ (f)];
  }

  /**
   * Fields in display order (GET /config leads.fields).
   * @returns {Record<string, unknown>[]}
   */
  fields() {
    /** @param {string} key */
    const label = (key) => ({ en: Messages.get(key, 'en'), ar: Messages.get(key, 'ar') });
    /** @type {Record<string, unknown>[]} */
    const fields = [
      { id: 'name', type: 'text', required: true, max: LeadForm.NAME_MAX, label: label('field_name') },
      { id: 'phone', type: 'phone', required: true, label: label('field_phone') },
    ];
    if (this.mode('email') !== 'off') {
      fields.push({ id: 'email', type: 'email', required: this.mode('email') === 'required', label: label('field_email') });
    }
    if (this.mode('message') !== 'off') {
      fields.push({ id: 'message', type: 'textarea', required: this.mode('message') === 'required', max: LeadForm.MESSAGE_MAX, label: label('field_message') });
    }
    for (const f of this.packFields()) {
      fields.push(f);
    }
    return fields;
  }

  /**
   * Checks the visitor's input. Unknown keys are ignored; a non-object input counts as empty.
   * @param {unknown} input field id → value (a decoded JSON value)
   * @param {string} lang
   * @returns {[CleanLead, Record<string, string>]} [clean values, field id → message in `lang`]
   *   (both objects have a null prototype; errors are in PHP's insertion order)
   */
  validate(input, lang) {
    /** @type {Record<string, string>} */
    const errors = Object.create(null);
    /** @type {CleanLead} */
    const clean = { name: '', phone: '', email: null, message: null, fields: Object.create(null) };

    const name = line(str(field(input, 'name')));
    if (name === '') {
      errors.name = Messages.get('lead_required', lang);
    } else if (mbStrlen(name) > LeadForm.NAME_MAX) {
      errors.name = Messages.get('lead_too_long', lang, { max: LeadForm.NAME_MAX });
    }
    clean.name = name;

    const phoneRaw = str(field(input, 'phone'));
    const phone = phoneRaw !== '' ? Phone.normalise(phoneRaw) : null;
    if (phoneRaw === '') {
      errors.phone = Messages.get('lead_required', lang);
    } else if (phone === null) {
      errors.phone = Messages.get('lead_phone', lang);
    }
    clean.phone = phone ?? '';

    if (this.mode('email') !== 'off') {
      const email = phpTrim(str(field(input, 'email')));
      if (email === '') {
        if (this.mode('email') === 'required') {
          errors.email = Messages.get('lead_required', lang);
        }
      } else if (mbStrlen(email) > LeadForm.EMAIL_MAX || phpValidateEmail(email) === null) {
        errors.email = Messages.get('lead_email', lang);
      } else {
        clean.email = email;
      }
    }

    if (this.mode('message') !== 'off') {
      const message = str(field(input, 'message'));
      if (message === '') {
        if (this.mode('message') === 'required') {
          errors.message = Messages.get('lead_required', lang);
        }
      } else if (mbStrlen(message) > LeadForm.MESSAGE_MAX) {
        errors.message = Messages.get('lead_too_long', lang, { max: LeadForm.MESSAGE_MAX });
      } else {
        clean.message = message;
      }
    }

    for (const f of this.packFields()) {
      const id = phpString(f.id);
      if (!safeKey(id)) {
        continue;
      }
      const value = line(str(field(input, id)));
      if (value === '') {
        if (!phpEmpty(f.required)) {
          errors[id] = Messages.get(f.type === 'choice' ? 'lead_choice' : 'lead_required', lang);
        }
        continue;
      }
      if (f.type === 'choice') {
        const options = Array.isArray(f.options) ? f.options : (f.options !== null && typeof f.options === 'object' ? Object.values(f.options) : []);
        const values = options.filter((o) => o !== null && typeof o === 'object' && Object.hasOwn(o, 'value')).map((o) => o.value);
        if (!values.includes(value)) {
          errors[id] = Messages.get('lead_choice', lang);
          continue;
        }
      } else if (mbStrlen(value) > phpInt(f.max ?? 80)) {
        errors[id] = Messages.get('lead_too_long', lang, { max: phpInt(f.max ?? 80) });
        continue;
      }
      clean.fields[id] = value;
    }

    return [clean, errors];
  }

  /**
   * The label of a pack field's value ("buy" → "Buy"), for notifications and exports.
   * @param {string} id
   * @param {string} value
   * @param {string} [lang]
   * @returns {string}
   */
  valueLabel(id, value, lang = 'en') {
    for (const f of this.packFields()) {
      if (f.id === id && f.type === 'choice') {
        for (const o of Array.isArray(f.options) ? f.options : Object.values(f.options ?? {})) {
          if (o.value === value) {
            const labels = o.label ?? {};
            const l = safeKey(lang) && Object.hasOwn(labels, lang) && labels[lang] !== null ? labels[lang]
              : (Object.hasOwn(labels, 'en') && labels.en !== null ? labels.en : value);
            return phpString(l);
          }
        }
      }
    }
    return value;
  }

  /**
   * Field id → English label, for the pack's fields.
   * @returns {Record<string, string>} null prototype
   */
  packLabels() {
    /** @type {Record<string, string>} */
    const out = Object.create(null);
    for (const f of this.packFields()) {
      const id = phpString(f.id);
      if (safeKey(id)) {
        out[id] = phpString(f.label?.en);
      }
    }
    return out;
  }
}
