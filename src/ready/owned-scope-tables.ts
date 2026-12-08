import { splitTableName } from '../scope/split-table-name';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { textArrayLiteral } from './text-array-literal';

/**
 * The scope tables that the session role or the login role owns, or whose owner it is a member of. With FORCE
 * the policies apply to such a role, so the catalog check passes; but the owner can switch the protection off
 * with one statement (`ALTER TABLE … NO FORCE ROW LEVEL SECURITY`, `DISABLE ROW LEVEL SECURITY`, `DROP POLICY`):
 * an injected statement or a bug in the application's own SQL does, too. The CLI reports these as warnings
 * (`--fail-on-warnings` makes them findings); the README's setup gives the tables to a migration role instead.
 */
export async function ownedScopeTables(session: ScopeCatalogSession, scope: ProjectScope): Promise<string[]> {
  const parts = scope.tables.map(splitTableName);
  const rows = await factRows<{ label: string }>(
    session,
    `SELECT t.label
       FROM unnest($1::text[], $2::text[], $3::text[]) AS t(label, schema_name, table_name)
       JOIN pg_namespace n ON n.nspname = t.schema_name
       JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = t.table_name
      WHERE pg_has_role(current_user, c.relowner, 'MEMBER') OR pg_has_role(session_user, c.relowner, 'MEMBER')`,
    [
      textArrayLiteral(scope.tables),
      textArrayLiteral(parts.map((part) => part.schema)),
      textArrayLiteral(parts.map((part) => part.name)),
    ],
    'q.label',
  );
  return rows.map((row) => row.label);
}
