import { deepFreeze } from '../deep-freeze';

/** SQLSTATE codes by which the package makes decisions. */
export const SQL_STATE = {
  /** The transaction is aborted by an error: COMMIT becomes a rollback. */
  inFailedTransaction: '25P02',
} as const;

deepFreeze(SQL_STATE);
