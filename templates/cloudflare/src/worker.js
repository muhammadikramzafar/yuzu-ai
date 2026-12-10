// Yuzu AI on Cloudflare Workers. Everything is configured in wrangler.toml and with secrets.
import { createWorker } from '@yuzu-ai/core/worker';

export default createWorker({
  config: (env) => ({ site: { name: env.YUZU_SITE_NAME, url: env.YUZU_SITE_URL } }),
});
