/**
 * A catalog relation that concerns the scope: a listed table, its partition or
 * child, any relation with the scope column, a view over them.
 */
export interface RelationFacts {
  oid: string;
  /** The name as `regclass` prints it (with the schema if it is not in search_path). */
  display: string;
  kind: string;
  /** The name from the scope list, if the relation is a listed table. */
  listed: string | null;
  /** The listed table of which the relation is a partition or a child. */
  root: string | null;
  /** An inheritance ancestor of a listed table or of its partition, itself outside the protection. */
  ancestor: boolean;
  /** The owner is the session role itself (`current_user` or `session_user`). */
  session_owned: boolean;
  rls: boolean;
  forced: boolean;
  /** The session role (the current one or the login role) is the owner or a member of the owner role. */
  owned: boolean;
  /** The scope column type (`regtype`: without the length modifier, a domain by its own name). */
  column_type: string | null;
  /** The collation of the scope column is deterministic (null means a type without a collation). */
  deterministic: boolean | null;
  /** The value of `security_invoker` from the view parameters ('' means not set). */
  invoker: string;
  /** The relations in the query of the view or the materialized view (oids); empty for the others. */
  reads: string[];
  /** The TRUNCATE privilege of a role the session can switch to. */
  truncate: boolean;
  /** At least one data privilege (tables or columns) of a role the session can switch to. */
  accessible: boolean;
}
