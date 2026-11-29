import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import { unicodeIdentifier } from './unicode-identifier';

/**
 * A name the way Postgres stores it: a plain identifier in lower case,
 * a quoted one as is, a Unicode `U&"…"` one expanded; the public schema
 * is omitted (this is how the scope tables are named).
 */
export function sqlObjectName(raw: string): string {
  const parts = (raw.match(new RegExp(SQL_NAME_PATTERN.identifier, 'g')) ?? []).map((part) => {
    if (/^[Uu]&"/.test(part)) {
      return unicodeIdentifier(part.slice(3, -1).replaceAll('""', '"'));
    }
    return part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part.toLowerCase();
  });
  return parts.length === 2 && parts[0] === 'public' ? (parts[1] ?? '') : parts.join('.');
}
