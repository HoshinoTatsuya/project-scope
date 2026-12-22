/** The checked session during one check (`checkStep`). */
export interface CheckLease {
  /** The end of the check by `performance.now()`: no statement of a step may run longer on the server. */
  readonly deadline: number;
  /** A ROLLBACK failed: the session may still be inside a transaction, do not reuse it. */
  broken: Error | undefined;
}
