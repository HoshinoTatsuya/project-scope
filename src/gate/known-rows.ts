import type { DataChange } from '../types/data-change.type';
import type { KnownForeignKey } from '../types/known-foreign-key.type';
import type { KnownRows } from '../types/known-rows.type';
import { reach } from './reach';
import { sameColumnsKey } from './same-columns-key';

/** `relatives`: the state of the history as of now, which the caller keeps. */
export function knownRows(relatives: {
  /** The direct partitions of a table and its INHERITS children. */
  readonly descendantsOf: (table: string) => { partitions: string[]; children: string[] };
  /** The relations a view reads. */
  readonly sourcesOf: (relation: string) => readonly string[];
}): KnownRows {
  const empty = new Set<string>();
  /** By table: the columns that are NULL in every row. */
  const nullColumns = new Map<string, Set<string>>();
  /** By the table that holds the rows. */
  const dropped = new Map<string, KnownForeignKey[]>();
  const partitionsOf = (table: string): string[] => relatives.descendantsOf(table).partitions;
  const family = (table: string): string[] =>
    reach(table, (name) => {
      const { partitions, children } = relatives.descendantsOf(name);
      return [...partitions, ...children];
    });
  const keepDropped = (keep: (key: KnownForeignKey, table: string) => boolean): void => {
    for (const [table, keys] of dropped) {
      dropped.set(
        table,
        keys.filter((key) => keep(key, table)),
      );
    }
  };
  const isNull = (table: string, column: string): boolean => nullColumns.get(table)?.has(column) === true;
  const possible = (table: string): boolean => {
    const partitions = partitionsOf(table);
    return partitions.length > 0 ? partitions.some(possible) : !empty.has(table);
  };
  /** The keys that reference the table, or a partitioned table it is a part of. */
  const referencedGone = (table: string): void =>
    keepDropped(({ references }) => !reach(references, partitionsOf).includes(table));
  const forget = (): void => {
    empty.clear();
    nullColumns.clear();
    dropped.clear();
  };
  const rewritten = (table: string, column: string): void => {
    const tables = family(table);
    for (const name of tables) {
      nullColumns.get(name)?.delete(column);
    }
    keepDropped(
      (key, owner) =>
        !(tables.includes(owner) && key.columns.includes(column)) &&
        !(tables.includes(key.references) && key.referencedColumns?.includes(column) !== false),
    );
  };
  return {
    reset: forget,
    forget,
    possible,
    rewritten,
    referencedGone,
    emptied: (table) => {
      empty.add(table);
    },
    nulled: (table, column) => {
      for (const name of family(table)) {
        nullColumns.set(name, (nullColumns.get(name) ?? new Set()).add(column));
      }
    },
    keyDropped: (key) => {
      for (const table of reach(key.table, partitionsOf)) {
        dropped.set(table, [...(dropped.get(table) ?? []), key]);
      }
    },
    changed: (relation: string, by: DataChange) => {
      const relations = reach(relation, (name) => [...family(name), ...relatives.sourcesOf(name)]);
      for (const name of relations) {
        // A deletion adds no row and no value; an insertion takes away nothing that is referenced.
        if (by !== 'DELETE') {
          empty.delete(name);
          nullColumns.delete(name);
          dropped.delete(name);
        }
        if (by !== 'INSERT') {
          referencedGone(name);
        }
      }
    },
    tableDropped: (table) => {
      referencedGone(table);
      empty.delete(table);
      nullColumns.delete(table);
      dropped.delete(table);
    },
    tableRenamed: (from, to) => {
      if (empty.delete(from)) {
        empty.add(to);
      }
      for (const map of [nullColumns, dropped] as Map<string, unknown>[]) {
        const moved = map.get(from);
        if (map.delete(from)) {
          map.set(to, moved);
        }
      }
      for (const [table, keys] of dropped) {
        dropped.set(
          table,
          keys.map((key) => (key.references === from ? { ...key, references: to } : key)),
        );
      }
    },
    columnRenamed: (table, from, to) => {
      const follow = (columns: readonly string[]): string[] =>
        columns.map((column) => (column === from ? to : column));
      if (nullColumns.get(table)?.delete(from) === true) {
        nullColumns.get(table)?.add(to);
      }
      for (const [owner, keys] of dropped) {
        dropped.set(
          owner,
          keys.map((key) => ({
            ...key,
            columns: owner === table ? follow(key.columns) : key.columns,
            referencedColumns:
              key.references === table && key.referencedColumns !== null
                ? follow(key.referencedColumns)
                : key.referencedColumns,
          })),
        );
      }
    },
    refer: (table, key) => !key.columns.some((column) => isNull(table, column)),
    hold: (table, key, others) => {
      const nulls = (column: string): boolean => isNull(table, column);
      return (
        empty.has(table) ||
        (key.matchFull ? key.columns.every(nulls) : key.columns.some(nulls)) ||
        [...others, ...(dropped.get(table) ?? [])].some(
          (other) => (other.matchFull || !key.matchFull) && sameColumnsKey(other, key),
        )
      );
    },
  };
}
