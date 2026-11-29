export interface SchemaScopeOptions {
  /**
   * The `casing` of the drizzle database (`drizzle(pool, { casing })`): the name of a column defined
   * without an explicit name (`projectId: uuid()`) is in the database the field key in this case
   * (`project_id`). The gate must compare the same name that goes into SQL.
   */
  readonly casing?: 'snake_case' | 'camelCase';
  /**
   * Allowances (the same as in the migration gate): a materialized view
   * or a view from this list is not judged by the schema gate.
   */
  readonly notScoped?: Readonly<Record<string, string>>;
}
