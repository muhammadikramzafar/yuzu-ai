// @ts-check
// ChatService and PromptBuilder details not covered by the PHP test ports (api, regression,
// injection, lead-api): search with the previous question, history window, stored links bytes,
// feedback id parsing, the prompt's date and hours line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CallbackSource } from '../src/knowledge/callback-source.js';
import { Item } from '../src/knowledge/item.js';
import { PromptBuilder } from '../src/chat/prompt-builder.js';
import { makeYuzu, ReplyProvider } from './n5-support.js';

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [config]
 */
async function setup(t, config = {}) {
  /** @type {string[]} */
  const queries = [];
  const source = new CallbackSource((query) => {
    queries.push(query);
    return query.includes('marina')
      ? [new Item('Marina villas', 'Villas in Dubai Marina from AED 3m.', 'https://example.ae/marina/', 0.9, false, true, 'Prices')]
      : [];
  });
  const provider = new ReplyProvider('p', 'Here you go: /marina/');
  const y = await makeYuzu({ providers: [provider], sources: [source], config }, { t });
  return { y, provider, queries };
}

test('chat: a short follow-up searches with the previous question; chips follow the latest one', async (t) => {
  const { y, provider, queries } = await setup(t);
  const first = await y.post('/chat', { message: 'villas in the marina' });
  assert.deepEqual(first.data.links, [{ title: 'Marina villas', url: 'https://example.ae/marina/' }]);
  queries.length = 0;
  const second = await y.post('/chat', { message: 'what about prices?', conversation: first.data.conversation });
  assert.deepEqual(queries, ['villas in the marina what about prices?', 'what about prices?']);
  assert.deepEqual(second.data.links, first.data.links, 'a follow-up matching nothing alone keeps the topic chips');
  const last = provider.messages[provider.messages.length - 1];
  assert.equal(last[0].role, 'system');
  assert.ok(last[0].content.includes('Villas in Dubai Marina'));
  assert.deepEqual(last.slice(1).map((m) => m.role), ['user', 'assistant', 'user']);
});

test('chat: links are stored with PHP json_encode flags (unescaped slashes and unicode)', async (t) => {
  const { y } = await setup(t);
  const d = (await y.post('/chat', { message: 'villas in the marina' })).data;
  const stored = await y.db.value('SELECT links_json FROM {messages} WHERE id = ?', [d.message_id]);
  assert.equal(stored, '[{"title":"Marina villas","url":"https://example.ae/marina/"}]');
});

test('chat: history is limited to limits.history_messages, each cut at 1500 characters', async (t) => {
  const { y, provider } = await setup(t, { limits: { history_messages: 2 } });
  const long = 'x'.repeat(1700) + ' marina';
  const c = (await y.post('/chat', { message: long })).data.conversation;
  await y.post('/chat', { message: 'two', conversation: c });
  await y.post('/chat', { message: 'three', conversation: c });
  const last = provider.messages[provider.messages.length - 1];
  assert.equal(last.length, 1 + 2 + 1);
  await y.post('/chat', { message: 'four', conversation: c, lang: 'en' });
  const withLong = provider.messages[1];
  assert.equal(withLong[1].content.length, 1500);
});

test('chat: feedback accepts integer ids and digit strings only', async (t) => {
  const { y } = await setup(t);
  const d = (await y.post('/chat', { message: 'hi' })).data;
  for (const id of [String(d.message_id) + '.0', -1, '', null, [d.message_id]]) {
    assert.equal((await y.post('/feedback', { conversation: d.conversation, message_id: id, value: 'up' })).status, 204);
  }
  assert.equal(await y.db.value('SELECT COUNT(*) FROM {feedback}'), 0);
  await y.post('/feedback', { conversation: d.conversation, message_id: String(d.message_id), value: 'down' });
  assert.equal(Number(await y.db.value('SELECT value FROM {feedback} WHERE message_id = ?', [d.message_id])), -1);
});

test('chat: a failed answer is not stored and not counted; the conversation token is returned', async (t) => {
  const provider = new ReplyProvider('p', null);
  const y = await makeYuzu({ providers: [provider], config: { limits: { per_ip_hour: 1 } } }, { t });
  for (let i = 0; i < 3; i++) {
    const r = await y.post('/chat', { message: 'hi' });
    assert.equal(r.status, 503);
    assert.match(r.data.conversation, /^[a-f0-9]{32}$/);
  }
  assert.equal(await y.db.value("SELECT COUNT(*) FROM {messages} WHERE role = 'user'"), 0);
});

test('prompt: today in UTC from the runtime clock; the hours line in the zone of the settings', async (t) => {
  const { y } = await setup(t, {
    hours: { enabled: true, timezone: 'Asia/Dubai', week: { mon: [['09:00', '18:00']], tue: [['09:00', '18:00']] } },
  });
  const yuzu = await y.yuzu();
  const template = '{{today}}\n{{hours}}\n{{site_url}} {{page_url}}\n';
  const out = new PromptBuilder(yuzu.settings(), template, {}, { now: y.runtime.now, zones: yuzu.zones() }).build('', '/a');
  // T0 = 2026-12-08 12:00 UTC, a Tuesday, 16:00 in Dubai
  assert.ok(out.startsWith('8 December 2026\nOpening hours (Asia/Dubai time): '), out);
  assert.ok(out.includes('Right now: open.'));
  assert.ok(out.endsWith('https://example.ae https://example.ae/a\n'));
});
