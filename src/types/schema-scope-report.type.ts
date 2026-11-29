export interface SchemaScopeReport {
  readonly violations: readonly string[];
  /** All drizzle tables found in the schema — the sample of the gate. */
  readonly tables: readonly string[];
  /** Of them, those with the scope column. */
  readonly scopedTables: readonly string[];
  /** The `notScoped` entries that the schema needed. */
  readonly usedNotScoped: readonly string[];
}
