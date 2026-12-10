// @ts-check
/**
 * runtime.resources for Node (spec/v0.3.md 5.3): read-only files of the package's `resources/`
 * folder (synced copies, 2.1). Paths are checked with checkResourcePath() (no "..", no absolute
 * paths, known extensions); a missing file is null.
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { checkResourcePath } from '../runtime.js';

/** @typedef {import('../runtime.js').Resources} Resources */

/** The package's own resources folder. */
export const RESOURCES_URL = new URL('../../../resources/', import.meta.url);

/**
 * @param {string|URL} [dir] folder (default: the package's resources/)
 * @returns {Resources}
 */
export function nodeResources(dir = RESOURCES_URL) {
  let base = typeof dir === 'string' ? pathToFileURL(dir) : new URL(dir.href);
  if (!base.pathname.endsWith('/')) {
    base = new URL(base.href + '/');
  }

  /**
   * @param {string} path
   * @returns {Promise<Uint8Array|null>}
   */
  async function read(path) {
    checkResourcePath(path);
    try {
      const buf = await readFile(new URL(path, base));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
    } catch (e) {
      const code = e !== null && typeof e === 'object' && 'code' in e ? /** @type {{ code: unknown }} */ (e).code : '';
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
        return null;
      }
      throw e;
    }
  }

  return {
    bytes: read,
    async text(path) {
      const b = await read(path);
      return b === null ? null : new TextDecoder('utf-8').decode(b);
    },
  };
}
