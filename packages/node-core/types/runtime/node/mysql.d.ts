/** @typedef {import('../../store/database.js').Database} Database */
/** @typedef {import('../../store/dialects.js').Executor} Executor */
/** @typedef {import('../../store/dialects.js').BoundParam} BoundParam */
/**
 * @typedef {object} MysqlConfig
 * @property {string} [host]
 * @property {number|string} [port]
 * @property {string} database
 * @property {string} [user]
 * @property {string} [username]   PHP's name for user
 * @property {string} [password]
 * @property {string} [socketPath]
 */
/**
 * @typedef {object} MysqlOptions
 * @property {string} [prefix]          table prefix (default "yuzu_")
 * @property {number} [connectionLimit] pool size (default 10)
 */
/**
 * Parses `mysql://user:pass@host:port/db` or PHP's `host=…;port=…;database=…;username=…;password=…`.
 * @param {string|MysqlConfig} config
 * @returns {MysqlConfig}
 */
export function mysqlConfig(config: string | MysqlConfig): MysqlConfig;
/**
 * Connects a pool (lazily: the first query opens a connection).
 * @param {string|MysqlConfig} config
 * @param {MysqlOptions} [opts]
 * @returns {Promise<Database>}
 */
export function mysql(config: string | MysqlConfig, opts?: MysqlOptions): Promise<Database>;
export type Database = import("../../store/database.js").Database;
export type Executor = import("../../store/dialects.js").Executor;
export type BoundParam = import("../../store/dialects.js").BoundParam;
export type MysqlConfig = {
    host?: string | undefined;
    port?: string | number | undefined;
    database: string;
    user?: string | undefined;
    /**
     * PHP's name for user
     */
    username?: string | undefined;
    password?: string | undefined;
    socketPath?: string | undefined;
};
export type MysqlOptions = {
    /**
     * table prefix (default "yuzu_")
     */
    prefix?: string | undefined;
    /**
     * pool size (default 10)
     */
    connectionLimit?: number | undefined;
};
