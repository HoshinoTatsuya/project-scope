import { deepFreeze } from '../deep-freeze';

/** The SQL verbs that a finding about a routine asks for in its body, next to the right of the role. */
export const CODE_VERBS = ['delete', 'update', 'merge', 'truncate', 'copy', 'cascade'] as const;

deepFreeze(CODE_VERBS);
