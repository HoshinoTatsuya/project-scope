/** Allowances of the migration gate: table → reason (not shorter than 20 characters). */
export interface MigrationScopeOptions {
  /**
   * Tables created before the package: RLS for them is enabled by a LATER migration, not
   * the one that created them. An entry that was not needed is a violation.
   */
  readonly adoptedLater?: Readonly<Record<string, string>>;
  /**
   * Tables whose CREATE TABLE the parser did not understand (`AS SELECT`, `LIKE`, `OF type`),
   * and that have no scope column. Without an entry such a CREATE is a violation:
   * "did not parse" does not mean "no protection needed".
   */
  readonly notScoped?: Readonly<Record<string, string>>;
  /**
   * Migration files (by name) that change or read the rows of a scope table after its FORCE ROW LEVEL
   * SECURITY: an `UPDATE`, `DELETE` or `MERGE` on it, or an `INSERT` that reads it. Run by a role that is
   * subject to the policies and without a scope context, such a statement changes or reads zero rows and
   * reports no error. The reason says how the file runs instead (a role with BYPASSRLS, the context set per
   * scope). An entry that was not needed is a violation.
   */
  readonly dataMigrations?: Readonly<Record<string, string>>;
}
