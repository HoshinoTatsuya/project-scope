import { deepFreeze } from '../deep-freeze';

/**
 * The scope column type. The context value is cast to it in the policy
 * (`NULLIF(current_setting(…), '')::<type>`), and the column in the database must be
 * of exactly this type: otherwise the comparison would go through an implicit cast, and
 * the startup check would compare the policy with another expression.
 */
export const SCOPE_COLUMN_TYPE = {
  uuid: 'uuid',
  text: 'text',
  bigint: 'bigint',
  integer: 'integer',
  /** `varchar(n)` of any length (Prisma `String`): the comparison goes as text. */
  varchar: 'varchar',
} as const;

deepFreeze(SCOPE_COLUMN_TYPE);
