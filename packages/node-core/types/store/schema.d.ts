export class Schema {
    static VERSION: number;
    /**
     * The statements of migration `version` for a dialect, before `{table}` expansion (for the
     * snapshot test and tooling).
     * @param {number} version
     * @param {Dialect} dialect
     * @returns {string[]}
     */
    static statements(version: number, dialect: Dialect): string[];
    /** @param {Database} db */
    constructor(db: Database);
    /** @private */
    private db;
    /** @returns {Promise<number>} 0 before install */
    version(): Promise<number>;
    /**
     * Every statement is safe to repeat (IF NOT EXISTS / an existing index or column is skipped),
     * so an install interrupted half-way can simply be run again. A statement that fails because a
     * concurrent migration created the object first is ignored once the object is seen to exist.
     * @param {number|null} [to] stop at this version (tests build older databases with it); default the latest
     * @returns {Promise<number>} the version migrated to (Schema.VERSION by default)
     */
    migrate(to?: number | null): Promise<number>;
    /**
     * After a "duplicate"/"already exists" error: true when the object the statement creates exists.
     * @private
     * @param {string} sql
     * @param {RegExpExecArray|null} index
     * @param {RegExpExecArray|null} column
     * @returns {Promise<boolean>}
     */
    private createdMeanwhile;
    /**
     * @private
     * @param {string} table
     * @returns {Promise<boolean>}
     */
    private tableExists;
    /**
     * @private
     * @param {string} table
     * @param {string} column
     * @returns {Promise<boolean>}
     */
    private columnExists;
    /**
     * @private
     * @param {string} table
     * @param {string} index
     * @returns {Promise<boolean>}
     */
    private indexExists;
}
export type Database = import("./database.js").Database;
export type Dialect = import("./database.js").Dialect;
