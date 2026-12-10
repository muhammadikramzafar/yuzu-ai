/**
 * @param {YuzuAppLike} app
 * @param {NextRouteOptions} [opts]
 * @returns {{ GET: RouteHandler, HEAD: RouteHandler, POST: RouteHandler, PUT: RouteHandler, DELETE: RouteHandler, OPTIONS: RouteHandler, PATCH: RouteHandler }}
 */
export function yuzuRoute(app: YuzuAppLike, opts?: NextRouteOptions): {
    GET: RouteHandler;
    HEAD: RouteHandler;
    POST: RouteHandler;
    PUT: RouteHandler;
    DELETE: RouteHandler;
    OPTIONS: RouteHandler;
    PATCH: RouteHandler;
};
/**
 * @typedef {object} NextCronOptions
 * @property {string|undefined} secret CRON_SECRET (Vercel Cron sends `Authorization: Bearer <secret>`)
 * @property {number} [budgetSeconds] default 50
 * @property {boolean} [crawl] default true
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 */
/**
 * A GET handler that runs one scheduled() pass (spec 15) when the bearer token matches.
 * @param {YuzuAppLike} app
 * @param {NextCronOptions} opts
 * @returns {{ GET: RouteHandler }}
 */
export function yuzuCron(app: YuzuAppLike, opts: NextCronOptions): {
    GET: RouteHandler;
};
export type NextCronOptions = {
    /**
     * CRON_SECRET (Vercel Cron sends `Authorization: Bearer <secret>`)
     */
    secret: string | undefined;
    /**
     * default 50
     */
    budgetSeconds?: number | undefined;
    /**
     * default true
     */
    crawl?: boolean | undefined;
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
};
export type YuzuAppLike = import("./common.js").YuzuAppLike;
export type RouteHandler = (request: Request, context?: unknown) => Promise<Response>;
export type NextRouteOptions = {
    /**
     * the client address (required off Vercel)
     */
    ip?: ((request: Request) => string | null | undefined) | undefined;
    /**
     * default: the URL's scheme
     */
    https?: boolean | ((request: Request) => boolean) | undefined;
    /**
     * a country your platform sets (ISO alpha-2)
     */
    country?: ((request: Request) => string | null | undefined) | undefined;
    publicPath?: string | undefined;
    adminPath?: string | undefined;
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
};
