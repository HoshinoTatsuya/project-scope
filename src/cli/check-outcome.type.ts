/** The `outcome` of a `project-scope` report: a closed set that may grow (treat an unknown value as a failure). */
export type CheckOutcome =
  | 'ready'
  | 'not-ready'
  | 'undetermined'
  | 'connect-failed'
  | 'usage-error'
  | 'interrupted'
  | 'internal-error';
