import type { DataChange } from './data-change.type';
import type { ForeignKeyDeclaration } from './foreign-key-declaration.type';
import type { KnownForeignKey } from './known-foreign-key.type';

/**
 * What the text of one migration makes certain about the rows of the tables. Each fact is kept for the table that holds
 * the rows: a partition attached later brings rows of its own, which a fact about its parent says nothing about.
 */
export interface KnownRows {
  /** A new migration starts from nothing: what ran in between is not known. */
  readonly reset: () => void;
  /** The migration created the table, or erased its rows; the partitions are named one by one. */
  readonly emptied: (table: string) => void;
  /** `false`: the table and all its partitions have no rows. */
  readonly possible: (table: string) => boolean;
  /**
   * The column is NULL in every row: a new one without a value, or one set to NULL. The partitions and children too; an
   * INHERITS child that had a column of that name keeps its values, which the text of the migration does not show.
   */
  readonly nulled: (table: string, column: string) => void;
  /** The column got other values, or is gone. */
  readonly rewritten: (table: string, column: string) => void;
  /** The rows held the key until it was dropped, and hold it until they change. */
  readonly keyDropped: (key: KnownForeignKey) => void;
  /** Rows were changed by a statement: through a view those below it, of a partitioned table those of its partitions. */
  readonly changed: (relation: string, by: DataChange) => void;
  /** Rows that may be referenced are gone together with the table or the partition. */
  readonly referencedGone: (table: string) => void;
  /** A statement whose effect cannot be read: nothing is certain any more. */
  readonly forget: () => void;
  readonly tableDropped: (table: string) => void;
  readonly tableRenamed: (from: string, to: string) => void;
  /** Of the table alone: the caller goes through the partitions and children. */
  readonly columnRenamed: (table: string, from: string, to: string) => void;
  /** `false`: a column of the key is NULL in every row of this table, so none of them refers to anything. */
  readonly refer: (table: string, key: ForeignKeyDeclaration) => boolean;
  /** No row of this table (its own rows, not of its partitions) can violate the key. `others`: the keys that hold on it. */
  readonly hold: (
    table: string,
    key: ForeignKeyDeclaration,
    others: readonly ForeignKeyDeclaration[],
  ) => boolean;
}
