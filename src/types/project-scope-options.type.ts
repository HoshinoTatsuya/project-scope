import type { ScopeColumnType } from './scope-column-type.type';

export interface ProjectScopeOptions<C extends ScopeColumnType = ScopeColumnType> {
  /**
   * The Postgres parameter in which the transaction carries the scope value:
   * `prefix.name` in lower case (`app.project_id`).
   */
  readonly setting: string;
  /** The scope column in each table of the list (`project_id`, `tenant_id`). */
  readonly column: string;
  readonly columnType: C;
  /**
   * The scope tables: `name` (the public schema) or `schema.name`, spelled as in the
   * catalog: case counts (a mixed-case name is written here without quotes).
   * An empty list is a refusal: "nothing to protect" is indistinguishable from a forgotten setting.
   */
  readonly tables: readonly string[];
  /**
   * The cross-scope access role for maintenance tasks (`withCrossScope`): its
   * policy sees all rows. A separate role with its own login, not a flag in the
   * query — the application role must not be a member of it (checked by
   * `assertScopeReady`). Not set means there is no cross-scope access at all.
   */
  readonly maintenanceRole?: string;
}
