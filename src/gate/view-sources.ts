import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import { fromClauseNames } from './from-clause-names';
import { sqlObjectName } from './sql-object-name';

/**
 * The relations a query certainly reads: the names in the position of a relation without the names of its `WITH`
 * queries. A view is taken for dropped together with a relation only by this list.
 */
export function viewSources(query: string): string[] {
  const common = new RegExp(
    `(?:\\bWITH (?:RECURSIVE )?|\\) ?, ?)(${SQL_NAME_PATTERN.identifier})(?: ?\\((?:[^()"]|"(?:[^"]|"")*")*\\))? AS (?:NOT )?(?:MATERIALIZED )?\\(`,
    'gi',
  );
  const names = new Set([...query.matchAll(common)].map((match) => sqlObjectName(match[1] ?? '')));
  return fromClauseNames(query).filter((name) => !names.has(name));
}
