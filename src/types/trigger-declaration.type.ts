/** A trigger from a migration text. */
export interface TriggerDeclaration {
  readonly table: string;
  readonly name: string;
  /** `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`. */
  readonly events: readonly string[];
  readonly routine: string;
}
