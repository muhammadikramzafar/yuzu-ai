/**
 * Opens a SQLite file (or ':memory:'), creating its folder (0750) as PHP does. The folder should
 * not be web-accessible.
 * @param {string} file
 * @param {SqliteOptions} [opts]
 * @returns {Promise<Database & { file: string }>}
 */
export function sqlite(file: string, opts?: SqliteOptions): Promise<Database & {
    file: string;
}>;
export type Database = import("../../store/database.js").Database;
export type Executor = import("../../store/dialects.js").Executor;
export type QueryResult = import("../../store/dialects.js").QueryResult;
export type BoundParam = import("../../store/dialects.js").BoundParam;
export type SqliteOptions = {
    /**
     * table prefix (default "yuzu_")
     */
    prefix?: string | undefined;
    /**
     * default node:sqlite
     */
    driver?: "node:sqlite" | "better-sqlite3" | undefined;
    /**
     * how long a busy statement is retried (default 5000)
     */
    busyTimeoutMs?: number | undefined;
};
/**
 * The small synchronous surface both libraries share.
 */
export type SyncStatement = {
    run: (...p: any[]) => {
        changes: number | bigint;
        lastInsertRowid: number | bigint;
    };
    all: (...p: any[]) => any[];
    /**
     * better-sqlite3 only
     */
    reader?: boolean | undefined;
};
/**
 * The small synchronous surface both libraries share.
 */
export type SyncConnection = {
    prepare: (sql: string) => SyncStatement;
    exec: (sql: string) => void;
    close: () => void;
};
