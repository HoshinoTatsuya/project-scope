import type { TransactionOptions } from '@hoshinotatsuya/pg-runtime';

import { deepFreeze } from '../deep-freeze';

/**
 * Every option of pg-runtime's `transactionKeepingFailure`. The record type keeps the list complete: an option
 * added to `TransactionOptions` and missing here does not compile.
 */
export const TRANSACTION_OPTION_NAMES: Readonly<Record<keyof TransactionOptions, true>> = {
  wrapFailure: true,
  isolationLevel: true,
  readOnly: true,
  deferrable: true,
  lockTimeoutMs: true,
  statementTimeoutMs: true,
  idleInTransactionTimeoutMs: true,
  retry: true,
  signal: true,
  localSettings: true,
  resetAppSettings: true,
  nested: true,
  rollbackTimeoutMs: true,
  resetSession: true,
  sessionBaseline: true,
  transactionPooler: true,
  sessionStateCheck: true,
  observer: true,
};

deepFreeze(TRANSACTION_OPTION_NAMES);
