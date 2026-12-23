import type { ForeignKeyDeclaration } from '../types/foreign-key-declaration.type';

/** Both keys lead from the same columns to the same columns of one table, in any order; `ON DELETE` and the name aside. */
export function sameColumnsKey(one: ForeignKeyDeclaration, other: ForeignKeyDeclaration): boolean {
  const pairs = ({ columns, referencedColumns, references }: ForeignKeyDeclaration): string | null =>
    referencedColumns === null
      ? null
      : JSON.stringify([
          references,
          ...columns.map((column, index) => `${column}\u0000${referencedColumns[index] ?? ''}`).sort(),
        ]);
  const wanted = pairs(one);
  return wanted !== null && wanted === pairs(other);
}
