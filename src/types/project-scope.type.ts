import type { ScopeColumnType } from './scope-column-type.type';

/**
 * The checked and frozen scope description (`defineProjectScope`). The column
 * type is a type parameter: by it `withScope` accepts the scope value
 * (`ScopeId`) — a number for a uuid scope is rejected by the types, not only by the runtime.
 */
export interface ProjectScope<C extends ScopeColumnType = ScopeColumnType> {
  readonly setting: string;
  readonly column: string;
  readonly columnType: C;
  /** Names without the public schema: `items`, `audit.events`. */
  readonly tables: readonly string[];
  readonly maintenanceRole: string | null;
  /** The isolation policy on each table. */
  readonly policyName: string;
  /** The policy of the cross-scope access role (if the role is set). */
  readonly maintenancePolicyName: string;
  /** The transaction parameter with the cross-scope access reason — for audit triggers. */
  readonly reasonSetting: string;
}
