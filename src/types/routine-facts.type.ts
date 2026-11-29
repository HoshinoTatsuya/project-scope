/** A routine created by migrations: what the gate knows about it from the text. */
export interface RoutineFacts {
  /** Runs with the owner's rights. */
  definer: boolean;
  /** The text names a scope table or a view over its data directly. */
  touchesScope: boolean;
  /** The body cannot be read: dynamic SQL or a language other than sql and plpgsql. */
  opaque: boolean;
  /** The names in the text: by them calls of other routines are looked up at the end of the history. */
  names: readonly string[];
  /** The migration where the routine became like this. */
  file: string;
  /** The direct touch has already been named a violation in this migration. */
  reported: boolean;
}
