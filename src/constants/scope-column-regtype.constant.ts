import { deepFreeze } from '../deep-freeze';

/**
 * The scope column type as `atttypid::regtype` prints it — without
 * the length modifier (`varchar(64)` is `character varying`), a domain by its own
 * name (that is, "the wrong type").
 */
export const SCOPE_COLUMN_REGTYPE = {
  uuid: 'uuid',
  text: 'text',
  bigint: 'bigint',
  integer: 'integer',
  varchar: 'character varying',
} as const;

deepFreeze(SCOPE_COLUMN_REGTYPE);
