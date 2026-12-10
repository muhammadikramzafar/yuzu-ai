/**
 * @param {Shared} shared
 * @param {() => Promise<Yuzu>} scope
 * @param {ScheduledOptions} opts
 * @param {() => Promise<void>} install
 * @returns {Promise<Record<string, unknown>>}
 */
export function scheduled(shared: Shared, scope: () => Promise<Yuzu>, opts: ScheduledOptions, install: () => Promise<void>): Promise<Record<string, unknown>>;
/** @typedef {import('./yuzu.js').Shared} Shared */
/** @typedef {import('./yuzu.js').Yuzu} Yuzu */
/**
 * @typedef {object} ScheduledOptions
 * @property {number} [budgetSeconds]  crawl time (default 50)
 * @property {boolean} [crawl]         default true
 * @property {boolean} [cleanup]       default true (the Worker's 5-minute trigger passes false)
 * @property {number} [recrawlDays]    default config.cron.recrawl_days, else 7
 */
export const LOCK: "scheduled_lock";
export const LOCK_SECONDS: 300;
export type Shared = import("./yuzu.js").Shared;
export type Yuzu = import("./yuzu.js").Yuzu;
export type ScheduledOptions = {
    /**
     * crawl time (default 50)
     */
    budgetSeconds?: number | undefined;
    /**
     * default true
     */
    crawl?: boolean | undefined;
    /**
     * default true (the Worker's 5-minute trigger passes false)
     */
    cleanup?: boolean | undefined;
    /**
     * default config.cron.recrawl_days, else 7
     */
    recrawlDays?: number | undefined;
};
