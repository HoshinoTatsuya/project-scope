/** A policy from a migration text: the expressions normalized by `policyTail`, the roles as Postgres stores them. */
export interface PolicyForm {
  readonly permissive: boolean;
  /** `all`, `select`, `insert`, `update`, `delete`. */
  readonly command: string;
  /** Empty means not given (PUBLIC). */
  readonly roles: readonly string[];
  readonly using: string | null;
  readonly check: string | null;
}
