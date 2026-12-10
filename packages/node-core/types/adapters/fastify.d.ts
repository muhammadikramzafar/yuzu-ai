/**
 * The plugin. `fastify` and the request/reply objects are read structurally.
 * @param {any} fastify
 * @param {FastifyPluginOptions} opts
 * @returns {Promise<void>}
 */
export function yuzuFastify(fastify: any, opts: FastifyPluginOptions): Promise<void>;
export type YuzuAppLike = import("./common.js").YuzuAppLike;
export type FastifyPluginOptions = {
    /**
     * the app createYuzu() returns
     */
    yuzu: YuzuAppLike;
    /**
     * default yuzu.publicPath, else '/yuzu/'
     */
    publicPath?: string | undefined;
    /**
     * default yuzu.adminPath, else '/yuzu-admin/'
     */
    adminPath?: string | undefined;
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
    /**
     * run yuzu.install() once before the first request (default true)
     */
    install?: boolean | undefined;
};
