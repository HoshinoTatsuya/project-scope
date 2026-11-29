import { describe, expect, it } from '@jest/globals';

import type { ScopeCoverageOptions } from '../types/scope-coverage-options.type';
import { evaluateScopeCoverage } from './evaluate-scope-coverage';

/**
 * The gate for jest: one call per scope in the project's spec. The checks:
 * the sample did not degenerate (schema tables, migrations, scope tables — not fewer than the
 * thresholds) AND zero violations. The first without the second is "checked" about an empty
 * set, the second without the first is the same.
 */
export function scopeCoverageGate(options: ScopeCoverageOptions): void {
  describe(`scope coverage ${options.scope.setting}`, () => {
    const report = evaluateScopeCoverage(options);

    it('the sample did not degenerate: the schema, the migrations and the scope tables were found', () => {
      expect(report.schemaTables).toBeGreaterThanOrEqual(options.minSchemaTables ?? 1);
      expect(report.migrations).toBeGreaterThanOrEqual(options.minMigrations ?? 1);
      expect(report.scopedInSchema.length).toBeGreaterThan(0);
      expect(report.scopedInMigrations.length).toBeGreaterThan(0);
    });

    it('each table with the scope column is in the list and under RLS from the migration that created it', () => {
      expect(report.violations).toEqual([]);
    });
  });
}
