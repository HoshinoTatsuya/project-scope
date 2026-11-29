/** The scope policy expressions as this server parses and prints them (`pg_get_expr`). */
export interface CanonicalPolicy {
  readonly qual: string;
  readonly withCheck: string;
  /** The policy of the cross-scope access role (all rows — only without a scope context). */
  readonly maintenanceQual: string;
  readonly maintenanceWithCheck: string;
}
