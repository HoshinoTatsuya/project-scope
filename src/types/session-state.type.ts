/** What the check reads about its session before judging anything. */
export interface SessionState {
  /** `pg_backend_pid()`: the same at the start and at the end, or the calls went to different sessions. */
  readonly pid: number;
  /** `now()` as text: equal in two consecutive statements only inside one transaction. */
  readonly at: string;
  readonly currentUser: string;
  readonly sessionUser: string;
  readonly serverVersionNum: number;
}
