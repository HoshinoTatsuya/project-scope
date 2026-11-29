import { deepFreeze } from '../deep-freeze';

export const SCOPE_READY_LIMITS = {
  /** The default check ceiling: startup does not hang on a busy pool or a catalog lock. */
  DEFAULT_TIMEOUT_MS: 30_000,
  /** The largest ceiling: a Node timer longer than 2^31−1 ms fires immediately. */
  MAX_TIMEOUT_MS: 2_147_483_647,
} as const;

deepFreeze(SCOPE_READY_LIMITS);
