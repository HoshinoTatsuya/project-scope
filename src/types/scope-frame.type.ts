/** An open scope work: by it a nested call learns in which scope it runs. */
export interface ScopeFrame {
  /** The pool on whose connection the transaction runs. */
  readonly pool: unknown;
  readonly setting: string;
  /** The scope value; null means cross-scope access. */
  readonly value: string | null;
  /** False after the end of the transaction: continuations scheduled from the work are no longer bound to the frame. */
  active: boolean;
}
