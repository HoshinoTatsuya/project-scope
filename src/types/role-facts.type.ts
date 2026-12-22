/** The session role and its memberships — for the startup check. */
export interface RoleFacts {
  role: string;
  /** This is `current_user` (the role under which the queries go). */
  current: boolean;
  /** This is `session_user` (the login role: `SET ROLE NONE` returns to it). */
  session: boolean;
  superuser: boolean;
  bypass: boolean;
  replication: boolean;
  /** CREATEROLE on a server below 16 — granting oneself membership in any role without superuser rights. */
  createrole: boolean;
  escalations: string[];
  /** Functions that read server files which the role (through any role available to it) can execute. */
  file_functions: string[];
  /** The role can read `pg_statistic`: values of the rows of all scopes. */
  statistic: boolean;
  maintenance: boolean | null;
  context: string | null;
  /** The cross-scope access reason outside a transaction (a session SET, ALTER ROLE/DATABASE … SET). */
  reason: string | null;
}
