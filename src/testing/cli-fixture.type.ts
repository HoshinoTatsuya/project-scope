import type { ProjectScope } from '../types/project-scope.type';

/**
 * Two databases on the test server, built the way the repro scripts build them:
 * - `fixed`: the scope tables owned by a migrator role without superuser rights, protected by the
 *   package (FORCE, the policies, a paired foreign key, a `security_invoker` view), the application
 *   role with plain grants — the check must answer "ready";
 * - `broken`: one instance of every catalog finding for the application role of that database.
 * Every login of the suite has the password `secret` (reserved URL characters and a random `token`):
 * the leak checks look for the token in every output.
 */
export interface CliFixture {
  readonly secret: string;
  readonly token: string;
  readonly host: string;
  readonly port: number;
  readonly databases: { readonly fixed: string; readonly broken: string };
  readonly roles: {
    readonly fixedApp: string;
    readonly brokenApp: string;
    readonly owner: string;
    readonly fixedMaintenance: string;
    readonly brokenMaintenance: string;
    readonly bypass: string;
    readonly superuser: string;
  };
  readonly scopes: { readonly fixed: ProjectScope; readonly broken: ProjectScope };
  /** The URL of `role` on `database` with the secret, percent-encoded as a URL must carry it. */
  url(role: string, database: string, password?: string): string;
  /** Runs SQL as the test superuser on `database`. */
  admin(database: string, sql: string): Promise<void>;
  drop(): Promise<void>;
}
