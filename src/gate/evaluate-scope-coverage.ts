import type { ScopeCoverageOptions } from '../types/scope-coverage-options.type';
import type { ScopeCoverageReport } from '../types/scope-coverage-report.type';
import { migrationScopeViolations } from './migration-scope-violations';
import { readMigrationFiles } from './read-migration-files';
import { schemaScopeViolations } from './schema-scope-violations';

/**
 * Scope coverage: the schema against the list and the migrations against the protection schema (see both parsers).
 * Fewer schema tables or migrations than `minSchemaTables` and `minMigrations` is a violation too: "nothing wrong" about
 * an empty set is not an answer.
 */
export function evaluateScopeCoverage(options: ScopeCoverageOptions): ScopeCoverageReport {
  const files =
    typeof options.migrations === 'string'
      ? readMigrationFiles(options.migrations, options.migrationLayout)
      : options.migrations;
  const schema = schemaScopeViolations(options.scope, options.schema, options);
  const migrations = migrationScopeViolations(options.scope, files, options);
  // An allowance is "extra" only if it was needed by NEITHER gate; a reason
  // shorter than the threshold is one entry, not one from each gate.
  const usedSomewhere = new Set([...schema.usedNotScoped, ...migrations.usedNotScoped]);
  const needless = (violation: string): boolean =>
    [...usedSomewhere].some((name) => violation === `notScoped.${name}: not needed — remove the entry`);
  const degenerate = [
    { found: schema.tables.length, minimum: options.minSchemaTables ?? 1, what: 'tables in the schema' },
    { found: files.length, minimum: options.minMigrations ?? 1, what: 'migrations' },
  ]
    .filter(({ found, minimum }) => !(found >= minimum))
    .map(
      ({ found, minimum, what }) => `the sample degenerated: ${found} ${what}, expected at least ${minimum}`,
    );
  return {
    violations: [
      ...degenerate,
      ...new Set(
        [...schema.violations, ...migrations.violations].filter((violation) => !needless(violation)),
      ),
    ],
    schemaTables: schema.tables.length,
    migrations: files.length,
    scopedInSchema: schema.scopedTables,
    scopedInMigrations: migrations.scopedTables,
  };
}
