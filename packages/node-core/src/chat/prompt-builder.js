// @ts-check
/**
 * Port of Chat\PromptBuilder: fills the system prompt template (a synced copy of
 * spec/prompts/system.txt). The template comes in as text (the `promptText` option or
 * resources/prompts/system.txt, spec 5.3), so this class never reads files.
 */

import { Defaults } from '../config/defaults.js';
import { Hours } from '../support/hours.js';
import { Text } from '../support/text.js';
import { phpRtrim, phpTrim, phpString } from '../support/php.js';

/** @typedef {import('../config/settings.js').Settings} Settings */

const LEAD_RULE = '- When the visitor asks for a viewing, a callback, a quote or to be contacted, reply in one or two sentences that you can pass '
  + 'their request to the team and that a short form will appear below this message. Do not write the form, its fields, HTML or a list '
  + 'of details yourself, and never ask for their name, phone number or email in the chat. '
  + 'Then add the marker [[lead]] on its own line at the very end of your reply.';

/** Stands in for the facts until every other placeholder is filled */
const FACTS = '\x00yuzu-facts\x00';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The error PHP throws for a missing template, with the same hint. */
export const MISSING_TEMPLATE = 'Yuzu: system prompt template missing or empty: prompts/system.txt'
  + '. It was probably left out when the site was deployed (some deploys skip certain file types); '
  + 'upload it with the rest of the Yuzu core files.';

export class PromptBuilder {
  /**
   * @param {Settings} settings
   * @param {string|null} template the template text (null or '' throws, as PHP for a missing file)
   * @param {Record<string, any>} [pack] the business pack (Packs.get); {} = none
   * @param {{ now?: () => number, zones?: Set<string>|null }} [options] clock (epoch ms) and the time-zone list
   */
  constructor(settings, template, pack = {}, options = {}) {
    if (typeof template !== 'string' || template === '') {
      throw new Error(MISSING_TEMPLATE);
    }
    /** @private */
    this.settings = settings;
    /** @private */
    this.pack = pack ?? {};
    /** @private */
    this.template = template.split('\r\n').join('\n');
    /** @private */
    this.now = options.now ?? (() => Date.now());
    /** @private */
    this.zones = options.zones ?? null;
  }

  /**
   * @param {string} facts
   * @param {string|null} page
   * @returns {string}
   */
  build(facts, page) {
    const s = this.settings;
    // The widget sends location.pathname (the full path), so it joins the origin, not a sub-folder site URL
    const siteUrl = phpRtrim(phpString(s.get('site.url', '')), '/');
    const origin = Text.origin(phpString(s.get('site.url', ''))) ?? '';
    const pageUrl = origin + (page ?? '/');

    const extra = phpTrim(phpString(s.get('assistant.extra_scope', '')));
    const rules = phpTrim(phpString(this.pack.prompt ?? ''));
    const nowMs = this.now();
    const d = new Date(nowMs);

    /** @type {Record<string, string>} */
    const vars = {
      assistant_name: phpString(s.get('assistant.name', 'Yuzu')),
      site_name: phpString(s.get('site.name', 'this website')),
      site_url: siteUrl !== '' ? siteUrl : 'this website',
      site_description: phpTrim(phpString(s.get('site.description', ''))),
      today: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
      page_url: pageUrl,
      topics: this.topics(),
      extra_scope: extra !== '' ? extra : '',
      contact: this.contact(),
      hours: new Hours(hoursConfig(s.get('hours', {})), { now: this.now, zones: this.zones ?? undefined }).promptLine(nowMs),
      lead_rule: s.bool('leads.enabled', true) ? LEAD_RULE : '',
      business_rules: rules !== '' ? 'BUSINESS RULES\n' + rules : '',
      facts: facts !== '' ? FACTS : '',
    };
    const value = (/** @type {string} */ name) => (Object.hasOwn(vars, name) ? vars[name] : '');

    // A placeholder alone on its line disappears with its line when empty
    let prompt = this.template.replace(/^\{\{([a-z_]+)\}\}\n/gm, (_m, name) => (value(name) !== '' ? value(name) + '\n' : ''));
    prompt = prompt.replace(/\{\{([a-z_]+)\}\}/g, (_m, name) => value(name));
    prompt = prompt.replace(/\n{3,}/g, '\n\n');
    // The facts go in last and untouched, so page text with "{{...}}" is never filled in or reshaped
    const at = prompt.lastIndexOf(FACTS);
    return at === -1 ? prompt : prompt.slice(0, at) + facts + prompt.slice(at + FACTS.length);
  }

  /**
   * The owner's topics; the pack's when the owner left them empty (or at the default).
   * @private
   * @returns {string}
   */
  topics() {
    const topics = phpTrim(phpString(this.settings.get('assistant.topics', '')));
    const packTopics = phpTrim(phpString(this.pack.topics ?? ''));
    const assistant = /** @type {Record<string, unknown>} */ (Defaults.all().assistant);
    if (packTopics !== '' && (topics === '' || topics === assistant.topics)) {
      return packTopics;
    }
    return topics;
  }

  /** @private */
  contact() {
    /** @type {string[]} */
    const parts = [];
    const wa = phpTrim(phpString(this.settings.get('assistant.whatsapp', '')));
    const url = phpTrim(phpString(this.settings.get('assistant.contact_url', '')));
    if (wa !== '') {
      parts.push('WhatsApp (' + wa + ')');
    }
    if (url !== '') {
      parts.push('the contact page (' + url + ')');
    }
    return parts.length > 0 ? parts.join(' or ') : 'the contact details on this website';
  }
}

/**
 * PHP's (array) cast of the "hours" setting, as the object Hours reads.
 * @param {unknown} v
 * @returns {Record<string, unknown>}
 */
export function hoursConfig(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? /** @type {Record<string, unknown>} */ (v) : {};
}
