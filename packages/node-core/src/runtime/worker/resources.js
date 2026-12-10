// @ts-check
/**
 * runtime.resources for Workers (spec/v0.3.md 5.3, 16.3): the package's `resources/` folder
 * served by the static-assets binding (`env.ASSETS`, with `run_worker_first = true`, so nothing
 * is public by itself). Each read is `env.ASSETS.fetch('https://assets.invalid/<path>')`.
 */

import { checkResourcePath } from '../runtime.js';

/** @typedef {import('../runtime.js').Resources} Resources */

/**
 * @typedef {{ fetch(input: Request|string, init?: RequestInit): Promise<Response> }} AssetsBinding
 */

/**
 * @param {AssetsBinding|null|undefined} binding env.ASSETS (missing: every file reads as null)
 * @returns {Resources}
 */
export function assetsResources(binding) {
  /**
   * @param {string} path
   * @returns {Promise<Uint8Array|null>}
   */
  async function read(path) {
    checkResourcePath(path);
    if (binding === null || binding === undefined || typeof binding.fetch !== 'function') {
      return null;
    }
    const res = await binding.fetch(new Request('https://assets.invalid/' + path));
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  return {
    bytes: read,
    async text(path) {
      const b = await read(path);
      return b === null ? null : new TextDecoder('utf-8').decode(b);
    },
  };
}
