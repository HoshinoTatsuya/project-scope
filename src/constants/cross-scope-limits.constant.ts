import { deepFreeze } from '../deep-freeze';

/** Bounds of a cross-scope access reason: "x" is not a reason, a novel is not a transaction parameter. */
export const CROSS_SCOPE_LIMITS = {
  MIN_REASON_LENGTH: 10,
  MAX_REASON_LENGTH: 1_000,
} as const;

deepFreeze(CROSS_SCOPE_LIMITS);
