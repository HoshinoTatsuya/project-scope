import type { MigrationFile } from './migration-file.type';
import type { MigrationLayout } from './migration-layout.type';
import type { MigrationScopeOptions } from './migration-scope-options.type';
import type { ProjectScope } from './project-scope.type';
import type { SchemaScopeOptions } from './schema-scope-options.type';

export interface ScopeCoverageOptions extends MigrationScopeOptions, SchemaScopeOptions {
  readonly scope: ProjectScope;
  /** The export of a drizzle schema module (`import * as schema`) or an array of them. */
  readonly schema: unknown;
  /** The migrations directory (see `migrationLayout`) or a ready list in the order of application. */
  readonly migrations: string | readonly MigrationFile[];
  /**
   * The layout of the `migrations` directory (`MIGRATION_LAYOUT`). Not set means drizzle
   * if there is `meta/_journal.json`, otherwise a refusal: the order and the composition of migrations
   * are decided by the tool, not by sorting names.
   */
  readonly migrationLayout?: MigrationLayout;
  /** The lower bound of the schema table sample (1 by default): "zero violations" on an empty schema means nothing. */
  readonly minSchemaTables?: number;
  /** The lower bound of the number of migrations (1 by default). */
  readonly minMigrations?: number;
}
