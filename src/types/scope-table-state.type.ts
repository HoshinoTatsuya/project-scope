/** The state of a table by the migrations read up to this point. */
export interface ScopeTableState {
  /** There is the scope column. */
  scoped: boolean;
  rls: boolean;
  force: boolean;
  policy: boolean;
  /** The protection was already complete at the end of some migration: removing it further on is a violation. */
  protectedOnce: boolean;
  /** A foreign table: it has no RLS at all. */
  foreign: boolean;
  /** Known only from `ALTER TABLE IF EXISTS`: the table may not exist, and then the statement did nothing. */
  assumed: boolean;
}
