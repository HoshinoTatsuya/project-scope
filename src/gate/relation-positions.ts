import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import type { RelationPosition } from '../types/relation-position.type';
import { sqlObjectName } from './sql-object-name';

/**
 * The names of a statement that stand where a relation stands: after `FROM`, `JOIN`, `TABLE`, the `USING` of DELETE and
 * MERGE, after a comma of a FROM list (also one that follows `ON …` or a closed subquery), and the target of a data
 * change. A column or an alias with the name of a scope table is not a relation. Each pair of parentheses is read on
 * its own: a keyword inside a closed one says nothing about the text after it. The names of `WITH` queries are among
 * the answers: the caller knows whether one is a table too.
 */
export function relationPositions(sql: string): RelationPosition[] {
  const positions: RelationPosition[] = [];
  const token = new RegExp(`'(?:[^']|'')*'|${SQL_NAME_PATTERN.qualified}|[^\\s]`, 'g');
  // `list`: inside a FROM list, a comma leads to the next relation; `expects`: the next name is a relation.
  let level = { list: false, expects: false, ignoresFrom: false };
  const outer: (typeof level)[] = [];
  let changedBy: RelationPosition['changedBy'] = null;
  let previous = '';
  for (const match of sql.matchAll(token)) {
    const word = match[0].toUpperCase();
    const rest = sql.slice(match.index + match[0].length);
    if (word === '(') {
      const joined = previous === 'USING' && /^[^()]*\bJOIN\b/i.test(rest);
      outer.push({ ...level, expects: false });
      level = {
        list: level.expects && (previous !== 'USING' || joined),
        expects: level.expects && (previous !== 'USING' || joined),
        ignoresFrom: /^(?:EXTRACT|SUBSTRING|TRIM|OVERLAY)$/.test(previous),
      };
    } else if (word === ')') {
      level = outer.pop() ?? { list: false, expects: false, ignoresFrom: false };
    } else if (word === ',') {
      level.expects = level.list;
    } else if (word === 'FROM') {
      if (!level.ignoresFrom && previous !== 'DISTINCT') {
        level.list = true;
        level.expects = true;
        changedBy = previous === 'DELETE' ? 'DELETE' : null;
      }
    } else if (word === 'JOIN' || word === 'TABLE' || word === 'USING') {
      level.list = true;
      level.expects = true;
      changedBy = null;
    } else if (word === 'UPDATE') {
      if (!/^(?:FOR|KEY|DO|THEN|ON|OR|BEFORE|AFTER|OF)$/.test(previous)) {
        level.expects = true;
        changedBy = 'UPDATE';
      }
    } else if (word === 'INTO') {
      level.expects = true;
      changedBy = previous === 'MERGE' ? 'MERGE' : previous === 'INSERT' ? 'INSERT' : null;
    } else if (word === 'ON') {
      level.expects = false;
    } else if (
      /^(?:SELECT|WHERE|GROUP|ORDER|HAVING|WINDOW|LIMIT|OFFSET|FETCH|FOR|RETURNING|VALUES|SET|WHEN|UNION|INTERSECT|EXCEPT|DEFAULT|OVERRIDING)$/.test(
        word,
      )
    ) {
      level.list = false;
      level.expects = false;
    } else if (level.expects && word !== 'ONLY' && word !== 'LATERAL') {
      level.expects = false;
      // A name with an argument list is a function; an INSERT target with its columns is not.
      if (/^(?:[\p{L}_"]|U&")/iu.test(match[0]) && (changedBy === 'INSERT' || !/^\s*\(/.test(rest))) {
        positions.push({ name: sqlObjectName(match[0]), changedBy });
      }
      changedBy = null;
    }
    previous = word;
  }
  return positions;
}
