/**
 * The valid time zone names: resources/timezones.json (PHP's DateTimeZone::listIdentifiers()),
 * read and parsed once per resources object.
 * @param {import('../runtime/runtime.js').Resources} resources
 * @returns {Promise<Set<string>>}
 */
export function loadZones(resources: import("../runtime/runtime.js").Resources): Promise<Set<string>>;
export class Hours {
    static DAYS: readonly Day[];
    /**
     * Whether PHP accepts the zone name: membership in `zones` (resources/timezones.json, see
     * loadZones()); without a list, whether Intl.DateTimeFormat accepts it.
     * @param {string} tz
     * @param {Set<string>|string[]} [zones]
     * @returns {boolean}
     */
    static validZone(tz: string, zones?: Set<string> | string[]): boolean;
    /**
     * A YYYY-MM-DD calendar date (checkdate()).
     * @param {string} d
     * @returns {boolean}
     */
    static validDate(d: string): boolean;
    /**
     * Checks a week from the admin: day => up to 2 [start, end] ranges, HH:MM, start < end, not
     * overlapping. Missing days are closed. A plain object's keys are visited in JavaScript's order
     * (integer-like keys first), PHP's in insertion order: only which error a week with several faults
     * reports can differ.
     * @param {unknown} week
     * @returns {WeekCheck}
     */
    static validateWeek(week: unknown): WeekCheck;
    /**
     * A stored week made safe for use: valid ranges only, all 7 days.
     * @param {unknown} week
     * @returns {Week}
     */
    static normaliseWeek(week: unknown): Week;
    /**
     * @param {Record<string, unknown>} config the "hours" settings group
     * @param {HoursOptions} [options]
     */
    constructor(config: Record<string, unknown>, options?: HoursOptions);
    /** @returns {boolean} */
    enabled(): boolean;
    /** @returns {string} */
    timezone(): string;
    /**
     * @param {number} [now] epoch ms
     * @returns {boolean}
     */
    openNow(now?: number): boolean;
    /**
     * Today's hours as "09:00–18:00" or "09:00–13:00, 16:00–20:00"; "" when closed today (or hours are off).
     * @param {number} [now] epoch ms
     * @returns {string}
     */
    today(now?: number): string;
    /**
     * Start of the next opening after `now`, within 14 days, as DATE_ATOM
     * ("2026-12-13T09:00:00+04:00"); null when open now, off, or never.
     * @param {number} [now] epoch ms
     * @returns {string|null}
     */
    nextOpen(now?: number): string | null;
    /**
     * For GET /config.
     * @param {number} [now] epoch ms
     * @returns {HoursStatus}
     */
    status(now?: number): HoursStatus;
    /**
     * "Sun 9:00" (or "Sun 20 Dec 9:00" a week or more ahead), in the visitor's language.
     * @param {string} lang
     * @param {number} [now] epoch ms
     * @returns {string|null}
     */
    nextOpenLabel(lang: string, now?: number): string | null;
    /**
     * One line for the system prompt; "" when hours are off.
     * @param {number} [now] epoch ms
     * @returns {string}
     */
    promptLine(now?: number): string;
    #private;
}
export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
/**
 * "HH:MM" start and end
 */
export type Range = [string, string];
/**
 * day => up to 2 ranges, all 7 days
 */
export type Week = Record<string, Range[]>;
/**
 * For GET /config (same keys and order as PHP).
 */
export type HoursStatus = {
    enabled: boolean;
    open_now: boolean;
    today: string;
    /**
     * DATE_ATOM, e.g. "2026-12-09T09:00:00+04:00"
     */
    next_open: string | null;
    timezone: string;
    closed_note: {
        en: string;
        ar: string;
    };
};
/**
 * Result of Hours.validateWeek() (PHP returns the week or null and sets
 *   its by-reference $error and $where).
 */
export type WeekCheck = {
    /**
     * the cleaned week (all 7 days, ranges sorted), or null when invalid
     */
    week: Week | null;
    /**
     * the message when invalid, else null
     */
    error: string | null;
    /**
     * "<day>" or "<day>.<n>" (the range at fault) or "" (the whole week); as in
     * PHP it is also set on success, to the last day or range checked
     */
    where: string;
};
export type HoursOptions = {
    /**
     * the clock, epoch milliseconds (runtime.now)
     */
    now?: (() => number) | undefined;
    /**
     * the valid zone names (loadZones())
     */
    zones?: string[] | Set<string> | undefined;
};
/**
 * A date-time in the zone: the instant plus its local wall-clock fields (what PHP's
 * DateTimeImmutable with a zone id holds).
 */
export type Local = {
    /**
     * the instant, epoch milliseconds
     */
    ms: number;
    y: number;
    /**
     * 1-12
     */
    m: number;
    d: number;
    h: number;
    i: number;
    s: number;
    /**
     * seconds east of UTC
     */
    offset: number;
    dst: boolean;
};
