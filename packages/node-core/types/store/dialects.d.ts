/**
 * The final SQL text for a dialect: `{table}` expanded; on Postgres `LIKE` becomes `ILIKE`
 * (SQLite and MySQL compare case-insensitively, spec 7.2) and `?` becomes `$n`.
 * @param {Dialect} dialect
 * @param {string} sql
 * @param {string} prefix
 * @returns {string}
 */
export function dialectSql(dialect: Dialect, sql: string, prefix: string): string;
/**
 * Removes NUL characters from string parameters (Postgres rejects them, spec 7.2).
 * @param {BoundParam[]} params
 * @returns {BoundParam[]}
 */
export function stripNul(params: BoundParam[]): BoundParam[];
/**
 * INSERT / INSERT IGNORE / REPLACE text for a row (PHP Database::insert(), insertIgnore(),
 * replace(); the Postgres forms of 7.2).
 * @param {Dialect} dialect
 * @param {'insert'|'ignore'|'replace'} kind
 * @param {string} table
 * @param {Record<string, unknown>} row
 * @returns {string}
 */
export function rowSql(dialect: Dialect, kind: "insert" | "ignore" | "replace", table: string, row: Record<string, unknown>): string;
/**
 * The Database interface (spec 7.1) over a driver.
 * @param {DriverSpec} spec
 * @returns {Database}
 */
export function buildDatabase(spec: DriverSpec): Database;
/**
 * True when an error says the object a migration statement creates already exists (a concurrent
 * migration got there first, spec 7.3): SQLite/D1 "duplicate column name" / "already exists",
 * MySQL errno 1050, 1060, 1061, Postgres 42P07, 42701, 42710 (and 23505 on pg_type/pg_class).
 * @param {unknown} e
 * @returns {boolean}
 */
export function isDuplicateObjectError(e: unknown): boolean;
/** @typedef {import('./database.js').Database} Database */
/** @typedef {import('./database.js').Dialect} Dialect */
/** @typedef {import('./database.js').RunResult} RunResult */
/** @typedef {import('./database.js').BatchStatement} BatchStatement */
/** @typedef {import('./database.js').BatchResult} BatchResult */
/** @typedef {string|number|null|Uint8Array} BoundParam */
/**
 * The answer of one statement: rows (empty for statements without a result set), changed rows
 * and the new row id (null when none).
 * @typedef {{ rows: Record<string, unknown>[], changes: number, lastId: number|null }} QueryResult
 */
/**
 * Runs one statement. `sql` is final (tables expanded, `$n` placeholders on Postgres);
 * `params` went through bindParams().
 * @typedef {(sql: string, params: BoundParam[]) => Promise<QueryResult>} Executor
 */
/**
 * @typedef {object} DriverSpec
 * @property {Dialect} dialect
 * @property {string} prefix
 * @property {Executor} exec                      runs outside a transaction (pool / locked connection)
 * @property {<T>(fn: (exec: Executor) => Promise<T>) => Promise<T>} [begin]
 *   opens a transaction on one connection, runs fn with that connection's executor, commits when
 *   fn resolves and rolls back when it throws. Missing = not interactive (D1).
 * @property {(stmts: { sql: string, params: BoundParam[] }[]) => Promise<QueryResult[]>} [batch]
 *   native atomic batch (D1); default: begin() around sequential statements
 * @property {() => Promise<void>} close
 */
/**
 * Primary keys per table (Postgres `INSERT … ON CONFLICT (<pk>) DO UPDATE`, spec 7.2).
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const PRIMARY_KEYS: Readonly<Record<string, readonly string[]>>;
/** Tables with an `id` column (Postgres `insert()` appends `RETURNING id` for these). */
export const ID_TABLES: readonly string[];
/**
 * Per-dialect facts used by Schema and Store.
 * @type {Readonly<Record<Dialect, { insertIgnore: string, replace: string|null, likeOp: string, family: 'sqlite'|'mysql'|'postgres' }>>}
 */
export const DIALECTS: Readonly<Record<Dialect, {
    insertIgnore: string;
    replace: string | null;
    likeOp: string;
    family: "sqlite" | "mysql" | "postgres";
}>>;
export type Database = import("./database.js").Database;
export type Dialect = import("./database.js").Dialect;
export type RunResult = import("./database.js").RunResult;
export type BatchStatement = import("./database.js").BatchStatement;
export type BatchResult = import("./database.js").BatchResult;
export type BoundParam = string | number | null | Uint8Array;
/**
 * The answer of one statement: rows (empty for statements without a result set), changed rows
 * and the new row id (null when none).
 */
export type QueryResult = {
    rows: Record<string, unknown>[];
    changes: number;
    lastId: number | null;
};
/**
 * Runs one statement. `sql` is final (tables expanded, `$n` placeholders on Postgres);
 * `params` went through bindParams().
 */
export type Executor = (sql: string, params: BoundParam[]) => Promise<QueryResult>;
export type DriverSpec = {
    dialect: Dialect;
    prefix: string;
    /**
     * runs outside a transaction (pool / locked connection)
     */
    exec: Executor;
    /**
     * opens a transaction on one connection, runs fn with that connection's executor, commits when
     * fn resolves and rolls back when it throws. Missing = not interactive (D1).
     */
    begin?: (<T>(fn: (exec: Executor) => Promise<T>) => Promise<T>) | undefined;
    /**
     * native atomic batch (D1); default: begin() around sequential statements
     */
    batch?: ((stmts: {
        sql: string;
        params: BoundParam[];
    }[]) => Promise<QueryResult[]>) | undefined;
    close: () => Promise<void>;
};
