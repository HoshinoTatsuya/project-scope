/** A foreign key from a migration text: the names as Postgres stores them. */
export interface ForeignKeyDeclaration {
  /** The constraint name; null: not given, the server generates one. */
  readonly name: string | null;
  readonly table: string;
  readonly columns: readonly string[];
  readonly references: string;
  /** The parent columns; null means not given (the key references the parent's primary key). */
  readonly referencedColumns: readonly string[] | null;
  /** The columns `ON DELETE` and `ON UPDATE` set to NULL or to the default. */
  readonly cleared: readonly string[];
  /** `MATCH FULL`: a row with only some of the columns NULL violates the key. */
  readonly matchFull: boolean;
}
