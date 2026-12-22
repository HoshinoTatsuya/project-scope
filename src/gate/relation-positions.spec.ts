import { fromClauseNames } from './from-clause-names';
import { relationPositions } from './relation-positions';
import { viewSources } from './view-sources';

const changed = (sql: string): string[] =>
  relationPositions(sql)
    .filter(({ changedBy }) => changedBy !== null)
    .map(({ name, changedBy }) => `${changedBy} ${name}`);

describe('relationPositions', () => {
  it.each<[string, string[]]>([
    ['SELECT 1 FROM a JOIN b ON a.id = b.id, items', ['a', 'b', 'items']],
    ['SELECT 1 FROM (SELECT 1 WHERE true) a, items', ['items']],
    ['SELECT 1 FROM a, LATERAL (SELECT 1 FROM b WHERE b.x = a.x) l, app.items AS i', ['a', 'b', 'app.items']],
    ['SELECT i.id FROM (public.items i JOIN public.b ON ((b.id = i.id)))', ['items', 'b']],
    ['SELECT 1 FROM ONLY items * , b', ['items', 'b']],
    ['TABLE items', ['items']],
    ['SELECT 1 FROM a UNION SELECT 1 FROM b ORDER BY items', ['a', 'b']],
    ['SELECT 1 FROM a JOIN b USING (items)', ['a', 'b']],
    ['SELECT 1 FROM a WHERE x IN (SELECT y FROM "Items")', ['a', 'Items']],
    ["SELECT ' FROM items ' FROM a", ['a']],
    ['SELECT 1 FROM a WHERE x IS DISTINCT FROM items', ['a']],
    ['SELECT 1 FROM a WHERE x IS NOT DISTINCT FROM items', ['a']],
    ["SELECT extract('' FROM items), substring(items FROM items), trim(both FROM items) FROM a", ['a']],
    ['SELECT items, count(items) FROM a GROUP BY id, items FOR UPDATE OF items', ['a']],
    ['SELECT 1 FROM generate_series(1, 2) AS items (items), b', ['b']],
    ['DELETE FROM a USING b, items WHERE true', ['a', 'b', 'items']],
    ['MERGE INTO a USING (b JOIN items ON true) ON a.id = b.id', ['a', 'b', 'items']],
  ])('%s', (sql, names) => {
    expect(fromClauseNames(sql)).toEqual(names);
  });

  it.each<[string, string[]]>([
    ['UPDATE ONLY a SET items = 0 FROM b', ['UPDATE a']],
    [
      'INSERT INTO a (id, items) SELECT id, items FROM b ON CONFLICT (id) DO UPDATE SET items = 1',
      ['INSERT a'],
    ],
    ['DELETE FROM a WHERE id NOT IN (SELECT id FROM b)', ['DELETE a']],
    ['WITH gone AS (DELETE FROM a RETURNING *) INSERT INTO c SELECT * FROM gone', ['DELETE a', 'INSERT c']],
    [
      'MERGE INTO a USING b ON true WHEN MATCHED THEN UPDATE SET x = 1 WHEN NOT MATCHED THEN DELETE',
      ['MERGE a'],
    ],
    ['SELECT 1 FROM a FOR NO KEY UPDATE', []],
  ])('what a statement changes: %s', (sql, targets) => {
    expect(changed(sql)).toEqual(targets);
  });

  it('viewSources: without the names of WITH queries', () => {
    expect(
      viewSources(
        'WITH RECURSIVE one AS (SELECT 1 FROM a), two (x) AS MATERIALIZED (SELECT 1 FROM one) SELECT 1 FROM two, b',
      ),
    ).toEqual(['a', 'b']);
  });
});
