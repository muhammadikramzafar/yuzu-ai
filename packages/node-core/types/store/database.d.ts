/**
 * Throws InvalidArgumentError (PHP's message) unless the prefix is allowed.
 * @param {string} prefix
 * @returns {string}
 */
export function checkPrefix(prefix: string): string;
/**
 * The checked column names of a row for `table` (PHP Database::columns()).
 * @param {string} table
 * @param {Record<string, unknown>} row
 * @returns {string[]}
 */
export function columnsOf(table: string, row: Record<string, unknown>): string[];
/**
 * `{name}` → prefix + name (PHP Database::sql(); only lower-case names and "_" are expanded).
 * @param {string} sql
 * @param {string} prefix
 * @returns {string}
 */
export function expandTables(sql: string, prefix: string): string;
/**
 * `?` → `$1 … $n` for Postgres. Core SQL never has a `?` inside a string literal
 * (sqlHasQuestionInLiteral() checks that in a unit test), so this is a plain scan.
 * @param {string} sql
 * @returns {string}
 */
export function questionToDollar(sql: string): string;
/**
 * True when a `?` appears inside a single-quoted SQL string literal (a review rule: the
 * Postgres rewrite would break it).
 * @param {string} sql
 * @returns {boolean}
 */
export function sqlHasQuestionInLiteral(sql: string): boolean;
/**
 * Checks bound parameters: numbers stay numbers (spec 7.1: never bound as strings), BigInt and
 * non-finite numbers are refused, booleans become 1/0 (PDO binds PHP bools as integers),
 * undefined becomes null. Returns a new array.
 * @param {unknown[]} [params]
 * @returns {(string|number|null|Uint8Array)[]}
 */
export function bindParams(params?: unknown[]): (string | number | null | Uint8Array)[];
/**
 * `LIMIT`/`OFFSET` integers interpolated as PHP does after max(): a non-negative integer text.
 * @param {number} n
 * @returns {string}
 */
export function sqlInt(n: number): string;
/**
 * Database::now(): the stored UTC time "YYYY-MM-DD HH:MM:SS" for a runtime clock.
 * @param {number} nowMs runtime.now()
 * @param {number} [offsetSeconds]
 * @returns {string}
 */
export function dbNow(nowMs: number, offsetSeconds?: number): string;
/**
 * @typedef {object} Lock
 * @property {<T>(fn: () => Promise<T>|T) => Promise<T>} run  runs fn when every earlier holder is done (FIFO)
 * @property {() => boolean} busy
 */
/**
 * A FIFO async lock for one connection (spec 7.1: the SQLite drivers are synchronous under an
 * async interface; transaction() holds the lock until fn settles and every other call waits).
 * @returns {Lock}
 */
export function memoryLock(): Lock;
/** @typedef {'sqlite'|'mysql'|'postgres'|'d1'} Dialect */
/**
 * @typedef {object} RunResult
 * @property {number} changes        rows changed (SQLite changes, MySQL affectedRows with -FOUND_ROWS, pg rowCount, D1 meta.changes)
 * @property {number|null} lastId    new row id of an INSERT, else null
 */
/**
 * @typedef {object} BatchStatement
 * @property {string} sql
 * @property {unknown[]} [params]
 */
/**
 * @typedef {RunResult & { rows: Record<string, unknown>[] }} BatchResult
 */
/**
 * One connection (or pool) with Yuzu's table prefix. Every SQL string uses `{table}` for table
 * names and `?` placeholders; parameters are always bound, never interpolated.
 * @typedef {object} Database
 * @property {Dialect} dialect
 * @property {string} prefix
 * @property {(name: string) => string} table
 * @property {(sql: string) => string} sql            {name} → prefix_name; ? → $n on Postgres
 * @property {(sql: string, params?: unknown[]) => Promise<RunResult>} run
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, unknown>|null>} one
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} all
 * @property {(sql: string, params?: unknown[]) => Promise<unknown>} value   first column of the first row, or null
 * @property {(table: string, row: Record<string, unknown>) => Promise<number>} insert       returns the new id
 * @property {(table: string, row: Record<string, unknown>) => Promise<boolean>} insertIgnore true when a row was added
 * @property {(table: string, row: Record<string, unknown>) => Promise<void>} replace         by primary key
 * @property {<T>(fn: (tx: Database) => Promise<T>) => Promise<T>} transaction   interactive; throws UnsupportedError on D1
 * @property {(stmts: BatchStatement[]) => Promise<BatchResult[]>} batch          atomic, sequential, one connection
 * @property {boolean} interactive                    false on D1
 * @property {() => Promise<void>} close
 */
/** Table prefix rule (PHP: /^[A-Za-z0-9_]{0,32}$/). */
export const PREFIX_PATTERN: RegExp;
/** Table and column name rule (PHP: /^[a-z_]+$/). */
export const NAME_PATTERN: RegExp;
export type Lock = {
    /**
     * runs fn when every earlier holder is done (FIFO)
     */
    run: <T>(fn: () => Promise<T> | T) => Promise<T>;
    busy: () => boolean;
};
export type Dialect = "sqlite" | "mysql" | "postgres" | "d1";
export type RunResult = {
    /**
     * rows changed (SQLite changes, MySQL affectedRows with -FOUND_ROWS, pg rowCount, D1 meta.changes)
     */
    changes: number;
    /**
     * new row id of an INSERT, else null
     */
    lastId: number | null;
};
export type BatchStatement = {
    sql: string;
    params?: unknown[] | undefined;
};
export type BatchResult = RunResult & {
    rows: Record<string, unknown>[];
};
/**
 * One connection (or pool) with Yuzu's table prefix. Every SQL string uses `{table}` for table
 * names and `?` placeholders; parameters are always bound, never interpolated.
 */
export type Database = {
    dialect: Dialect;
    prefix: string;
    table: (name: string) => string;
    /**
     * {name} → prefix_name; ? → $n on Postgres
     */
    sql: (sql: string) => string;
    run: (sql: string, params?: unknown[]) => Promise<RunResult>;
    one: (sql: string, params?: unknown[]) => Promise<Record<string, unknown> | null>;
    all: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
    /**
     * first column of the first row, or null
     */
    value: (sql: string, params?: unknown[]) => Promise<unknown>;
    /**
     * returns the new id
     */
    insert: (table: string, row: Record<string, unknown>) => Promise<number>;
    /**
     * true when a row was added
     */
    insertIgnore: (table: string, row: Record<string, unknown>) => Promise<boolean>;
    /**
     * by primary key
     */
    replace: (table: string, row: Record<string, unknown>) => Promise<void>;
    /**
     * interactive; throws UnsupportedError on D1
     */
    transaction: <T>(fn: (tx: Database) => Promise<T>) => Promise<T>;
    /**
     * atomic, sequential, one connection
     */
    batch: (stmts: BatchStatement[]) => Promise<BatchResult[]>;
    /**
     * false on D1
     */
    interactive: boolean;
    close: () => Promise<void>;
};
