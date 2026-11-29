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
}
