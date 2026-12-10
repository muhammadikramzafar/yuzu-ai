/** @typedef {import('../runtime.js').Resources} Resources */
/**
 * @typedef {{ fetch(input: Request|string, init?: RequestInit): Promise<Response> }} AssetsBinding
 */
/**
 * @param {AssetsBinding|null|undefined} binding env.ASSETS (missing: every file reads as null)
 * @returns {Resources}
 */
export function assetsResources(binding: AssetsBinding | null | undefined): Resources;
export type Resources = import("../runtime.js").Resources;
export type AssetsBinding = {
    fetch(input: Request | string, init?: RequestInit): Promise<Response>;
};
