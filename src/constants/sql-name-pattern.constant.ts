import { deepFreeze } from '../deep-freeze';
import { SQL_IDENTIFIER_SOURCE } from './sql-identifier-source.constant';
import { SQL_QUALIFIED_SOURCE } from './sql-qualified-source.constant';

/**
 * An identifier and a qualified name — sources of the regular expressions for parsing
 * migrations. A quoted identifier can also be a Unicode one (`U&"proj\0065ct_id"`):
 * the server expands it to `project_id`, and the parser must see the same name. Without quotes every
 * character above ASCII is a letter for the server (`CREATE TABLE écoles`). `database.schema.name` is
 * allowed too: the server accepts it for its own database.
 */
export const SQL_NAME_PATTERN = {
  identifier: SQL_IDENTIFIER_SOURCE,
  qualified: SQL_QUALIFIED_SOURCE,
  /** A list of qualified names separated by commas (DROP TABLE a, b). */
  qualifiedList: `${SQL_QUALIFIED_SOURCE}(?: ?, ?${SQL_QUALIFIED_SOURCE})*`,
} as const;

deepFreeze(SQL_NAME_PATTERN);
