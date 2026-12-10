// Crawl the fixture site through the admin API, then chat with links (spec/admin-api.md "Knowledge", spec/api.md /chat links).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertShape, assertAdminError, crawlSite } from './helpers.mjs';

const STEP = { done: 'boolean', processed: 'integer', indexed: 'integer', queued: 'integer', errors: 'integer', skipped: 'integer' };

test('Crawl: start, step until done, robots.txt honoured', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const start = await admin.post('api/knowledge/crawl', { max_pages: 20 });
  assert.equal(start.status, 200, start.text);
  assertShape(start.json, { ok: 'boolean', crawl: 'object' });
  assertAdminError(await admin.post('api/knowledge/crawl', { max_pages: 20 }), 409, 'busy');
  assertAdminError(await admin.post('api/knowledge/crawl', { max_pages: 0 }), 422, 'invalid');

  let step;
  for (let i = 0; i < 20; i++) {
    step = await admin.post('api/knowledge/crawl/step', {});
    assert.equal(step.status, 200, step.text);
    assertShape(step.json, { ok: 'boolean', step: STEP, crawl: 'object' });
    if (step.json.step.done) break;
  }
  assert.equal(step.json.step.done, true);

  const knowledge = await admin.get('api/knowledge');
  assert.equal(knowledge.status, 200);
  assertShape(knowledge.json, {
    ok: 'boolean', stats: 'object', crawl: 'object',
    items: [{ url: 'string', title: 'string|null', lang: 'string|null', chunks: 'integer', source: 'string', status: 'string' }],
    total: 'integer', page: 'integer', per_page: 'integer',
  });
  const urls = knowledge.json.items.map((d) => d.url);
  for (const u of ['https://example.ae/', 'https://example.ae/villas', 'https://example.ae/contact']) {
    assert.ok(urls.includes(u), `${u} indexed: ${JSON.stringify(urls)}`);
  }
  assert.ok(!urls.some((u) => u.includes('/private/')), 'robots.txt disallowed page indexed');
  const fetched = (await yz.outbound()).filter((r) => r.method === 'GET').map((r) => r.url);
  assert.ok(!fetched.some((u) => u.includes('/private/')), 'robots.txt disallowed page fetched');
});

test('Chat links: from the index, as {title, url}, only to link_hosts', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  await crawlSite(admin);
  const res = await yz.chat('Which villas do you have in Dubai Hills?', { page: '/' });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { links: [{ title: 'string', url: 'string' }] });
  assert.ok(res.json.links.length >= 1, 'expected at least one link');
  assert.ok(res.json.links.some((l) => l.url === 'https://example.ae/villas'), JSON.stringify(res.json.links));
  const hosts = (await yz.api('GET', 'config', { origin: null })).json.link_hosts;
  for (const l of res.json.links) {
    assert.ok(hosts.includes(new URL(l.url).hostname), `${l.url} not in link_hosts ${JSON.stringify(hosts)}`);
  }

  const detail = await admin.get('api/conversations');
  const id = detail.json.items[0].id;
  const conv = await admin.get(`api/conversations/${id}`);
  const assistant = conv.json.messages.find((m) => m.role === 'assistant');
  assert.deepEqual(assistant.links, res.json.links);
});

test('Knowledge search and document removal', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  await crawlSite(admin);
  const res = await admin.post('api/knowledge/search', { query: 'Dubai Hills villas' });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', items: [{ url: 'string', title: 'string|null', heading: 'string|null', text: 'string', score: 'number' }] });
  assert.ok(res.json.items.length >= 1);
  assert.equal(res.json.items[0].url, 'https://example.ae/villas');
  for (const it of res.json.items) assert.ok(it.text.length <= 300);

  const del = await admin.del('api/knowledge/documents?url=' + encodeURIComponent('https://example.ae/villas'));
  assert.equal(del.status, 200, del.text);
  const urls = (await admin.get('api/knowledge')).json.items.map((d) => d.url);
  assert.ok(!urls.includes('https://example.ae/villas'));
});

test('Overview reflects the indexed site and the checklist', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  await crawlSite(admin);
  const res = await admin.get('api/overview');
  assert.equal(res.status, 200);
  assert.ok(res.json.knowledge.documents >= 3);
  assert.ok(res.json.knowledge.chunks >= 3);
  const done = Object.fromEntries(res.json.checklist.map((c) => [c.id, c.done]));
  assert.equal(done.site, true);
  assert.equal(done.key, true);
  assert.equal(done.knowledge, true);
});
