/** A migration file: the path (for messages) and the SQL. The list order is the order of application. */
export interface MigrationFile {
  readonly name: string;
  readonly sql: string;
}
