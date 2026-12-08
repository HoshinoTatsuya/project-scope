import type { ScopeColumnType } from './scope-column-type.type';

/**
 * The scope as a JSON file (`scope.json`) for the CLI and for projects that are not written in
 * TypeScript: the options of `defineProjectScope` plus `version`. Unknown keys are refused.
 */
export interface ScopeConfig {
  readonly version: 1;
  readonly setting: string;
  readonly column: string;
  readonly columnType: ScopeColumnType;
  readonly tables: readonly string[];
  readonly maintenanceRole?: string;
}
