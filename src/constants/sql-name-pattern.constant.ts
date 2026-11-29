import { deepFreeze } from '../deep-freeze';

/**
 * An identifier and a schema-qualified name — sources of the regular expressions for parsing
 * migrations. A quoted identifier can also be a Unicode one (`U&"proj\0065ct_id"`):
 * the server expands it to `project_id`, and the parser must see the same name.
 */
export const SQL_NAME_PATTERN = {
  identifier: `(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`,
  qualified: String.raw`(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)(?: ?\. ?(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*))?`,
  /** A list of schema-qualified names separated by commas (DROP TABLE a, b). */
  qualifiedList: String.raw`(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)(?: ?\. ?(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*))?(?: ?, ?(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)(?: ?\. ?(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*))?)*`,
} as const;

deepFreeze(SQL_NAME_PATTERN);
