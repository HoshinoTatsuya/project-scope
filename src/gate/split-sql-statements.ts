import type { SqlStatement } from '../types/sql-statement.type';
import { escapedIdentifier } from './escaped-identifier';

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
 * drizzle-orm cuts a file by the literal text `--> statement-breakpoint` and runs each part on its own, so
 * the marker ends a statement here too, with or without `;`. Inside a string, an identifier, a body or a block
 * comment drizzle would cut in the middle of it: such a file is not read. The same answer is given to text the
 * migration tool changes or the server never gets: a `${…}` placeholder outside a string and a psql
 * meta-command (`\\set`, `\\restrict` of pg_dump).
 *
 * The characters are those of the server lexer: `--` ends at a line feed or a carriage return, a space is an ASCII
 * one, every character above ASCII is a letter. A quoted identifier with other characters than letters, digits,
 * `_` and `$` is written as `U&"…"` (`escapedIdentifier`): a parenthesis or a comma in a name is not read as SQL.
 *
 * An unclosed string, identifier, body or comment is an exception:
 * a parser that did not understand the text does not answer "no statements".
 */
export function splitSqlStatements(source: string): SqlStatement[] {
  // Migration tools strip a byte order mark; for the lexer here it would be a letter of the first word.
  const sql = source.replace(/^\ufeff/, '');
  const identifierChar = /[A-Za-z0-9_$\u0080-\uffff]/;
  const breakpoint = '--> statement-breakpoint';
  const whole = (fragment: string): string => {
    if (fragment.includes(breakpoint)) {
      throw new Error(
        `${breakpoint} inside a string, an identifier, a body or a comment: drizzle cuts the file there`,
      );
    }
    return fragment;
  };
  const statements: SqlStatement[] = [];
  let text = '';
  let masked = '';
  // The start of the statement (the first words) and the depth of parentheses and BEGIN … END blocks of its body.
  let leading: string[] = [];
  let previous = '';
  let parens = 0;
  let blocks = 0;
  const flush = (): void => {
    const statementMasked = masked.replace(/[ \t\n\r\f\v]+/g, ' ').trim();
    if (statementMasked !== '') {
      statements.push({ text: text.replace(/[ \t\n\r\f\v]+/g, ' ').trim(), masked: statementMasked });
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
      const length = sql.slice(index).search(/[\r\n]/);
      const end = length === -1 ? sql.length : index + length;
      const marker = sql.indexOf(breakpoint, index);
      if (marker !== -1 && marker < end) {
        if (blocks > 0) {
          throw new Error(`${breakpoint} inside a BEGIN ATOMIC … END body`);
        }
        flush();
        index = marker + breakpoint.length;
      } else {
        index = end;
        text += ' ';
        masked += ' ';
      }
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
      whole(sql.slice(index, cursor));
      index = cursor;
      text += ' ';
      masked += ' ';
    } else if (char === "'") {
      const backslash = /[Ee]/.test(sql[index - 1] ?? '') && !identifierChar.test(sql[index - 2] ?? '');
      const end = closing(index + 1, "'", backslash);
      text += whole(sql.slice(index, end + 1));
      masked += "''";
      index = end + 1;
    } else if (char === '"') {
      const end = closing(index + 1, '"', false);
      const name = whole(sql.slice(index + 1, end));
      if (name.includes('${')) {
        throw new Error(`a placeholder in the name "${name}": pass the text with the placeholders replaced`);
      }
      const unicode =
        /[Uu]&$/.test(sql.slice(Math.max(0, index - 2), index)) && !identifierChar.test(sql[index - 3] ?? '');
      const escaped = escapedIdentifier(name, unicode);
      text += escaped;
      masked += escaped;
      index = end + 1;
    } else if (char === '$' && next === '{') {
      throw new Error(`a \${…} placeholder outside a string: pass the text with the placeholders replaced`);
    } else if (char === '\\') {
      throw new Error(
        `a psql meta-command or a stray backslash (${sql.slice(index, index + 20).split(/[\r\n]/)[0]})`,
      );
    } else if (char === '$' && !identifierChar.test(sql[index - 1] ?? '')) {
      const tag = /^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.exec(sql.slice(index))?.[0];
      if (tag === undefined) {
        text += char;
        masked += char;
        index += 1;
      } else {
        const end = sql.indexOf(tag, index + tag.length);
        if (end === -1) {
          throw new Error(`unclosed body ${tag}`);
        }
        text += whole(sql.slice(index, end + tag.length));
        masked += '$body$';
        index = end + tag.length;
      }
    } else if (/[A-Za-z_\u0080-\uffff]/.test(char) && !identifierChar.test(sql[index - 1] ?? '')) {
      const word = /^[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/.exec(sql.slice(index))?.[0] ?? char;
      if (word.endsWith('$') && sql[index + word.length] === '{') {
        throw new Error(`a \${…} placeholder outside a string: pass the text with the placeholders replaced`);
      }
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
