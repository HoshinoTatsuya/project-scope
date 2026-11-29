export interface MigrationScopeReport {
  readonly violations: readonly string[];
  /** Tables with the scope column by migrations — the sample of the gate. */
  readonly scopedTables: readonly string[];
  /** The `notScoped` entries that the migrations needed. */
  readonly usedNotScoped: readonly string[];
}
