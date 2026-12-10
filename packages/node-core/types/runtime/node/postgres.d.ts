/**
 * @param {string|Record<string, unknown>} config a postgres:// URL or a pg Pool config
 * @param {PostgresOptions} [opts]
 * @returns {Promise<Database>}
 */
export function postgres(config: string | Record<string, unknown>, opts?: PostgresOptions): Promise<Database>;
export type Database = import("../../store/database.js").Database;
export type Executor = import("../../store/dialects.js").Executor;
export type BoundParam = import("../../store/dialects.js").BoundParam;
export type PostgresOptions = {
    /**
     * table prefix (default "yuzu_")
     */
    prefix?: string | undefined;
    /**
     * pool size (default 10)
     */
    max?: number | undefined;
};
