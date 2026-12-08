/** The `error` of a report: what stopped the run before a verdict, by fields, already scrubbed. */
export interface CheckRunError {
  readonly code: 'usage' | 'connect' | 'interrupted' | 'internal';
  readonly reason: string | null;
  readonly message: string;
  readonly sqlState: string | null;
  readonly detail: string | null;
  readonly hint: string | null;
  /** Connect attempts made (connect failures only). */
  readonly attempts: number | null;
}
