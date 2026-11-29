import { deepFreeze } from '../deep-freeze';

export const MIGRATION_SCOPE_LIMITS = {
  /** The minimum length of an allowance reason: "legacy" explains nothing. */
  MIN_REASON_LENGTH: 20,
} as const;

deepFreeze(MIGRATION_SCOPE_LIMITS);
