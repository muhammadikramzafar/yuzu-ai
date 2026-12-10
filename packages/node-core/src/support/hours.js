// @ts-check
/**
 * Port of Support\Hours (packages/php-core/src/Support/Hours.php; spec/v0.3.md 3.5 and 12.3).
 * Pinned by spec/fixtures/hours.json (test/hours.test.js).
 *
 * Working hours: open now?, today's hours and the next opening, in the business's time zone.
 * Disabled hours mean "always open".
 *
 * Time: every `now` argument is epoch milliseconds (default: the clock given to the constructor,
 * else Date.now()). Local wall time comes from Intl.DateTimeFormat (`timeZone`, `hourCycle: 'h23'`).
 * Opening times are built per calendar day exactly as PHP's DateTimeImmutable::setTime() and
 * modify('+1 day') build them (timelib's do_adjust_timezone(), ported in `ZoneClock.fromWall()`), so
 * DST changes give the same instants as PHP: a wall time in a spring-forward gap moves forward by the
 * gap (02:30 → 03:30 in New York), and an ambiguous wall time in a fall-back hour takes the offset the
 * previous value of the chain had (from a day that started in summer time: the first, DST,
 * occurrence). Two approximations, outside the fixture zones: "is DST" means "offset above the lower
 * of the year's 1 January and 1 July offsets", or below the higher one in the three zones with
 * negative DST (tzdata's own flag isn't available through Intl; checked against PHP 8.2 around every
 * 2026 transition of New York, London, Dublin, Sydney, Lord Howe, Santiago, Havana, Tehran, St John's,
 * Chatham, Casablanca and El Aaiun), and
 * transitions are looked for in the 2 days before an instant (enough for the rules above unless a zone
 * changes offset twice within 2 days).
 *
 * Time zone names: valid names are those of resources/timezones.json (PHP's
 * DateTimeZone::listIdentifiers()), not Intl.supportedValuesOf(). The shared core can't read files
 * synchronously, so the composition root calls `loadZones(runtime.resources)` once and passes the list
 * as the `zones` option. Without a list, a name is valid when Intl.DateTimeFormat accepts it (so
 * `Asia/Calcutta` and lower-case names pass there, where PHP refuses them).
 */

import { isPlainObject, phpIsList, phpTrim } from './php.js';

/** @typedef {'mon'|'tue'|'wed'|'thu'|'fri'|'sat'|'sun'} Day */
/** @typedef {[string, string]} Range "HH:MM" start and end */
/** @typedef {Record<string, Range[]>} Week day => up to 2 ranges, all 7 days */
/**
 * @typedef {object} HoursStatus For GET /config (same keys and order as PHP).
 * @property {boolean} enabled
 * @property {boolean} open_now
 * @property {string} today
 * @property {string|null} next_open DATE_ATOM, e.g. "2026-12-09T09:00:00+04:00"
 * @property {string} timezone
 * @property {{ en: string, ar: string }} closed_note
 */
/**
 * @typedef {object} WeekCheck Result of Hours.validateWeek() (PHP returns the week or null and sets
 *   its by-reference $error and $where).
 * @property {Week|null} week the cleaned week (all 7 days, ranges sorted), or null when invalid
 * @property {string|null} error the message when invalid, else null
 * @property {string} where "<day>" or "<day>.<n>" (the range at fault) or "" (the whole week); as in
 *   PHP it is also set on success, to the last day or range checked
 */
/**
 * @typedef {object} HoursOptions
 * @property {() => number} [now] the clock, epoch milliseconds (runtime.now)
 * @property {Set<string>|string[]} [zones] the valid zone names (loadZones())
 */

const DAYS = /** @type {readonly Day[]} */ (Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']));
const SEARCH_DAYS = 14;
const DAY_NAMES = {
  en: { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' },
  ar: { mon: 'الاثنين', tue: 'الثلاثاء', wed: 'الأربعاء', thu: 'الخميس', fri: 'الجمعة', sat: 'السبت', sun: 'الأحد' },
};
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const DEFAULT_ZONE = 'Asia/Dubai';

// '/^([01]\d|2[0-3]):[0-5]\d$/' and '/^(\d{4})-(\d{2})-(\d{2})$/' (no /u: \d is [0-9]; PCRE's `$`
// without the D flag also matches before a final "\n").
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]\n?$/u;
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})\n?$/u;

