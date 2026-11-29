import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

/**
 * A separate database of the suite and three roles:
 * - `app` is the APPLICATION role: without superuser rights and BYPASSRLS, the OWNER of the database and the tables
 *   (it runs the migrations itself — a frequent and the strictest layout: without FORCE
 *   the owner does not pass the policies). A superuser bypasses RLS entirely, and
 *   an isolation check under it would be green for the wrong reason;
 * - `maintenance` is the cross-scope access role with its own login;
 * - `reader` is one more role without superuser rights and NOT an owner (GRANT privileges).
 * `admin` is a superuser of the same database, only for fixtures and control.
 */
export interface ScopeTestDatabase {
  readonly roles: { readonly app: string; readonly maintenance: string; readonly reader: string };
  readonly urls: {
    readonly admin: string;
    readonly app: string;
    readonly maintenance: string;
    readonly reader: string;
  };
  readonly admin: Pool;
  readonly app: Pool;
  readonly appDb: NodePgDatabase & { readonly $client: Pool };
  readonly maintenance: Pool;
  readonly maintenanceDb: NodePgDatabase & { readonly $client: Pool };
  readonly reader: Pool;
  /** A pool of the role with the given connection ceiling (closed in `drop`). */
  pool(role: 'app' | 'maintenance' | 'reader' | 'admin', max: number): Pool;
  /**
   * One more role with a login and its pool (`attributes` are CREATE ROLE attributes,
   * for example BYPASSRLS). The role is dropped in `drop`.
   */
  extraRole(label: string, attributes?: string): Promise<{ readonly role: string; readonly pool: Pool }>;
  drop(): Promise<void>;
}
