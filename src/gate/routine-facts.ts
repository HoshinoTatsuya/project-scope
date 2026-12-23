import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import { QUERY_TEXT_FUNCTIONS } from '../constants/query-text-functions.constant';
import { SERVER_FILE_FUNCTIONS } from '../constants/server-file-functions.constant';
import type { RoutineFacts } from '../types/routine-facts.type';
import type { SqlStatement } from '../types/sql-statement.type';
import { parenthesizedBody } from './parenthesized-body';
import { referencedNames } from './referenced-names';
import { relationPositions } from './relation-positions';
import { searchPathSchemas } from './search-path-schemas';
import { sqlObjectName } from './sql-object-name';
import { withPathSchemas } from './with-path-schemas';

/** What the text of `CREATE FUNCTION | PROCEDURE name(` says about the routine; `start` is the length of that head. */
export function routineFacts(
  { text, masked }: SqlStatement,
  name: string,
  start: number,
  file: string,
): RoutineFacts {
  const declared = MIGRATION_STATEMENT.routineLanguage.exec(masked);
  const language = (
    declared?.[1] ??
    (declared === null && /\bBEGIN ATOMIC\b/i.test(masked)
      ? 'sql'
      : (/\bLANGUAGE '([A-Za-z_][A-Za-z0-9_]*)'/i.exec(text)?.[1] ?? ''))
  ).toLowerCase();
  // A body written as a string is code; the strings inside a body are not.
  const code = text
    .replace(/\bAS '((?:[^']|'')*)'/i, (_, body: string) => `AS ${body.replaceAll("''", "'")}`)
    .replace(/'(?:[^']|'')*'/g, "''");
  const calls = (names: readonly string[]): boolean =>
    new RegExp(`(?<![\\w$])(?:${names.join('|')})(?![\\w$])`, 'i').test(text);
  // The line ends are gone from the text: an apostrophe of a comment may have paired with a quote and hidden the code between.
  const commented = /--|\/\*/.test(text) ? relationPositions(text.replaceAll("'", ' ')) : [];
  const positions = [...relationPositions(code), ...commented];
  return {
    arguments: parenthesizedBody(masked.slice(start - 1))?.body ?? '',
    definer: MIGRATION_STATEMENT.securityDefiner.test(masked),
    opaque:
      !['sql', 'plpgsql'].includes(language) ||
      MIGRATION_STATEMENT.dynamicSql.test(text) ||
      calls(QUERY_TEXT_FUNCTIONS) ||
      /\$\{[A-Za-z_][\w.:-]*\}/.test(code),
    bulk: /\b(?:TRUNCATE|COPY)\b/i.test(code),
    readsFiles: calls(SERVER_FILE_FUNCTIONS),
    names: withPathSchemas(referencedNames(text), searchPathSchemas(text)).filter((other) => other !== name),
    changes: positions.filter(({ changedBy }) => changedBy !== null),
    truncated: [...code.matchAll(new RegExp(MIGRATION_STATEMENT.truncateCascade, 'gi'))].flatMap((match) =>
      (match[1] ?? '').split(',').map((table) => sqlObjectName(table.trim().replace(/^ONLY /i, ''))),
    ),
    file,
  };
}
