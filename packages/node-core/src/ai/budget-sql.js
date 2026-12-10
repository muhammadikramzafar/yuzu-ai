// @ts-check
/**
 * The two budget write paths (spec/v0.3.md 7.5), with the same results:
 *
 * - interactive (SQLite, MySQL, Postgres): a port of PHP's transaction (Budget::take(),
 *   Budget::settleHold()); the conditional UPDATE is serialised by SQLite's write lock (BEGIN
 *   IMMEDIATE), InnoDB's row lock or Postgres' row lock with re-check;
 * - batch (D1): one atomic batch() per operation, each step guarded by `changes()` of the previous
 *   statement.
 *
 * Every number is bound as a number (v0.2 P3 notes).
 */

/** @typedef {import('../store/database.js').Database} Database */

/**
 * @typedef {object} TakeInput
 * @property {string} month    YYYY-MM
 * @property {string} slot     provider:model (≤ 170 characters)
 * @property {number} micros   the hold (≥ 1)
 * @property {number} budget   budget in micro-dollars
 * @property {string} now      "YYYY-MM-DD HH:MM:SS"
 * @property {number} unix     Unix seconds
 *
 * @typedef {object} TakeResult
 * @property {number|null} holdId   the new {ai_holds} id, or null when refused
 * @property {boolean} stoppedNow   this reservation stopped the month
 * @property {boolean} wasStopped   refused, and the month was already stopped
 */

/**
 * @typedef {object} SettleInput
 * @property {number} id
 * @property {string} month
 * @property {number} hold       the hold's micros
 * @property {number} cost       booked cost (≥ 0)
 * @property {string} provider
 * @property {string} model
 * @property {number} input      reported input tokens (0 when unknown)
 * @property {number} output
 * @property {boolean} estimated
 * @property {string} now
 */

/** How long a month's stop marker is kept in {state} (40 days). */
const STOP_MARK_SECONDS = 40 * 86400;

/**
 * Reserves `micros` if it fits; otherwise stops the month (once).
 * @param {Database} db
 * @param {TakeInput} t
 * @returns {Promise<TakeResult>}
 */
export function take(db, t) {
  return db.interactive ? retryDeadlock(() => takeInteractive(db, t)) : takeBatch(db, t);
}

/**
 * Releases a hold and books its cost. False when the hold was already settled or swept.
 * @param {Database} db
 * @param {SettleInput} s
 * @returns {Promise<boolean>}
 */
export function settleHold(db, s) {
  return db.interactive ? retryDeadlock(() => settleInteractive(db, s)) : settleBatch(db, s);
}

/**
 * True for errors after which the database rolled the whole transaction back and running it
 * again is safe: MySQL/MariaDB deadlock (1213) and lock wait timeout (1205), Postgres deadlock
 * (40P01) and serialization failure (40001).
 * @param {unknown} e
 * @returns {boolean}
 */
export function isRetryableTxError(e) {
  if (e === null || typeof e !== 'object') {
    return false;
  }
  const err = /** @type {{ errno?: unknown, code?: unknown }} */ (e);
  return err.errno === 1213 || err.errno === 1205 || err.code === '40P01' || err.code === '40001';
}

/**
 * Runs a budget transaction again (up to 5 times, short random back-off) when the database
 * chose it as a deadlock victim. InnoDB deadlocks here because INSERT IGNORE on an existing month
 * row takes a shared lock that the following UPDATE must upgrade; PHP fails closed instead (no
 * hold). Retrying never lets a reservation through that the conditional UPDATE would refuse.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function retryDeadlock(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 5 || !isRetryableTxError(e)) {
        throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, 2 + Math.floor(Math.random() * 10 * attempt)));
    }
  }
}

/**
 * @param {Database} db
 * @param {TakeInput} t
 * @returns {Promise<TakeResult>}
 */
function takeInteractive(db, t) {
  return db.transaction(async (tx) => {
    // PHP runs INSERT IGNORE first, then the UPDATE. On InnoDB the INSERT IGNORE of an existing
    // row takes a shared lock that the UPDATE must then upgrade, so concurrent reservations
    // deadlock each other. Here the UPDATE (exclusive lock) comes first and the month row is
    // created only when it is missing: the same results, without the upgrade.
    const reserve = async () => (await tx.run(
      `UPDATE {ai_budget} SET reserved_micros = reserved_micros + ?, updated_at = ?
                 WHERE month = ? AND stopped_at IS NULL AND spent_micros + reserved_micros + ? <= ?`,
      [t.micros, t.now, t.month, t.micros, t.budget],
    )).changes === 1;
    let taken = await reserve();
    if (!taken) {
      // Retry even when the insert was ignored, as PHP does: another connection may have created
      // the row between our UPDATE and the INSERT (on Postgres the INSERT waits, then does nothing).
      await tx.insertIgnore('ai_budget', { month: t.month, spent_micros: 0, reserved_micros: 0, updated_at: t.now });
      taken = await reserve();
    }
    if (taken) {
      const id = await tx.insert('ai_holds', { month: t.month, slot: t.slot, micros: t.micros, created_at: t.unix });
      return { holdId: id, stoppedNow: false, wasStopped: false };
    }
    const stopped = (await tx.run(
      'UPDATE {ai_budget} SET stopped_at = ?, updated_at = ? WHERE month = ? AND stopped_at IS NULL',
      [t.now, t.now, t.month],
    )).changes === 1;
    if (stopped) {
      // Remember the budget this month was stopped at, so a raise in host config reopens it.
      await tx.replace('state', { name: 'budget:stopped:' + t.month, value: String(t.budget), expires_at: t.unix + STOP_MARK_SECONDS });
    }
    return { holdId: null, stoppedNow: stopped, wasStopped: !stopped };
  });
}

