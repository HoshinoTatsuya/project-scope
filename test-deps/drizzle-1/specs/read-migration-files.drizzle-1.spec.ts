import { readMigrationFiles as readMigrationFilesOfDrizzle } from 'drizzle-orm/migrator';

import { MIGRATION_LAYOUT } from '../../../src/constants/migration-layout.constant';
import { readMigrationFiles } from '../../../src/gate/read-migration-files';
import { drizzleJournalText as journal } from '../../../src/testing/drizzle-journal-text';
import { DRIZZLE_LINE } from '../../../src/testing/drizzle-line';
import { withMigrationDirectory as withDirectory } from '../../../src/testing/with-migration-directory';

/**
 * The drizzle-kit 1.0 layout (a directory `<time>_<name>/migration.sql` per migration) against
 * drizzle-orm 1.0's own reader: the gate reads the same migrations in the same order. The 0.45
 * counterpart (the journal layout) is src/gate/read-migration-files.drizzle-045.spec.ts.
 */
describe('readMigrationFiles against the drizzle-orm 1.0 reader', () => {
  it('this run loads drizzle-orm 1.0', () => {
    expect(DRIZZLE_LINE).toBe('1');
  });

  it('the directories: the same composition and order as drizzle-orm 1.0, including names drizzle compares with localeCompare', () => {
    const files = {
      '20261116000000_b/migration.sql': 'SELECT 3;',
      '20261115000000_B/migration.sql': 'SELECT 2;',
      '20261115000000_a/migration.sql': 'SELECT 1;',
      '20261115000000_a/snapshot.json': '{}',
    };
    withDirectory(files, (dir) => {
      const ours = readMigrationFiles(dir, MIGRATION_LAYOUT.drizzle).map((file) => file.name);
      const theirs = readMigrationFilesOfDrizzle({ migrationsFolder: dir }).map(
        (migration) => `${migration.name}/migration.sql`,
      );
      expect(ours).toEqual([
        '20261115000000_a/migration.sql',
        '20261115000000_B/migration.sql',
        '20261116000000_b/migration.sql',
      ]);
      expect(theirs).toEqual(ours);
    });
  });

  it('a journal directory is the 0.x layout: the gate reads it by the journal, drizzle-orm 1.0 refuses it loudly', () => {
    withDirectory({ 'meta/_journal.json': journal('0000_a'), '0000_a.sql': 'SELECT 1;' }, (dir) => {
      expect(readMigrationFiles(dir).map((file) => file.name)).toEqual(['0000_a.sql']);
      expect(() => readMigrationFilesOfDrizzle({ migrationsFolder: dir })).toThrow('drizzle-kit up');
    });
  });
});
