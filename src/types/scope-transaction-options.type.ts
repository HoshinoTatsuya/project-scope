import type { TransactionOptions } from '@hoshinotatsuya/pg-runtime';

/**
 * The pg-runtime transaction options except `nested`: nesting is decided by the scope
 * (the same scope on the same pool is a savepoint, another one is a refusal).
 * `localSettings` with the scope parameter is a refusal: the scope value is set only by
 * the `scopeId` argument. `resetSession` is only `true`: turning off the connection cleanup
 * means handing the state of one scope to another (`false` is rejected by the
 * types and the runtime).
 */
export type ScopeTransactionOptions = Omit<TransactionOptions, 'nested' | 'resetSession'> & {
  readonly resetSession?: true;
};
