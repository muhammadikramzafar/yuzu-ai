// @ts-check
// A Worker entry for worker-runtime.test.js: createWorker() from src with a stand-in createYuzu
// that uses what the real one would get (the D1 database through N2's driver and Schema, the
// runtime's resources and env), so the Worker plumbing runs in workerd with a real local D1.
// The real createYuzu (package N5) runs through worker-entry-real.js once it exists.

import { createWorker } from '../src/runtime/worker/index.js';
import { Schema } from '../src/store/schema.js';
import { fromWebRequest } from '../src/http/request.js';

/** @param {Record<string, any>} options */
function standInCreateYuzu(options) {
  const db = options.database;
  const runtime = options.runtime;
  let installs = 0;
  /** @type {unknown[]} */
  const scheduled = [];
  return {
    async install() {
      installs++;
      return new Schema(db).migrate();
    },
    /** @param {unknown} opts */
    async scheduled(opts) {
      scheduled.push(opts);
      return { ok: true };
    },
    /**
     * @param {Request} request
     * @param {{ ip: string, https: boolean, country?: string|null }} info
     */
    async handle(request, info) {
      const url = new URL(request.url);
      const admin = url.pathname.startsWith(options.adminPath);
      const req = await fromWebRequest(request, { basePath: admin ? options.adminPath : options.publicPath, ...info });
      if (req.path === '/state') {
        const providers = await runtime.resources.text('providers.json');
        const tables = await db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ORDER BY name", [db.prefix + '%']);
        return Response.json({
          schema: await new Schema(db).version(),
          tables: tables.map((/** @type {{ name: string }} */ t) => t.name),
          installs,
          scheduled,
          info,
          hostCountry: options.country(req),
          dev: options.dev,
          envDev: runtime.env.YUZU_DEV ?? null,
          capabilities: runtime.capabilities,
          runtime: runtime.name,
          site: options.config.site ?? null,
          publicPath: options.publicPath,
          mailer: typeof options.mailer,
          providers: providers !== null && providers.includes('groq'),
          headers: { origin: req.header('origin'), cookie: req.header('cookie'), csrf: req.header('x-yuzu-csrf'), site: req.header('sec-fetch-site') },
          bodyLength: new TextEncoder().encode(req.body).length,
        });
      }
      if (req.path === '/api/login') {
        const h = new Headers({ 'Content-Type': 'application/json' });
        h.append('Set-Cookie', 'yuzu_admin=abc; Path=/yuzu-admin/; HttpOnly; SameSite=Strict; Secure');
        h.append('Set-Cookie', 'yuzu_csrf=xyz; Path=/yuzu-admin/; SameSite=Strict');
        return new Response('{"ok":true}', { status: 200, headers: h });
      }
      if (req.path === '/throw') {
        throw new RangeError('detail that must not leak');
      }
      return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
    },
  };
}

export default createWorker({
  createYuzu: standInCreateYuzu,
  config: (env) => ({ site: { name: env.YUZU_SITE_NAME } }),
});