// ------------------------------------------------------------------ zone list

/** @type {WeakMap<object, Promise<Set<string>>>} */
const zoneCache = new WeakMap();

/**
 * The valid time zone names: resources/timezones.json (PHP's DateTimeZone::listIdentifiers()),
 * read and parsed once per resources object.
 * @param {import('../runtime/runtime.js').Resources} resources
 * @returns {Promise<Set<string>>}
 */
export function loadZones(resources) {
  let p = zoneCache.get(resources);
  if (p === undefined) {
    p = (async () => {
      const text = await resources.text('timezones.json');
      if (text === null) {
        throw new Error('timezones.json is missing from the resources');
      }
      const list = JSON.parse(text);
      if (!Array.isArray(list) || !list.every((z) => typeof z === 'string')) {
        throw new Error('timezones.json is not a list of names');
      }
      return new Set(/** @type {string[]} */ (list));
    })();
    zoneCache.set(resources, p);
    p.catch(() => zoneCache.delete(resources));
  }
  return p;
}

// ------------------------------------------------------------------ wall clock in a zone

/**
 * A date-time in the zone: the instant plus its local wall-clock fields (what PHP's
 * DateTimeImmutable with a zone id holds).
 * @typedef {object} Local
 * @property {number} ms the instant, epoch milliseconds
 * @property {number} y
 * @property {number} m 1-12
 * @property {number} d
 * @property {number} h
 * @property {number} i
 * @property {number} s
 * @property {number} offset seconds east of UTC
 * @property {boolean} dst
 */

/**
 * Zones whose tzdata marks the lower offset as daylight saving time ("negative DST": Irish winter
 * time, Morocco's Ramadan time), as PHP's time zone database does.
 */
const NEGATIVE_DST = new Set(['Africa/Casablanca', 'Africa/El_Aaiun', 'Europe/Dublin']);

/** @type {Map<string, ZoneClock>} */
const clocks = new Map();

class ZoneClock {
  /** @param {string} zone a name Intl.DateTimeFormat accepts */
  constructor(zone) {
    this.negative = NEGATIVE_DST.has(zone);
    this.fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    /** @type {Map<number, number>} */
    this.offsets = new Map();
    /** @type {Map<number, number>} */
    this.standard = new Map();
  }

  /** @param {string} zone */
  static of(zone) {
    let c = clocks.get(zone);
    if (c === undefined) {
      c = new ZoneClock(zone);
      clocks.set(zone, c);
    }
    return c;
  }

  /**
   * Offset in seconds east of UTC at a Unix second.
   * @param {number} sec
   * @returns {number}
   */
  offset(sec) {
    const cached = this.offsets.get(sec);
    if (cached !== undefined) {
      return cached;
    }
    /** @type {Record<string, number>} */
    const p = {};
    for (const part of this.fmt.formatToParts(sec * 1000)) {
      if (part.type !== 'literal') {
        p[part.type] = Number(part.value);
      }
    }
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
    const off = wall - sec;
    if (this.offsets.size > 4096) {
      this.offsets.clear();
    }
    this.offsets.set(sec, off);
    return off;
  }

  /**
   * timelib_get_time_zone_offset_info(): offset, start of the period containing `sec` (-Infinity
   * when it began more than 2 days earlier) and whether it is summer time.
   * @param {number} sec
   * @returns {{ offset: number, transition: number, dst: boolean }}
   */
  info(sec) {
    const offset = this.offset(sec);
    let lo = sec - 2 * 86400;
    let transition = -Infinity;
    if (this.offset(lo) !== offset) {
      let hi = sec;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (this.offset(mid) === offset) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      transition = hi;
    }
    return { offset, transition, dst: this.isDst(sec, offset) };
  }

  /**
   * @param {number} sec
   * @param {number} offset
   * @returns {boolean}
   */
  isDst(sec, offset) {
    const year = new Date((sec + offset) * 1000).getUTCFullYear();
    let std = this.standard.get(year);
    if (std === undefined) {
      const jan = this.offset(Date.UTC(year, 0, 1) / 1000);
      const jul = this.offset(Date.UTC(year, 6, 1) / 1000);
      std = this.negative ? Math.max(jan, jul) : jan === jul ? Infinity : Math.min(jan, jul);
      this.standard.set(year, std);
    }
    return this.negative ? offset < std : offset > std;
  }

