import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import { SQL_TYPE_SOURCE } from '../constants/sql-type-source.constant';
import { sqlObjectName } from './sql-object-name';

/**
 * A column an `ALTER TABLE … ADD COLUMN` action adds; null: another action.
 * `filled`: the existing rows may get a value (a default, `serial`, `GENERATED`), or the column may have been there
 * (`IF NOT EXISTS`); otherwise they are NULL.
 * `checked`: the server checks a key declared with the column against them. It does not for an identity column.
 */
export function addedColumn(action: string): { name: string; filled: boolean; checked: boolean } | null {
  const added = MIGRATION_STATEMENT.addColumn.exec(action);
  if (added === null || MIGRATION_STATEMENT.tableConstraint.test(action.replace(/^ADD /i, ''))) {
    return null;
  }
  const written = action.slice(added[0].length);
  // The names are out of the way (a table may be called "default"), and so are the defaults that are NULL.
  const definition = written
    .replace(/"(?:[^"]|"")*"/g, 'name')
    .replace(new RegExp(MIGRATION_STATEMENT.clearingAction, 'gi'), ' ')
    .replace(new RegExp(`\\bDEFAULT (?:NULL|\\( ?NULL ?\\))(?: ?:: ?${SQL_TYPE_SOURCE})?(?= |$)`, 'gi'), ' ');
  const identity = /\bGENERATED (?:ALWAYS|BY DEFAULT) AS IDENTITY\b/i.test(definition);
  const checked =
    !identity &&
    (/^ ?(?:(?:small|big)?serial|serial[248])(?![\w$.])/i.test(definition) ||
      /^ ?"(?:(?:small|big)?serial|serial[248])"(?! ?\.)/.test(written) ||
      /\bDEFAULT\b|\bGENERATED ALWAYS AS ?\(/i.test(definition));
  return {
    name: sqlObjectName(added[1] ?? ''),
    filled: identity || checked || /^ADD (?:COLUMN )?IF NOT EXISTS /i.test(action),
    checked,
  };
}
