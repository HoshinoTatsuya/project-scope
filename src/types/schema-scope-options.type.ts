export interface SchemaScopeOptions {
  /**
   * The `casing` of the drizzle-orm 0.45 database (`drizzle({ client: pool, casing })`): the name of a
   * column defined without an explicit name (`projectId: uuid()`) is in the database the field key in
   * this case (`project_id`). The gate must compare the same name that goes into SQL.
   *
   * drizzle-orm 1.0 has no database casing: the table definition names the column
   * (`snakeCase.table(...)`), the gate reads that name, and a passed `casing` is a refusal.
   */
  readonly casing?: 'snake_case' | 'camelCase';
  /**
   * Allowances (the same as in the migration gate): a materialized view
   * or a view from this list is not judged by the schema gate.
   */
  readonly notScoped?: Readonly<Record<string, string>>;
}
