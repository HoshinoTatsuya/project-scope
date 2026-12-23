import type { ForeignKeyDeclaration } from './foreign-key-declaration.type';

/** Why an `ALTER TABLE` action makes the server check a foreign key against the rows that are already there. */
export type KeyCheck =
  /** `VALIDATE CONSTRAINT`, `ALTER CONSTRAINT … ENFORCED`: a constraint by its name, a foreign key or not. */
  | { readonly kind: 'named'; readonly name: string }
  /** A key added over existing values. */
  | { readonly kind: 'added'; readonly declaration: ForeignKeyDeclaration }
  /**
   * `ALTER COLUMN … TYPE … USING` with new values, `SET EXPRESSION`: the server checks again every key of the column, from
   * both sides. `toNull`: the new value is NULL.
   */
  | { readonly kind: 'rewritten'; readonly column: string; readonly toNull: boolean };
