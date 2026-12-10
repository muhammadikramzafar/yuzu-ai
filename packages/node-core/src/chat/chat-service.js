// @ts-check
/**
 * Port of Chat\ChatService: one visitor message in, one assistant reply out, with limits,
 * history and logging. Limits are counted in {state} with Store.hit() (atomic in Node, 7.7), so
 * deleting a chat (/forget, retention, admin erase) never gives the visitor more questions.
 */

import { CallContext } from '../ai/call-context.js';
import { YuzuResponse } from '../http/response.js';
import { Messages } from '../support/messages.js';
import { Text } from '../support/text.js';
import { JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE, phpJsonEncode } from '../support/json.js';
import { mbStrlen, mbSubstr, phpInt, phpNumberFormat, phpString, phpTrim } from '../support/php.js';

/** @typedef {import('../config/settings.js').Settings} Settings */
/** @typedef {import('../store/store.js').Store} Store */
/** @typedef {import('../ai/router.js').Router} Router */
/** @typedef {import('../knowledge/knowledge-base.js').KnowledgeBase} KnowledgeBase */
/** @typedef {import('./prompt-builder.js').PromptBuilder} PromptBuilder */
/** @typedef {import('../support/crypto.js').Crypto} Crypto */
/** @typedef {import('../leads/lead-store.js').LeadStore} LeadStore */

/**
 * PHP's `is_string($input[$k] ?? null) ? $input[$k] : ''`.
 * @param {Record<string, unknown>} input
 * @param {string} key
 * @returns {string|null}
 */
export function inputString(input, key) {
  const v = Object.hasOwn(input, key) ? input[key] : null;
  return typeof v === 'string' ? v : null;
}

export class ChatService {
  /**
   * @param {Settings} settings
   * @param {Store} store
   * @param {Router} router
   * @param {KnowledgeBase} knowledge
   * @param {PromptBuilder} prompts
   * @param {Crypto} crypto
   * @param {LeadStore|null} [leads]
   */
  constructor(settings, store, router, knowledge, prompts, crypto, leads = null) {
    /** @private */ this.settings = settings;
    /** @private */ this.store = store;
    /** @private */ this.router = router;
    /** @private */ this.knowledge = knowledge;
    /** @private */ this.prompts = prompts;
    /** @private */ this.crypto = crypto;
    /** @private */ this.leads = leads;
  }

  /**
   * @param {Record<string, unknown>} input message, conversation, page, lang
   * @param {string} ip
   * @param {string|null} [country] the visitor's country (geo routing only; never stored or sent to a provider)
   * @returns {Promise<YuzuResponse>}
   */
  async chat(input, ip, country = null) {
    const raw = inputString(input, 'message') ?? '';
    const message = Text.clean(raw);
    const lang = Text.lang(message, inputString(input, 'lang'));

    if (!this.settings.bool('enabled', true)) {
      return this.error(503, 'disabled', lang);
    }
    if (message === '') {
      return this.error(400, 'invalid', lang);
    }
    const max = this.settings.int('limits.max_input_chars', 2000);
    if (mbStrlen(message) > max) {
      return this.error(400, 'too_long', lang, { max: phpNumberFormat(max) });
    }
    if (!this.router.ready()) {
      return this.error(503, 'unavailable', lang);
    }

    const page = Text.validPage(inputString(input, 'page'));
    const ipHash = await this.crypto.hashIp(ip);

    const token = inputString(input, 'conversation') ?? '';
    let conversation = token !== '' ? await this.store.conversation(token) : null;
    // With privacy.require_consent, chats only run in a conversation consented through POST /consent
    if (this.settings.bool('privacy.require_consent', false) && (conversation === null || empty(conversation.consent_at))) {
      return this.error(400, 'consent_required', lang);
    }

    // Counted in the state table, not from stored messages, so deleting a chat never gives more questions
    const dayKey = 'rl:chat:day:' + ipHash;
    const hourKey = 'rl:chat:hour:' + ipHash;
    if ((await this.store.hit(dayKey, 86400)) > this.settings.int('limits.per_ip_day', 60)) {
      return this.error(429, 'rate_limited', lang).withHeader('Retry-After', '86400');
    }
    if ((await this.store.hit(hourKey, 3600)) > this.settings.int('limits.per_ip_hour', 20)) {
      await this.store.unhit(dayKey);
      return this.error(429, 'rate_limited', lang).withHeader('Retry-After', '3600');
    }
    const uncount = async () => {
      await this.store.unhit(dayKey);
      await this.store.unhit(hourKey);
    };

    if (conversation === null) {
      conversation = await this.store.createConversation(ipHash, page, lang);
    }
    if (phpInt(conversation.message_count) >= this.settings.int('limits.per_conversation', 30)) {
      await uncount();
      return this.error(400, 'conversation_full', lang);
    }

    const conversationId = phpInt(conversation.id);
    // Every AI call for this message (the cross-language search included) carries the
    // conversation for usage rows and the country for geo routing
    const ctx = new CallContext(conversationId, country, 'chat');
    const conv = conversation;
    return this.router.within(ctx, () => this.answer(ctx, conv, message, lang, page, ipHash, uncount));
  }

