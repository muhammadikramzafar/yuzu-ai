// @ts-check
// The Worker entry exactly as the template's (spec/v0.3.md 14.6), with the core's own
// createYuzu: worker-runtime.test.js runs it in workerd once package N5 is in place.

import { createWorker } from '../src/runtime/worker/index.js';

export default createWorker({
  config: (env) => ({ site: { name: env.YUZU_SITE_NAME, url: env.YUZU_SITE_URL } }),
});
