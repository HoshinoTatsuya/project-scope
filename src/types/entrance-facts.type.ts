import type { ChangeEvent } from './change-event.type';

/** An enabled trigger or a function in the query of a view, per event (`entranceFacts`). */
export interface EntranceFacts {
  how: 'trigger' | 'view';
  relation: string;
  event: ChangeEvent;
  routine: string;
  /** The columns of `UPDATE OF`: a change of others does not fire the trigger; null means any. */
  columns: string[] | null;
  /** A row trigger; a statement trigger of a partition is not fired by a change of the parent. */
  per_row: boolean;
  /** A BEFORE trigger: it runs inside the statement that makes the change. */
  before: boolean;
  /** The server runs the AFTER triggers of a foreign key action as the table owner (Postgres 18+). */
  owner_after: boolean;
}
