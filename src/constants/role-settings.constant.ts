import { deepFreeze } from '../deep-freeze';

/**
 * Parameters that switch the transaction role: in the `localSettings` of a scope work they are a refusal.
 * A role that the application role is a member of could carry other policies.
 */
export const ROLE_SETTINGS = ['role', 'session_authorization'] as const;

deepFreeze(ROLE_SETTINGS);