  /**
   * The local date-time of an instant (DateTimeImmutable::setTimezone()).
   * @param {number} ms
   * @returns {Local}
   */
  at(ms) {
    const sec = Math.floor(ms / 1000);
    const offset = this.offset(sec);
    const w = new Date((sec + offset) * 1000);
    return {
      ms,
      y: w.getUTCFullYear(),
      m: w.getUTCMonth() + 1,
      d: w.getUTCDate(),
      h: w.getUTCHours(),
      i: w.getUTCMinutes(),
      s: w.getUTCSeconds(),
      offset,
      dst: this.isDst(sec, offset),
    };
  }

  /**
   * A wall time set on a previous value (setTime(), modify('+1 day')): timelib's
   * do_adjust_timezone() for a zone id, which picks the offset from the wall time and the previous
   * value's DST flag. Fields may overflow (day 32), as timelib normalises them first.
   * @param {Local} prev
   * @param {number} y
   * @param {number} m
   * @param {number} d
   * @param {number} h
   * @param {number} i
   * @param {number} s
   * @returns {Local}
   */
  fromWall(prev, y, m, d, h, i, s) {
    const sse = Date.UTC(y, m - 1, d, h, i, s) / 1000;
    const current = this.info(sse);
    const after = this.info(sse - current.offset);
    let actualOffset = after.offset;
    let actualTransition = after.transition;
    if (current.offset === after.offset) {
      if (current.offset >= 0 && prev.dst && !current.dst) {
        const earlier = this.info(sse - current.offset - 7200);
        if (earlier.offset !== after.offset && sse - earlier.offset < after.transition) {
          actualOffset = earlier.offset;
          actualTransition = earlier.transition;
        }
      } else if (current.offset <= 0 && current.dst && !prev.dst) {
        const later = this.info(sse - current.offset + 7200);
        if (later.offset !== after.offset && sse - later.offset >= later.transition) {
          actualOffset = later.offset;
          actualTransition = later.transition;
        }
      }
    }
    const inTransition =
      actualTransition !== -Infinity &&
      sse - actualOffset >= actualTransition + (current.offset - actualOffset) &&
      sse - actualOffset < actualTransition;
    const adjustment = current.offset !== actualOffset && !inTransition ? -actualOffset : -current.offset;
    return this.at((sse + adjustment) * 1000);
  }
}

/** @param {Local} t */
const dateKey = (t) => `${String(t.y).padStart(4, '0')}-${pad(t.m)}-${pad(t.d)}`;
/** @param {number} n */
const pad = (n) => String(n).padStart(2, '0');
/** @param {Local} t @returns {Day} format('N') */
const dayOf = (t) => DAYS[(new Date(Date.UTC(t.y, t.m - 1, t.d)).getUTCDay() + 6) % 7];
/** @param {Local} t @returns {string} DATE_ATOM */
function atom(t) {
  const off = Math.abs(t.offset);
  const sign = t.offset < 0 ? '-' : '+';
  return `${dateKey(t)}T${pad(t.h)}:${pad(t.i)}:${pad(t.s)}${sign}${pad(Math.floor(off / 3600))}:${pad(Math.floor((off % 3600) / 60))}`;
}

/**
 * @param {string} tz
 * @returns {boolean} whether Intl.DateTimeFormat accepts the name
 */
