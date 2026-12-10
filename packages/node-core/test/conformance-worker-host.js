#!/usr/bin/env node
// @ts-check
/**
 * Runs the Worker conformance entry (templates/cloudflare/test/conformance-worker.js) in workerd
 * through Miniflare, with a local D1 database and the package's resources/ folder behind the ASSETS
 * binding. Same module as `wrangler dev -c templates/cloudflare/test/wrangler.test.toml --local`,
 * without needing wrangler (spec/v0.3.md 18.3). Test code only.
 *
 *   node packages/node-core/test/conformance-worker-host.js --port 8797
 *   YUZU_CONFORMANCE_URL=http://127.0.0.1:8797/yuzu/ node --test "spec/conformance/*.test.mjs"
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { workerModules, REPO_ROOT } from './n7-support.js';

/**
 * @param {{ port?: number, host?: string }} [opts]
 * @returns {Promise<{ url: string, close(): Promise<void> }>}
 */
export async function startWorkerConformance(opts = {}) {
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const entry = fileURLToPath(new URL('../../../templates/cloudflare/test/conformance-worker.js', import.meta.url));
  const host = opts.host ?? '127.0.0.1';
  const mf = new Miniflare({
    ...convertV4MiniflareOptions(/** @type {any} */ ({
      modules: workerModules(entry),
      modulesRoot: REPO_ROOT,
      compatibilityDate: '2026-12-01',
      d1Databases: { DB: 'yuzu-conformance-' + Date.now() },
      serviceBindings: {
        ASSETS: async (/** @type {Request} */ req) => {
          const path = new URL(req.url).pathname.slice(1);
          if (!/^[a-z0-9_\-/]+\.[a-z0-9]+$/.test(path) || path.includes('..')) {
            return new Response('', { status: 404 });
          }
          try {
            return new Response(await readFile(fileURLToPath(new URL('../resources/' + path, import.meta.url))));
          } catch {
            return new Response('', { status: 404 });
          }
        },
      },
    })),
    port: opts.port ?? 8797,
    host,
  });
  const url = await mf.ready;
  return {
    url: `${url.origin}/yuzu/`,
    async close() {
      await mf.dispose();
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--port');
  const started = await startWorkerConformance({ port: i > 0 ? Number(process.argv[i + 1]) : undefined });
  process.stderr.write(`Yuzu conformance server (Worker in Miniflare) on ${started.url}\n`);
  const stop = () => {
    started.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
