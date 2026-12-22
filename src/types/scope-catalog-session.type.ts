/**
 * One server session for `checkScopeCatalog`: every call goes to the SAME backend, in autocommit
 * (not inside a transaction opened by the caller). The check issues `BEGIN` … `ROLLBACK`
 * itself (read-only, except for the policy reference), and judges settings that are visible outside a transaction.
 *
 * The values are text or null only, and the check reads one text column per query: the result does
 * not depend on how a driver parses types (booleans, arrays, oids). A node-postgres `Client` or
 * `PoolClient` fits as is; postgres.js, Kysely and other drivers need a one-line adapter (README).
 * A pool that sends consecutive calls to different connections is not a session: the check notices
 * it (`undetermined`) instead of judging two backends as one.
 */
export interface ScopeCatalogSession {
  query(
    text: string,
    values: readonly (string | null)[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}