function intlAccepts(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The values of a PHP array decoded from JSON: an array's items, a plain object's values; null when
 * the value isn't an array in PHP.
 * @param {unknown} x
 * @returns {unknown[]|null}
 */
function phpValues(x) {
  if (Array.isArray(x)) {
    return x;
  }
  if (x instanceof Map) {
    return [...x.values()];
  }
  return isPlainObject(x) ? Object.values(/** @type {object} */ (x)) : null;
}

/**
 * @param {unknown} x
 * @returns {boolean} PHP's `$x === []` for a decoded value
 */
function isEmptyArray(x) {
  const v = phpValues(x);
  return v !== null && v.length === 0;
}

/**
 * $r[$k] of a decoded PHP array (null when missing).
 * @param {unknown} x
 * @param {string} k
 * @returns {unknown}
 */
function item(x, k) {
  if (x instanceof Map) {
    return x.get(k) ?? x.get(Number(k)) ?? null;
  }
  if (Array.isArray(x) || isPlainObject(x)) {
    return Object.hasOwn(/** @type {object} */ (x), k) ? /** @type {Record<string, unknown>} */ (x)[k] ?? null : null;
  }
  return null;
}

/** @param {unknown} t @returns {t is string} */
const validTime = (t) => typeof t === 'string' && TIME.test(t);

/** @param {Range[]} ranges */
const label = (ranges) => ranges.map((r) => r[0] + '–' + r[1]).join(', ');

// ------------------------------------------------------------------ Hours

export class Hours {
  static DAYS = DAYS;

  /** @type {boolean} */
  #enabled;
  /** @type {string} */
  #zone;
  /** @type {ZoneClock} */
  #clock;
  /** @type {Week} */
  #week;
  /** @type {Set<string>} */
  #closed;
  /** @type {{ en: string, ar: string }} */
  #note;
  /** @type {() => number} */
  #now;

  /**
   * @param {Record<string, unknown>} config the "hours" settings group
   * @param {HoursOptions} [options]
   */
  constructor(config, options = {}) {
    this.#now = options.now ?? (() => Date.now());
    const zones = options.zones === undefined ? undefined : options.zones instanceof Set ? options.zones : new Set(options.zones);
    this.#enabled = config.enabled === true;
    const tz = typeof config.timezone === 'string' ? config.timezone : DEFAULT_ZONE;
    this.#zone = Hours.validZone(tz, zones) && intlAccepts(tz) ? tz : DEFAULT_ZONE;
    this.#clock = ZoneClock.of(this.#zone);
    this.#week = Hours.normaliseWeek(config.week ?? []);
    this.#closed = new Set();
    const dates = config.closed_dates ?? [];
    for (const d of phpValues(dates) ?? [dates]) {
      if (typeof d === 'string' && Hours.validDate(d)) {
        this.#closed.add(d);
      }
    }
    const note = config.closed_note;
    const en = item(note, 'en');
    const ar = item(note, 'ar');
    this.#note = { en: typeof en === 'string' ? en : '', ar: typeof ar === 'string' ? ar : '' };
  }

  /** @returns {boolean} */
  enabled() {
    return this.#enabled;
  }

  /** @returns {string} */
  timezone() {
    return this.#zone;
  }

  /**
   * @param {number} [now] epoch ms
   * @returns {boolean}
   */
  openNow(now) {
    if (!this.#enabled) {
      return true;
    }
    const t = this.#local(now);
    for (const [start, end] of this.#ranges(t)) {
      if (t.ms >= start.ms && t.ms < end.ms) {
        return true;
      }
    }
    return false;
  }

  /**
   * Today's hours as "09:00–18:00" or "09:00–13:00, 16:00–20:00"; "" when closed today (or hours are off).
   * @param {number} [now] epoch ms
   * @returns {string}
   */
  today(now) {
    if (!this.#enabled) {
      return '';
    }
    const t = this.#local(now);
    if (this.#closed.has(dateKey(t))) {
      return '';
    }
    return label(this.#week[dayOf(t)]);
  }

  /**
   * Start of the next opening after `now`, within 14 days, as DATE_ATOM
   * ("2026-12-13T09:00:00+04:00"); null when open now, off, or never.
   * @param {number} [now] epoch ms
   * @returns {string|null}
   */
  nextOpen(now) {
    const next = this.#nextOpen(now ?? this.#now());
    return next === null ? null : atom(next);
  }

  /**
   * For GET /config.
   * @param {number} [now] epoch ms
   * @returns {HoursStatus}
   */
  status(now) {
    const ms = now ?? this.#now();
    const next = this.#nextOpen(ms);
    return {
      enabled: this.#enabled,
      open_now: this.openNow(ms),
      today: this.today(ms),
      next_open: next === null ? null : atom(next),
      timezone: this.#zone,
      closed_note: { ...this.#note },
    };
  }

  /**
   * "Sun 9:00" (or "Sun 20 Dec 9:00" a week or more ahead), in the visitor's language.
   * @param {string} lang
   * @param {number} [now] epoch ms
   * @returns {string|null}
   */
  nextOpenLabel(lang, now) {
    const ms = now ?? this.#now();
    const next = this.#nextOpen(ms);
    if (next === null) {
      return null;
    }
    const l = lang === 'ar' ? 'ar' : 'en';
    const name = DAY_NAMES[l][dayOf(next)];
    const t = this.#local(ms);
    const a = this.#clock.fromWall(t, t.y, t.m, t.d, 0, 0, 0);
    const b = this.#clock.fromWall(next, next.y, next.m, next.d, 0, 0, 0);
    // DateInterval::$days between the two local midnights (wall-clock difference)
    const wall = (/** @type {Local} */ x) => Date.UTC(x.y, x.m - 1, x.d, x.h, x.i, x.s);
    const soon = Math.floor(Math.abs(wall(b) - wall(a)) / 86400000) < 7;
    const date = soon ? '' : ' ' + next.d + ' ' + (l === 'ar' ? MONTHS_AR[next.m - 1] : MONTHS_EN[next.m - 1]);
    return name + date + ' ' + next.h + ':' + pad(next.i);
  }

  /**
   * One line for the system prompt; "" when hours are off.
   * @param {number} [now] epoch ms
   * @returns {string}
   */
  promptLine(now) {
    if (!this.#enabled) {
      return '';
    }
    const ms = now ?? this.#now();
    const t = this.#local(ms);
    /** @type {string[]} */
    const parts = [];
    /** @type {Day[]} */
    let run = [];
    const flush = () => {
      if (run.length === 0) {
        return;
      }
      const l = label(this.#week[run[0]]);
      const days =
        run.length > 2
          ? DAY_NAMES.en[run[0]] + '–' + DAY_NAMES.en[run[run.length - 1]]
          : run.map((d) => DAY_NAMES.en[d]).join(', ');
      parts.push(days + ' ' + (l !== '' ? l : 'closed'));
      run = [];
    };
    for (const d of DAYS) {
      if (run.length > 0 && JSON.stringify(this.#week[run[0]]) !== JSON.stringify(this.#week[d])) {
        flush();
      }
      run.push(d);
    }
    flush();

    let line = 'Opening hours (' + this.#zone + ' time): ' + parts.join('; ') + '.';
    const today = dateKey(t);
    const upcoming = [...this.#closed].filter((d) => d >= today).sort();
    if (upcoming.length > 0) {
      line += ' Also closed on ' + upcoming.slice(0, 10).join(', ') + '.';
    }
    if (this.openNow(ms)) {
      line += ' Right now: open.';
    } else {
      const next = this.#nextOpen(ms);
      line +=
        ' Right now: closed' +
        (next !== null ? ', opens ' + DAY_NAMES.en[dayOf(next)] + ' ' + next.d + ' ' + MONTHS_EN[next.m - 1] + ' ' + next.h + ':' + pad(next.i) : '') +
        '.';
    }
    const n = phpTrim(this.#note.en);
    return n !== '' ? line + ' ' + n : line;
  }

  // ------------------------------------------------------------------ validation helpers

  /**
   * Whether PHP accepts the zone name: membership in `zones` (resources/timezones.json, see
   * loadZones()); without a list, whether Intl.DateTimeFormat accepts it.
   * @param {string} tz
   * @param {Set<string>|string[]} [zones]
   * @returns {boolean}
   */
  static validZone(tz, zones) {
    if (typeof tz !== 'string') {
      return false;
    }
    if (zones !== undefined) {
      return zones instanceof Set ? zones.has(tz) : zones.includes(tz);
    }
    return intlAccepts(tz);
  }

  /**
   * A YYYY-MM-DD calendar date (checkdate()).
   * @param {string} d
   * @returns {boolean}
   */
  static validDate(d) {
    const m = typeof d === 'string' ? DATE.exec(d) : null;
    if (m === null) {
      return false;
    }
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const day = Number(m[3]);
    if (y < 1 || mo < 1 || mo > 12 || day < 1) {
      return false;
    }
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  }

  /**
   * Checks a week from the admin: day => up to 2 [start, end] ranges, HH:MM, start < end, not
   * overlapping. Missing days are closed. A plain object's keys are visited in JavaScript's order
   * (integer-like keys first), PHP's in insertion order: only which error a week with several faults
   * reports can differ.
   * @param {unknown} week
   * @returns {WeekCheck}
   */
  static validateWeek(week) {
    let where = '';
    const fail = (/** @type {string} */ error) => ({ week: null, error, where });
    if (phpValues(week) === null || (!isEmptyArray(week) && phpIsList(week))) {
      return fail('Enter the hours for each day.');
    }
    /** @type {[unknown, unknown][]} */
    const entries =
      week instanceof Map ? [...week.entries()] : Array.isArray(week) ? [] : Object.entries(/** @type {object} */ (week));
    /** @type {Partial<Record<Day, Range[]>>} */
    const out = {};
    for (const [day, ranges] of entries) {
      where = String(day);
      if (typeof day !== 'string' || !DAYS.includes(/** @type {Day} */ (day))) {
        return fail('Unknown day: use mon to sun.');
      }
      const list = phpValues(ranges);
      if (list === null || (list.length > 0 && !phpIsList(ranges)) || list.length > 2) {
        return fail('Each day has at most 2 time ranges.');
      }
      /** @type {Range[]} */
      const clean = [];
      for (let n = 0; n < list.length; n++) {
        const r = list[n];
        where = day + '.' + n;
        const pair = phpValues(r);
        if (pair === null || pair.length !== 2 || !phpIsList(r) || !validTime(pair[0]) || !validTime(pair[1])) {
          return fail('Times look like 09:00 (24-hour clock).');
        }
        const [from, to] = /** @type {[string, string]} */ (pair);
        if (from >= to) {
          return fail('Each range must end after it starts, on the same day.');
        }
        clean.push([from, to]);
      }
      clean.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      if (clean.length === 2 && clean[1][0] < clean[0][1]) {
        where = day + '.1';
        return fail('The two ranges of a day must not overlap.');
      }
      out[/** @type {Day} */ (day)] = clean;
    }
    /** @type {Week} */
    const full = {};
    for (const d of DAYS) {
      full[d] = out[d] ?? [];
    }
    return { week: full, error: null, where };
  }

  /**
   * A stored week made safe for use: valid ranges only, all 7 days.
   * @param {unknown} week
   * @returns {Week}
   */
  static normaliseWeek(week) {
    /** @type {Week} */
    const out = {};
    const isArray = phpValues(week) !== null;
    for (const d of DAYS) {
      out[d] = [];
      const ranges = isArray ? phpValues(item(week, d)) ?? [] : [];
      for (const r of ranges) {
        const a = item(r, '0');
        const b = item(r, '1');
        if (phpValues(r) !== null && a !== null && b !== null && validTime(a) && validTime(b) && a < b && out[d].length < 2) {
          out[d].push([a, b]);
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ internals

  /**
   * @param {number} [now]
   * @returns {Local}
   */
  #local(now) {
    return this.#clock.at(now ?? this.#now());
  }

  /**
   * @param {number} now
   * @returns {Local|null}
   */
  #nextOpen(now) {
    if (!this.#enabled || this.openNow(now)) {
      return null;
    }
    const t = this.#local(now);
    let day = this.#clock.fromWall(t, t.y, t.m, t.d, 0, 0, 0);
    for (let i = 0; i <= SEARCH_DAYS; i++) {
      for (const [start] of this.#ranges(day)) {
        if (start.ms > t.ms) {
          return start;
        }
      }
      const next = this.#clock.fromWall(day, day.y, day.m, day.d + 1, day.h, day.i, day.s);
      day = this.#clock.fromWall(next, next.y, next.m, next.d, 0, 0, 0);
    }
    return null;
  }

  /**
   * Opening ranges of `day`'s calendar date as local date-times.
   * @param {Local} day
   * @returns {[Local, Local][]}
   */
  #ranges(day) {
    if (this.#closed.has(dateKey(day))) {
      return [];
    }
    /** @type {[Local, Local][]} */
    const out = [];
    for (const [from, to] of this.#week[dayOf(day)]) {
      const [fh, fm] = from.split(':').map((x) => parseInt(x, 10));
      const [th, tm] = to.split(':').map((x) => parseInt(x, 10));
      out.push([this.#clock.fromWall(day, day.y, day.m, day.d, fh, fm, 0), this.#clock.fromWall(day, day.y, day.m, day.d, th, tm, 0)]);
    }
    return out;
  }
}
