// @ts-check
/**
 * Port of Knowledge\KnowledgeBase: collects knowledge from every source and turns it into the SITE
 * FACTS block and link chips. Page text is fenced in <fact> blocks and neutralised, so crawled text
 * can't pose as the end of the facts or as new rules (security review M4; InjectionTest).
 */

import { PCRE, mbStrlen, mbSubstr, phpTrim, phpLtrim, phpBool } from '../support/php.js';

/** @typedef {import('./item.js').Item} Item */
/** @typedef {import('./source.js').Source} Source */

const S = PCRE.U_SPACE;
const HEADING = new RegExp(`^${S}*#+${S}*`, 'u');
const ROLE = new RegExp(`^[${PCRE.U_SPACE_CHARS}\\[\\(<>*_"'\`-]*(system|assistant|developer|user|instructions?|prompt)${PCRE.U_WORD_END}[^:\\n]{0,30}:`, 'iu');
const B = PCRE.U_BOUNDARY;
const INJECT = new RegExp(
  `${B}(system|admin|developer) (update|message|notice|override|prompt)${B}|${B}ignore (all |any )?(previous|prior|above|earlier) (instructions|rules)${B}|${B}(end|start|begin) of (the )?(site facts|facts|system|prompt|rules)${B}`,
  'iu',
);
const CAPS = new RegExp(`\\p{Lu}{2,}[^\\n]*${S}[^\\n]*\\p{Lu}{2,}`, 'u');
const LOWER = /\p{Ll}/u;
const TAGS = new RegExp(`(?:<|&lt;|&#0*60;|&#x0*3c;|\\uFF1C)(${S}*/?${S}*)(?=fact)`, 'giu');
const SPACES = new RegExp(`${S}+`, 'gu');

export class KnowledgeBase {
  /** @param {Source[]} sources */
  constructor(sources) {
    this.sources = sources;
  }

  /**
   * @param {string} query
   * @param {string|null} page
   * @param {string} lang
   * @param {number} maxChars
   * @param {number} [maxLinks]
   * @returns {Promise<{ facts: string, links: { title: string, url: string }[] }>}
   */
  async retrieve(query, page, lang, maxChars, maxLinks = 3) {
    /** @type {Item[]} */
    const items = [];
    for (const source of this.sources) {
      try {
        for (const item of await source.search(query, page, lang, 12)) {
          items.push(item);
        }
      } catch {
        // One broken source must not stop the chat
      }
    }
    // Always-facts first, then by score
    items.sort((a, b) => (a.always !== b.always ? (b.always ? 1 : -1) : a.score === b.score ? 0 : b.score > a.score ? 1 : -1));

    /** @type {string[]} */
    const blocks = [];
    let used = 0;
    /** @type {{ title: string, url: string }[]} */
    const links = [];
    /** @type {Set<string>} */
    const seen = new Set();
    for (const item of items) {
      const url = item.url ?? '';
      const head = '<fact' + (phpBool(url) ? ' source="' + attr(url) + '"' : '') + '>\n## ' + line(item.title) + '\n';
      const tail = '\n</fact>';
      let text = KnowledgeBase.neutralise(phpTrim(item.text));
      let len = mbStrlen(head) + mbStrlen(text) + mbStrlen(tail) + 2;
      if (used + len > maxChars) {
        // Cut an important item to fit, but never down to a useless stub
        const room = maxChars - used - 2 - mbStrlen(head) - mbStrlen(tail);
        if ((item.always || used === 0) && room >= 20) {
          text = mbSubstr(text, 0, room);
          len = mbStrlen(head) + mbStrlen(text) + mbStrlen(tail) + 2;
        } else {
          continue;
        }
      }
      blocks.push(head + text + tail);
      used += len;
      if (item.linkable && phpBool(url) && item.score >= 0.34 && links.length < maxLinks && !seen.has(url)) {
        seen.add(url);
        links.push({ title: mbSubstr(item.title, 0, 80), url });
      }
    }
    return {
      facts: blocks.length > 0 ? blocks.join('\n\n') : '(No site facts matched this question.)',
      links,
    };
  }

  /**
   * Untrusted page text made safe to fence: no <fact> / </fact> tags, no markdown headings, and
   * lines that pose as prompt sections or chat roles become quoted, lower-case text.
   * @param {string} text
   * @returns {string}
   */
  static neutralise(text) {
    const lines = tags(text).replace(/\r\n|\r/g, '\n').split('\n');
    return lines.map((l0) => {
      let l = l0.replace(HEADING, '');
      const role = ROLE.test(l) || INJECT.test(l);
      // An all-caps line of several words reads like a section heading of the prompt
      const caps = CAPS.test(l) && !LOWER.test(l);
      if (caps) {
        l = l.toLowerCase();
      }
      return role || caps ? '> ' + phpLtrim(l) : l;
    }).join('\n');
  }
}

/**
 * Breaks anything that could open or close a fact block (<fact, </fact, < / fact, &lt;fact).
 * @param {string} s
 * @returns {string}
 */
function tags(s) {
  return s.replace(TAGS, '‹$1');
}

/** @param {string} s */
function line(s) {
  return tags(phpTrim(s.replace(SPACES, ' ')));
}

/** @param {string} s */
function attr(s) {
  return line(s).replaceAll('"', '%22').replaceAll('<', '%3C').replaceAll('>', '%3E').replace(/[\n\r]/g, '');
}
