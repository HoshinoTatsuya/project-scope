export interface ScopeCoverageReport {
  readonly violations: readonly string[];
  readonly schemaTables: number;
  readonly migrations: number;
  /** Tables with the scope column — by the schema and by the migrations. */
  readonly scopedInSchema: readonly string[];
  readonly scopedInMigrations: readonly string[];
}
