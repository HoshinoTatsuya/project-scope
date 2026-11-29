import { readMigrationFiles as readMigrationFilesOfDrizzle } from 'drizzle-orm/migrator';

import { drizzleJournalText as journal } from '../testing/drizzle-journal-text';
import { DRIZZLE_LINE } from '../testing/drizzle-line';
import { withMigrationDirectory as withDirectory } from '../testing/with-migration-directory';
import { readMigrationFiles } from './read-migration-files';

/**
 * The drizzle-kit journal layout against drizzle-orm 0.45's own reader. drizzle-orm 1.0 refuses
 * every journal directory ("run drizzle-kit up"), so the 1.0 run leaves this file out
 * (`*.drizzle-045.*`); its counterpart is test-deps/drizzle-1/specs/read-migration-files.drizzle-1.spec.ts.
 */
const names = (dir: string): string[] => readMigrationFiles(dir).map((file) => file.name);

describe('readMigrationFiles against the drizzle-orm 0.45 reader', () => {
  it('this run loads drizzle-orm 0.45', () => {
    expect(DRIZZLE_LINE).toBe('0.45');
  });

  it('a drizzle journal with a BOM or not JSON is a refusal with a reason (as drizzle-orm, which refuses on it too), not a raw SyntaxError', () => {
    for (const [text, why] of [
      [`\ufeff${journal('0000_a')}`, /BOM.*drizzle-orm refuses on it/],
      ['{"entries": [', /meta\/_journal\.json — not JSON/],
    ] as const) {
      withDirectory({ 'meta/_journal.json': text, '0000_a.sql': 'SELECT 1;' }, (dir) => {
        expect(() => names(dir)).toThrow(why);
        // The tool itself refuses on the same journal: the gate does not accept what drizzle-orm will not apply.
        expect(() => readMigrationFilesOfDrizzle({ migrationsFolder: dir })).toThrow(SyntaxError);
      });
    }
    // A twin: the same journal without a BOM is read.
    withDirectory({ 'meta/_journal.json': journal('0000_a'), '0000_a.sql': 'SELECT 1;' }, (dir) => {
      expect(names(dir)).toEqual(['0000_a.sql']);
      expect(readMigrationFilesOfDrizzle({ migrationsFolder: dir })).toHaveLength(1);
    });
  });
});
