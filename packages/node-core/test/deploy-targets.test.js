// @ts-check
// N8: the deploy files exist and agree with the spec, and both conformance hosts answer a chat
// (the Node server, and the Worker entry in workerd through Miniflare with a local D1).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startConformanceServer } from './conformance-server.js';
import { startWorkerConformance } from './conformance-worker-host.js';

/** @param {string} rel */
const repo = (rel) => readFileSync(fileURLToPath(new URL('../../../' + rel, import.meta.url)), 'utf8');

describe('deploy files', () => {
  test('wrangler.toml: D1, assets served through the Worker, both Cron Triggers, no nodejs_compat', () => {
    const toml = repo('templates/cloudflare/wrangler.toml');
    assert.match(toml, /\[\[d1_databases\]\]\s+binding = "DB"/);
    assert.match(toml, /binding = "ASSETS"\s+run_worker_first = true/);
    assert.match(toml, /crons = \["\*\/5 \* \* \* \*", "17 3 \* \* \*"\]/);
    assert.doesNotMatch(toml, /^\s*compatibility_flags/m);
    assert.match(repo('templates/cloudflare/src/worker.js'), /createWorker/);
  });

  test('Dockerfile: non-root, volume, serve entry, health check', () => {
    const d = repo('docker/Dockerfile');
    assert.match(d, /^USER node$/m);
    assert.match(d, /^VOLUME \["\/data"\]$/m);
    assert.match(d, /^HEALTHCHECK /m);
    assert.match(d, /CMD \["node", "packages\/node-core\/bin\/yuzu\.js", "serve"\]/);
  });
});

/**
 * @param {string} base public API base
 * @param {string} instance
 */
async function chatOnce(base, instance) {
  const control = new URL('/__yuzu_test/', base);
  const reset = await fetch(new URL('reset', control), { method: 'POST', headers: { 'X-Yuzu-Test-Instance': instance, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(reset.status, 200);
  const reply = /** @type {any} */ (await reset.json());
  assert.match(reply.setup_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const headers = { 'X-Yuzu-Test-Instance': instance, Origin: 'https://example.ae', 'Content-Type': 'application/json' };
  const health = await fetch(new URL('health', base), { headers });
  assert.equal(((/** @type {any} */ (await health.json())).ok), true);
  const chat = await fetch(new URL('chat', base), { method: 'POST', headers, body: JSON.stringify({ message: 'Hello' }) });
  assert.equal(chat.status, 200);
  const body = /** @type {any} */ (await chat.json());
  assert.equal(body.ok, true);
  assert.match(body.reply, /mock answer/);
  const out = /** @type {any} */ (await (await fetch(new URL('outbound', control), { headers })).json());
  assert.equal(out.requests.filter((/** @type {any} */ r) => r.method === 'POST').length, 1);
  const missing = await fetch(new URL('health', base), { headers: { 'X-Yuzu-Test-Instance': 'never-reset' } });
  assert.equal(missing.status, 409);
}

describe('conformance hosts', () => {
  test('Node server: reset, health, one chat, outbound log, 409 before reset', async () => {
    const s = await startConformanceServer({ port: 0 });
    try {
      await chatOnce(s.url, 'n8-node');
    } finally {
      await s.close();
    }
  });

  test('Worker entry in workerd: reset, health, one chat, outbound log, 409 before reset', async () => {
    const w = await startWorkerConformance({ port: 0 });
    try {
      await chatOnce(w.url, 'n8-worker');
    } finally {
      await w.close();
    }
  });
});
