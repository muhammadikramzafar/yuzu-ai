/**
 * @param {string|URL} [dir] folder (default: the package's resources/)
 * @returns {Resources}
 */
export function nodeResources(dir?: string | URL): Resources;
/** @typedef {import('../runtime.js').Resources} Resources */
/** The package's own resources folder. */
export const RESOURCES_URL: URL;
export type Resources = import("../runtime.js").Resources;
