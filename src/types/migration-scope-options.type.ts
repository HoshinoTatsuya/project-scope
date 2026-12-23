/** Allowances of the migration gate: table → reason (not shorter than 20 characters). */
export interface MigrationScopeOptions {
  /**
   * Tables created before the package: RLS for them is enabled by a LATER migration, not
   * the one that created them. An entry that was not needed is a violation.
   */
  readonly adoptedLater?: Readonly<Record<string, string>>;
  /**
   * Objects judged by hand, name → reason:
   * - tables whose CREATE TABLE the parser did not understand (`AS SELECT`, `LIKE`, `OF type`, `SELECT … INTO`) and
   *   that have no scope column: "did not parse" does not mean "no protection needed";
   * - views, materialized views and foreign tables over scope data (read only by the cross-scope access role, say);
   * - `SECURITY DEFINER` routines, by the name without arguments (an owner that passes the policies; dynamic SQL
   *   that does not touch scope data).
   * It does not cover a table with the scope column outside the scope list. `v` and `public.v` are one name.
   */
  readonly notScoped?: Readonly<Record<string, string>>;
  /**
   * Migration files (by name) that change or read the rows of a scope table after its FORCE ROW LEVEL
   * SECURITY: an `UPDATE`, `DELETE` or `MERGE` on it, and whatever keeps the result of reading it, directly or through
   * a view (a change of another table, `CREATE TABLE … AS`, `SELECT … INTO`, `CREATE` or `REFRESH MATERIALIZED VIEW`,
   * `COPY … TO`, `setval`). Run by a role that is subject to the policies and without a scope context, such a statement
   * changes or reads zero rows and reports no error. The same goes for a statement that makes the server check a foreign
   * key against rows of such a table: it sees none of them and marks the key valid. The reason says how the file runs
   * instead (a role with BYPASSRLS, the context set per scope). An entry that was not needed is a violation.
   */
  readonly dataMigrations?: Readonly<Record<string, string>>;
}
