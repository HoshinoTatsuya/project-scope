/** A policy from `pg_policy`: the expressions as `pg_get_expr` prints them. */
export interface PolicyFacts {
  relation: string;
  name: string;
  permissive: boolean;
  command: string;
  /** Applies to the session role (the current one or the login role). */
  applies: boolean;
  /** The roles of the policy by name (`public` is PUBLIC), in alphabetical order. */
  roles: string[];
  qual: string | null;
  with_check: string | null;
}
