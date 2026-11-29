import type { SqlStatement } from '../types/sql-statement.type';

/**
 * The statements of an SQL text by top-level `;`. Comments (`--` and nested
 * `/* *\/`) are cut out — a commented out `ENABLE ROW LEVEL SECURITY`
 * enables nothing; in `masked` strings become `''`, and `$$…$$` bodies become
 * `$body$`, so that `;` and words inside them are not read as statements. Spaces
 * are reduced to one.
 *
 * The `BEGIN ATOMIC … END` body of a function and a procedure (the SQL standard, Postgres 14+)
 * is part of its statement: `;` inside it does not end the statement. The rule
 * is as in psql, but the body is opened by the pair of words `BEGIN ATOMIC`, not by any `BEGIN`
 * (a function named `begin` would make psql glue the statement to the rest of the file): in
 * a statement started with `CREATE [OR REPLACE] FUNCTION | PROCEDURE`, outside parentheses
 * `BEGIN ATOMIC` opens the body, `CASE` inside the body is a block up to its `END`,
 * `END` closes it. Otherwise the body would be split into pieces: the `CREATE FUNCTION` statement
 * would carry only the first statement of the body, and a scope table in the second would not
 * exist for the parser.
 *
 * An unclosed string, identifier, body or comment is an exception:
 * a parser that did not understand the text does not answer "no statements".
 */
export function splitSqlStatements(sql: string): SqlStatement[] {
  const identifierChar = /[\p{L}\p{N}_$]/u;
  const statements: SqlStatement[] = [];
  let text = '';
  let masked = '';
  // The start of the statement (the first words) and the depth of parentheses and BEGIN … END blocks of its body.
  let leading: string[] = [];
  let previous = '';
  let parens = 0;
  let blocks = 0;
  const flush = (): void => {
    const statementMasked = masked.replace(/\s+/g, ' ').trim();
    if (statementMasked !== '') {
      statements.push({ text: text.replace(/\s+/g, ' ').trim(), masked: statementMasked });
    }
    text = '';
    masked = '';
    leading = [];
    previous = '';
    parens = 0;
    blocks = 0;
  };
  /** The statement is started with `CREATE [OR REPLACE] FUNCTION | PROCEDURE`. */
  const routine = (): boolean => {
    const [first, second, third, fourth] = leading;
    const kind = (word: string | undefined): boolean => word === 'function' || word === 'procedure';
    return first === 'create' && (kind(second) || (second === 'or' && third === 'replace' && kind(fourth)));
  };
  const closing = (from: number, quote: string, backslash: boolean): number => {
    let index = from;
    for (;;) {
      if (index >= sql.length) {
        throw new Error(`unclosed literal ${quote}…`);
      }
      if (backslash && sql[index] === '\\') {
        index += 2;
      } else if (sql[index] === quote && sql[index + 1] === quote) {
        index += 2;
      } else if (sql[index] === quote) {
        return index;
      } else {
        index += 1;
      }
    }
  };
  let index = 0;
  while (index < sql.length) {
    const char = sql[index] ?? '';
    const next = sql[index + 1];
    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', index);
      index = end === -1 ? sql.length : end + 1;
      text += ' ';
      masked += ' ';
    } else if (char === '/' && next === '*') {
      let depth = 1;
      let cursor = index + 2;
      while (cursor < sql.length && depth > 0) {
        if (sql.startsWith('/*', cursor)) {
          depth += 1;
          cursor += 2;
        } else if (sql.startsWith('*/', cursor)) {
          depth -= 1;
          cursor += 2;
        } else {
          cursor += 1;
        }
      }
      if (depth > 0) {
        throw new Error('unclosed comment /*');
      }
      index = cursor;
      text += ' ';
      masked += ' ';
    } else if (char === "'") {
      const backslash = /[Ee]/.test(sql[index - 1] ?? '') && !identifierChar.test(sql[index - 2] ?? '');
      const end = closing(index + 1, "'", backslash);
      text += sql.slice(index, end + 1);
      masked += "''";
      index = end + 1;
    } else if (char === '"') {
      const end = closing(index + 1, '"', false);
      text += sql.slice(index, end + 1);
      masked += sql.slice(index, end + 1);
      index = end + 1;
    } else if (char === '$' && !identifierChar.test(sql[index - 1] ?? '')) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(index))?.[0];
      if (tag === undefined) {
        text += char;
        masked += char;
        index += 1;
      } else {
        const end = sql.indexOf(tag, index + tag.length);
        if (end === -1) {
          throw new Error(`unclosed body ${tag}`);
        }
        text += sql.slice(index, end + tag.length);
        masked += '$body$';
        index = end + tag.length;
      }
    } else if (/[\p{L}_]/u.test(char) && !identifierChar.test(sql[index - 1] ?? '')) {
      const word = /^[\p{L}_][\p{L}\p{N}_$]*/u.exec(sql.slice(index))?.[0] ?? char;
      const lower = word.toLowerCase();
      if (leading.length < 4) {
        leading.push(lower);
      }
      if (parens === 0 && routine()) {
        if (
          (lower === 'atomic' && previous === 'begin' && blocks === 0) ||
          (lower === 'case' && blocks > 0)
        ) {
          blocks += 1;
        } else if (lower === 'end' && blocks > 0) {
          blocks -= 1;
        }
      }
      previous = lower;
      text += word;
      masked += word;
      index += word.length;
    } else if (char === ';' && blocks === 0) {
      flush();
      index += 1;
    } else {
      if (char === '(') {
        parens += 1;
      } else if (char === ')' && parens > 0) {
        parens -= 1;
      }
      text += char;
      masked += char;
      index += 1;
    }
  }
  if (blocks > 0) {
    throw new Error('unclosed BEGIN ATOMIC … END body');
  }
  flush();
  return statements;
}
