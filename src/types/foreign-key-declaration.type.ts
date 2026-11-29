/** A foreign key from a migration text: the names as Postgres stores them. */
export interface ForeignKeyDeclaration {
  /** The constraint name; without an explicit one, the one the server gives (`table_columns_fkey`). */
  readonly name: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly references: string;
  /** The parent columns; null means not given (the key references the parent's primary key). */
  readonly referencedColumns: readonly string[] | null;
}
