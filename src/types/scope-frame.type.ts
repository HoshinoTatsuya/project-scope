/** An open scope work: by it a nested call learns in which scope it runs. */
export interface ScopeFrame {
  /** The pool on whose connection the transaction runs. */
  readonly pool: unknown;
  readonly setting: string;
  /** The scope value; null means cross-scope access. */
  readonly value: string | null;
  /** True only while the work runs (`duringWork`): continuations scheduled from it are not bound to the frame after its end. */
  active: boolean;
  /** The work has returned and its context is being checked: the transaction accepts no more work. */
  returned: boolean;
}
