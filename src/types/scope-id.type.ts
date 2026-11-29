import type { ScopeColumnType } from './scope-column-type.type';

/**
 * The scope value that `withScope` accepts for a column of type `C`: an integer
 * (`bigint`, `integer`) as a string, a number or a bigint; the others only
 * as a string. A column type known only as a union accepts everything —
 * the check stays with the runtime (`scopeIdText`).
 */
export type ScopeId<C extends ScopeColumnType = ScopeColumnType> = C extends 'bigint' | 'integer'
  ? string | number | bigint
  : string;
