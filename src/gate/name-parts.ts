import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import { unicodeIdentifier } from './unicode-identifier';

/**
 * The parts of a qualified name the way Postgres stores them: a plain identifier with ASCII letters in lower case
 * (the server does not fold the others in a multibyte encoding), a quoted one as is, a Unicode `U&"…"` one expanded.
 */
export function nameParts(raw: string): string[] {
  return (raw.match(new RegExp(SQL_NAME_PATTERN.identifier, 'g')) ?? []).map((part) => {
    if (/^[Uu]&"/.test(part)) {
      return unicodeIdentifier(part.slice(3, -1).replaceAll('""', '"'));
    }
    return part.startsWith('"')
      ? part.slice(1, -1).replaceAll('""', '"')
      : part.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  });
}
