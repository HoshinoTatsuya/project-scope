import { deepFreeze } from '../deep-freeze';

/**
 * The layout of the migrations directory — which tool applies them. It determines
 * the composition (what is applied at all) and the order; guessing it from file names
 * is not possible: string sorting puts Flyway `V10__` before `V2__`, and a file
 * outside the drizzle journal is not applied at all.
 */
export const MIGRATION_LAYOUT = {
  /** drizzle-kit: `meta/_journal.json` (composition and order come from the journal) or directories `<time>_name/migration.sql`. */
  drizzle: 'drizzle',
  /**
   * Flyway: the whole tree; `V<version>__name.sql` (the suffix in any case) by
   * version, `R__name.sql` after them by description; `U<version>__` (undo) is not
   * applied; a repeated version is a refusal.
   */
  flyway: 'flyway',
  /** golang-migrate: the top level, `<number>_name.up.<any extension>` by number; `*.down.*` is not applied. */
  golangMigrate: 'golang-migrate',
  /** dbmate: the top level, `<digits>….sql` by the file name as a string, only the `-- migrate:up` section. */
  dbmate: 'dbmate',
} as const;

deepFreeze(MIGRATION_LAYOUT);