/**
 * @param {Database} db
 * @param {TakeInput} t
 * @returns {Promise<TakeResult>}
 */
async function takeBatch(db, t) {
  const r = await db.batch([
    {
      sql: 'INSERT OR IGNORE INTO {ai_budget} (month, spent_micros, reserved_micros, updated_at) VALUES (?, 0, 0, ?)',
      params: [t.month, t.now],
    },
    {
      sql: `UPDATE {ai_budget} SET reserved_micros = reserved_micros + ?, updated_at = ?
 WHERE month = ? AND stopped_at IS NULL AND spent_micros + reserved_micros + ? <= ?`,
      params: [t.micros, t.now, t.month, t.micros, t.budget],
    },
    {
      sql: 'INSERT INTO {ai_holds} (month, slot, micros, created_at) SELECT ?, ?, ?, ? WHERE changes() = 1 RETURNING id',
      params: [t.month, t.slot, t.micros, t.unix],
    },
    {
      sql: 'UPDATE {ai_budget} SET stopped_at = ?, updated_at = ? WHERE month = ? AND stopped_at IS NULL AND changes() = 0',
      params: [t.now, t.now, t.month],
    },
    {
      sql: 'INSERT OR REPLACE INTO {state} (name, value, expires_at) SELECT ?, ?, ? WHERE changes() = 1',
      params: ['budget:stopped:' + t.month, String(t.budget), t.unix + STOP_MARK_SECONDS],
    },
  ]);
  const row = r[2]?.rows[0];
  if (row !== undefined && row.id !== null && row.id !== undefined) {
    return { holdId: Number(row.id), stoppedNow: false, wasStopped: false };
  }
  const stopped = r[3]?.changes === 1;
  return { holdId: null, stoppedNow: stopped, wasStopped: !stopped };
}

/**
 * @param {Database} db
 * @param {SettleInput} s
 * @returns {Promise<boolean>}
 */
function settleInteractive(db, s) {
  return db.transaction(async (tx) => {
    if ((await tx.run('DELETE FROM {ai_holds} WHERE id = ?', [s.id])).changes !== 1) {
      return false;
    }
    await tx.run(
      `UPDATE {ai_budget} SET spent_micros = spent_micros + ?,
                    reserved_micros = CASE WHEN reserved_micros >= ? THEN reserved_micros - ? ELSE 0 END,
                    updated_at = ? WHERE month = ?`,
      [s.cost, s.hold, s.hold, s.now, s.month],
    );
    // As in takeInteractive(): UPDATE first, the row is created only when missing (PHP inserts
    // first; on InnoDB that shared lock deadlocks concurrent settles of the same model).
    const book = async () => (await tx.run(
      `UPDATE {ai_costs} SET calls = calls + 1, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
                    cost_micros = cost_micros + ?, estimated_calls = estimated_calls + ?
                 WHERE month = ? AND provider = ? AND model = ?`,
      [s.input, s.output, s.cost, s.estimated ? 1 : 0, s.month, s.provider, s.model],
    )).changes;
    if ((await book()) === 0) {
      await tx.insertIgnore('ai_costs', { month: s.month, provider: s.provider, model: s.model });
      await book();
    }
    return true;
  });
}

/**
 * @param {Database} db
 * @param {SettleInput} s
 * @returns {Promise<boolean>}
 */
async function settleBatch(db, s) {
  const r = await db.batch([
    { sql: 'DELETE FROM {ai_holds} WHERE id = ?', params: [s.id] },
    {
      sql: `UPDATE {ai_budget} SET spent_micros = spent_micros + ?,
       reserved_micros = CASE WHEN reserved_micros >= ? THEN reserved_micros - ? ELSE 0 END,
       updated_at = ? WHERE month = ? AND changes() = 1`,
      params: [s.cost, s.hold, s.hold, s.now, s.month],
    },
    {
      sql: `INSERT INTO {ai_costs} (month, provider, model, calls, input_tokens, output_tokens, cost_micros, estimated_calls)
  SELECT ?, ?, ?, 1, ?, ?, ?, ? WHERE changes() = 1
  ON CONFLICT (month, provider, model) DO UPDATE SET calls = calls + 1,
    input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
    cost_micros = cost_micros + excluded.cost_micros, estimated_calls = estimated_calls + excluded.estimated_calls`,
      params: [s.month, s.provider, s.model, s.input, s.output, s.cost, s.estimated ? 1 : 0],
    },
  ]);
  return r[0]?.changes === 1;
}
