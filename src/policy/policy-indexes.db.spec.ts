import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { defineProjectScope } from '../scope/define-project-scope';
import { describeDb } from '../testing/describe-db';
import { PROJECT } from '../testing/project.constant';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import { scopePolicySql } from './scope-policy-sql';

/** What the README says about indexes under a policy, by the plans of a real server. */
describeDb('indexes under the scope policy [PG_TEST_URL required]', () => {
  const scope = defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables: ['people'],
  });
  let database: ScopeTestDatabase;

  beforeAll(async () => {
    database = await createScopeTestDatabase();
    await database.app.query(`
      CREATE TYPE mood AS ENUM ('calm', 'loud');
      CREATE TABLE people (id int NOT NULL, price numeric NOT NULL, mood mood NOT NULL, codes int[] NOT NULL, project_id uuid NOT NULL, email text NOT NULL, name text NOT NULL, tags jsonb NOT NULL, words tsvector NOT NULL);
      INSERT INTO people SELECT i, i, CASE WHEN i = 7 THEN 'loud' ELSE 'calm' END::mood, ARRAY[i], '${PROJECT.a}', 'u' || i || '@x.test', 'n' || i, jsonb_build_object('n', i), to_tsvector('simple', 'w' || i)
        FROM generate_series(1, 2000) i;
      CREATE INDEX people_id ON people (id);
      CREATE INDEX people_price ON people (price);
      CREATE INDEX people_mood ON people (mood);
      CREATE INDEX people_codes ON people (codes);
      CREATE INDEX people_json ON people (tags);
      CREATE INDEX people_email ON people (email);
      CREATE INDEX people_lower ON people (lower(email));
      CREATE INDEX people_like ON people (name text_pattern_ops);
      CREATE INDEX people_tags ON people USING gin (tags);
      CREATE INDEX people_words ON people USING gin (words);
    `);
    await database.app.query('ANALYZE people');
  });
  afterAll(async () => {
    await database?.drop();
  });

  /** The indexes the plan uses for a condition, sequential scans being the last resort. */
  const indexesFor = async (condition: string): Promise<string[]> => {
    const client = await database.app.connect();
    try {
      await client.query(`BEGIN; SET LOCAL enable_seqscan = off; SET LOCAL app.project_id = '${PROJECT.a}'`);
      const { rows } = await client.query(`EXPLAIN (FORMAT JSON) SELECT * FROM people WHERE ${condition}`);
      return [...JSON.stringify(rows).matchAll(/"Index Name":"(\w+)"/g)].map((match) => match[1] ?? '');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };

  it('a condition with a function that is not LEAKPROOF loses its index to the policy, = of the simple types keeps it', async () => {
    const conditions = {
      people_id: 'id = 7',
      people_price: 'price = 7',
      people_mood: "mood = 'loud'",
      people_codes: 'codes = ARRAY[7]',
      people_json: `tags = '{"n": 7}'`,
      people_email: "email = 'u7@x.test'",
      people_lower: "lower(email) = 'u7@x.test'",
      people_like: "name LIKE 'n77%'",
      people_tags: `tags @> '{"n": 7}'`,
      people_words: "words @@ to_tsquery('simple', 'w7')",
    };
    const used = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(conditions).map(async ([index, sql]) => [
            index,
            (await indexesFor(sql)).includes(index),
          ]),
        ),
      );
    // Without the policy each index serves its condition: a missing one below is the work of the policy.
    expect(await used()).toEqual({
      people_id: true,
      people_price: true,
      people_mood: true,
      people_codes: true,
      people_json: true,
      people_email: true,
      people_lower: true,
      people_like: true,
      people_tags: true,
      people_words: true,
    });
    await database.app.query(scopePolicySql(scope));
    expect(await used()).toEqual({
      people_id: true,
      people_price: false,
      people_mood: false,
      people_codes: false,
      people_json: false,
      people_email: true,
      people_lower: false,
      people_like: false,
      people_tags: false,
      people_words: false,
    });
  });
});