  /**
   * @private
   * @param {CallContext} ctx
   * @param {Record<string, unknown>} conversation
   * @param {string} message
   * @param {string} lang
   * @param {string|null} page
   * @param {string} ipHash
   * @param {() => Promise<void>} uncount
   * @returns {Promise<YuzuResponse>}
   */
  async answer(ctx, conversation, message, lang, page, ipHash, uncount) {
    const conversationId = phpInt(conversation.id);
    const history = await this.store.history(conversationId, this.settings.int('limits.history_messages', 6));
    const userMessageId = await this.store.addMessage(conversationId, 'user', message, { page, ip_hash: ipHash });

    // Short follow-ups ("which ones are in Dubai Marina?") also search with the previous question
    let search = message;
    if (mbStrlen(message) < 80) {
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].role === 'user') {
          search = phpString(history[i].content) + ' ' + message;
          break;
        }
      }
    }
    const maxFacts = this.settings.int('limits.max_facts_chars', 7000);
    const knowledge = await this.knowledge.retrieve(search, page, lang, maxFacts);
    let links = knowledge.links;
    if (search !== message) {
      // The chips must fit the latest message, not pages that matched only the earlier question.
      // A follow-up that matches nothing on its own ("tell me more") keeps the topic's chips.
      const own = await this.knowledge.retrieve(message, page, lang, maxFacts);
      if (own.links.length > 0) {
        links = own.links;
      }
    }

    /** @type {{ role: string, content: string }[]} */
    const messages = [{ role: 'system', content: this.prompts.build(knowledge.facts, page) }];
    for (const h of history) {
      messages.push({ role: phpString(h.role), content: mbSubstr(phpString(h.content), 0, 1500) });
    }
    messages.push({ role: 'user', content: message });

    const result = await this.router.generate(messages, 'chat', {}, ctx);
    if (!result.ok) {
      // Nothing was answered: forget the question so a retry is not stored (or counted) twice
      await this.store.removeMessage(conversationId, userMessageId);
      await uncount();
      return this.error(503, 'unavailable', lang, {}, phpString(conversation.token));
    }

    let [reply, noInfo] = Text.stripNoInfo(result.text);
    const [stripped, leadMarker] = Text.stripLead(reply);
    reply = stripped;
    const linksJson = links.length > 0 ? phpJsonEncode(links, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) : null;
    const id = await this.store.addMessage(conversationId, 'assistant', reply, {
      provider: result.provider,
      model: result.model,
      links_json: linksJson === false ? null : linksJson,
      no_info: noInfo,
    });

    return YuzuResponse.json(200, {
      ok: true,
      conversation: phpString(conversation.token),
      message_id: id,
      reply,
      links,
      no_info: noInfo,
      offer_lead: await this.offerLead(conversationId, leadMarker, noInfo),
    });
  }

  /**
   * Offer the lead form: the assistant flagged intent, or had no answer (when the owner wants that),
   * and no lead was saved here yet.
   * @private
   * @param {number} conversationId
   * @param {boolean} marker
   * @param {boolean} noInfo
   */
  async offerLead(conversationId, marker, noInfo) {
    if (!this.settings.bool('leads.enabled', true)) {
      return false;
    }
    if (!marker && !(noInfo && this.settings.bool('leads.offer_on_no_info', true))) {
      return false;
    }
    return this.leads === null || (await this.leads.countForConversation(conversationId)) === 0;
  }

  /**
   * Always 204, so the endpoint can't be used to probe other conversations.
   * @param {Record<string, unknown>} input
   * @returns {Promise<YuzuResponse>}
   */
  async feedback(input) {
    const token = inputString(input, 'conversation') ?? '';
    const raw = Object.hasOwn(input, 'message_id') ? input.message_id : null;
    const id = Number.isInteger(raw) || (typeof raw === 'string' && /^[0-9]+$/.test(raw)) ? phpInt(raw) : 0;
    const value = Object.hasOwn(input, 'value') ? input.value : null;
    if (id > 0 && (value === 'up' || value === 'down')) {
      const conversation = await this.store.conversation(token);
      if (conversation !== null) {
        await this.store.feedback(phpInt(conversation.id), id, value === 'up' ? 1 : -1);
      }
    }
    return YuzuResponse.noContent();
  }

  /**
   * @param {number} status
   * @param {string} code
   * @param {string} lang
   * @param {Record<string, string|number>} [vars]
   * @param {string|null} [conversation]
   * @returns {YuzuResponse}
   */
  error(status, code, lang, vars = {}, conversation = null) {
    /** @type {Record<string, unknown>} */
    const body = { ok: false, error: code, message: Messages.get(code, lang, vars), links: this.contactLinks(lang) };
    if (conversation !== null) {
      body.conversation = conversation;
    }
    return YuzuResponse.json(status, body);
  }

  /**
   * @private
   * @param {string} lang
   * @returns {{ title: string, url: string }[]}
   */
  contactLinks(lang) {
    const links = [];
    const wa = phpTrim(phpString(this.settings.get('assistant.whatsapp', '')));
    const url = phpTrim(phpString(this.settings.get('assistant.contact_url', '')));
    if (wa !== '') {
      links.push({ title: Messages.get('whatsapp', lang), url: wa });
    }
    if (url !== '') {
      links.push({ title: Messages.get('contact', lang), url });
    }
    return links;
  }
}

/**
 * PHP's empty(): null, '', '0', 0, false.
 * @param {unknown} v
 * @returns {boolean}
 */
export function empty(v) {
  return v === null || v === undefined || v === '' || v === '0' || v === 0 || v === false;
}
