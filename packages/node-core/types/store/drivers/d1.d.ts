/**
 * @param {D1Binding} binding the D1 binding (env.DB)
 * @param {{ prefix?: string }} [opts]
 * @returns {Database}
 */
export function d1(binding: D1Binding, opts?: {
    prefix?: string;
}): Database;
export type Database = import("../database.js").Database;
export type BoundParam = import("../dialects.js").BoundParam;
export type QueryResult = import("../dialects.js").QueryResult;
/**
 * The parts of D1's API the driver uses (a D1Database binding, or Miniflare's getD1Database()).
 */
export type D1Result = {
    results?: Record<string, unknown>[] | undefined;
    meta?: {
        changes?: number;
        last_row_id?: number;
    } | undefined;
};
/**
 * The parts of D1's API the driver uses (a D1Database binding, or Miniflare's getD1Database()).
 */
export type D1PreparedStatement = {
    bind: (...values: unknown[]) => D1PreparedStatement;
    all: () => Promise<D1Result>;
};
/**
 * The parts of D1's API the driver uses (a D1Database binding, or Miniflare's getD1Database()).
 */
export type D1Binding = {
    prepare: (sql: string) => D1PreparedStatement;
    batch: (stmts: D1PreparedStatement[]) => Promise<D1Result[]>;
};
