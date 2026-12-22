/** A primary key or a unique constraint (a unique index too) from a migration text. */
export interface KeyDeclaration {
  /** Null: not given, the server generates it. */
  readonly name: string | null;
  readonly columns: readonly string[];
  readonly kind: 'primary' | 'unique' | 'index';
}
