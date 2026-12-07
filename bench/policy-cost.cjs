'use strict';
/**
 * The cost of the scope policy on reads: two identical tables of 1 000 000 rows (1000 scopes of
 * 1000 rows) with an index on the scope column, `items_off` without RLS and `items` with
 * `scopePolicySql` (context per transaction), both loaded and then `VACUUM (ANALYZE)`d, so the
 * visibility map is set before the first measurement and an Index Only Scan reads no heap pages.
 * Seven variants, each measured three ways:
 * - `serverLoop`: a PL/pgSQL loop on the server runs the variant's query 2000 times through `EXECUTE …
 *   USING` (parsed, planned and executed each time, as an unnamed statement from `pg` is), each time for
 *   a different scope with `set_config(…, true)` before it; the time per query, the median over seven
 *   rounds and the lowest and highest round. No EXPLAIN and no network: this is the number to read;
 *   the loop's own work (the scope lookup and `set_config`) is the `loop overhead` line and is in
 *   every other line alike;
 * - `explainNoTiming`: the execution time from `EXPLAIN (ANALYZE, TIMING OFF)`, 300 queries per variant;
 * - `explainTiming`: the execution time from `EXPLAIN (ANALYZE)` with its default `TIMING ON`, 300
 *   queries per variant. Timing reads the clock twice per row in every plan node, so a plan with one
 *   more node over 1000 rows (the policy's Result) looks slower than it is: kept to show by how much.
 * The variants are interleaved: every run (and every round of the loop) executes each variant once, in
 * an order rotated by the run number, so that a busy moment of the machine falls on all of them alike.
 * The plan and the row count come from `EXPLAIN (ANALYZE, TIMING OFF)`. The load average is printed
 * before and after.
 *
 * Run: `pnpm build && scripts/with-postgres.sh node bench/policy-cost.cjs`
 * (a superuser PG_TEST_URL is needed: the database and the role are created and removed;
 * `PG_TEST_IMAGE=postgres:15-alpine` picks the server, as for the test suite).
 */
const { randomUUID } = require('node:crypto');
const { loadavg } = require('node:os');
const { Client } = require('pg');
const { defineProjectScope, scopePolicySql, SCOPE_COLUMN_TYPE } = require('../dist');

const ROWS = 1_000_000;
const SCOPES = 1_000;
const RUNS = 300;
const LOOP_QUERIES = 2_000;
const LOOP_ROUNDS = 7;

const adminUrl = process.env.PG_TEST_URL;
if (!adminUrl) {
  throw new Error('PG_TEST_URL is required');
}

const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};

const planNodes = (plan) => [
  `${plan['Node Type']}${plan['Index Name'] ? ` ${plan['Index Name']}` : ''}`,
  ...(plan.Plans ?? []).flatMap(planNodes),
];

const load = () => loadavg().map((value) => Number(value.toFixed(2)));

/** One query of a variant under EXPLAIN: its plan, its rows and the server execution time. */
async function once(client, variant, projectId, timing) {
  await client.query('BEGIN');
  if (variant.context) {
    await client.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
  }
  const { rows: explained } = await client.query(
    `EXPLAIN (ANALYZE, TIMING ${timing ? 'ON' : 'OFF'}, FORMAT JSON) ${variant.text}`,
    variant.text.includes('$1') ? [projectId] : [],
  );
  await client.query('COMMIT');
  const [report] = explained[0]['QUERY PLAN'];
  return { ms: report['Execution Time'], plan: planNodes(report.Plan).join(' → '), rows: report.Plan['Actual Rows'] };
}

/**
 * The server-side loop: `queries` executions of `text` (with `$1` bound to a scope id), each for the next
 * scope, `set_config(…, true)` before each one when `context`; returns milliseconds per query. One call
 * is one statement, so one transaction: the transaction-local setting does not outlive it.
 */
const LOOP_FUNCTION = `
  CREATE FUNCTION bench_loop(query_text text, with_context boolean, queries int, first_scope int)
  RETURNS double precision LANGUAGE plpgsql AS $loop$
  DECLARE
    started timestamptz;
    scope_id uuid;
  BEGIN
    started := clock_timestamp();
    FOR i IN 0 .. queries - 1 LOOP
      SELECT id INTO scope_id FROM projects WHERE n = 1 + (((first_scope + i) * 7919) % ${SCOPES});
      IF with_context THEN
        PERFORM set_config('app.project_id', scope_id::text, true);
      END IF;
      IF query_text <> '' THEN
        EXECUTE query_text USING scope_id;
      END IF;
    END LOOP;
    RETURN extract(epoch FROM clock_timestamp() - started) * 1000 / queries;
  END
  $loop$`;

const summary = (times) => ({
  medianMs: Number(quantile(times, 0.5).toFixed(4)),
  p95Ms: Number(quantile(times, 0.95).toFixed(4)),
});

async function main() {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const name = `bench_${suffix}`;
  const role = `bench_app_${suffix}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'app' NOSUPERUSER NOBYPASSRLS`);
  await admin.query(`CREATE DATABASE ${name} OWNER ${role}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  url.username = role;
  url.password = 'app';
  const app = new Client({ connectionString: url.toString() });
  await app.connect();
  try {
    const { rows: version } = await app.query('SHOW server_version');
    console.log(
      JSON.stringify({
        server: version[0].server_version,
        rows: ROWS,
        scopes: SCOPES,
        runs: RUNS,
        loopQueries: LOOP_QUERIES,
        loopRounds: LOOP_ROUNDS,
        loadavg: load(),
      }),
    );
    await app.query(`
      CREATE TABLE projects AS
        SELECT n, (lpad(to_hex(n), 8, '0') || '-0000-4000-8000-000000000000')::uuid AS id FROM generate_series(1, ${SCOPES}) n;
      CREATE TABLE items (id bigserial PRIMARY KEY, project_id uuid NOT NULL, body text NOT NULL);
      INSERT INTO items (project_id, body)
        SELECT p.id, md5(g::text) FROM generate_series(1, ${ROWS}) g JOIN projects p ON p.n = 1 + (g % ${SCOPES});
      CREATE INDEX items_project_id ON items (project_id);
      CREATE TABLE items_off (id bigint PRIMARY KEY, project_id uuid NOT NULL, body text NOT NULL);
      INSERT INTO items_off SELECT * FROM items ORDER BY id;
      CREATE INDEX items_off_project_id ON items_off (project_id);
      CREATE UNIQUE INDEX projects_n ON projects (n);
    `);
    // VACUUM cannot run inside the multi-statement query above (an implicit transaction).
    await app.query('VACUUM (ANALYZE) items');
    await app.query('VACUUM (ANALYZE) items_off');
    await app.query('VACUUM (ANALYZE) projects');
    const scope = defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables: ['items'],
    });
    await app.query(scopePolicySql(scope));
    const { rows: projects } = await app.query('SELECT id::text AS id FROM projects ORDER BY n');
    const pick = (run) => projects[(run * 7919) % projects.length].id;

    const variants = [
      { label: 'RLS off, count, WHERE', text: 'SELECT count(*) FROM items_off WHERE project_id = $1' },
      {
        label: 'RLS off, page 50, WHERE',
        text: 'SELECT * FROM items_off WHERE project_id = $1 ORDER BY id LIMIT 50',
      },
      { label: 'policy, count, WHERE', text: 'SELECT count(*) FROM items WHERE project_id = $1', context: true },
      {
        label: 'policy, page 50, WHERE',
        text: 'SELECT * FROM items WHERE project_id = $1 ORDER BY id LIMIT 50',
        context: true,
      },
      { label: 'policy, count, WITHOUT WHERE (forgotten)', text: 'SELECT count(*) FROM items', context: true },
      {
        label: 'policy, page 50, WITHOUT WHERE (forgotten)',
        text: 'SELECT * FROM items ORDER BY id LIMIT 50',
        context: true,
      },
      { label: 'policy, count, WITHOUT context', text: 'SELECT count(*) FROM items' },
    ];
    // The loop executes the text as is: `$1` there is the parameter of EXECUTE … USING.
    const loopVariants = [{ label: 'loop overhead: scope lookup and set_config, no query', text: '', context: true }, ...variants];
    await app.query(LOOP_FUNCTION);
    const results = variants.map(() => ({ timing: [], noTiming: [], plan: '', rows: -1 }));
    for (let run = 0; run < RUNS; run += 1) {
      for (let k = 0; k < variants.length; k += 1) {
        const index = (run + k) % variants.length;
        const planned = await once(app, variants[index], pick(run), false);
        results[index].noTiming.push(planned.ms);
        results[index].plan = planned.plan;
        results[index].rows = planned.rows;
        results[index].timing.push((await once(app, variants[index], pick(run), true)).ms);
      }
    }
    const loops = loopVariants.map(() => []);
    for (let round = 0; round < LOOP_ROUNDS; round += 1) {
      for (let k = 0; k < loopVariants.length; k += 1) {
        const index = (round + k) % loopVariants.length;
        const variant = loopVariants[index];
        const { rows } = await app.query('SELECT bench_loop($1, $2, $3, $4) AS ms', [
          variant.text,
          variant.context === true,
          LOOP_QUERIES,
          round * LOOP_QUERIES,
        ]);
        loops[index].push(rows[0].ms);
      }
    }
    for (const [index, variant] of loopVariants.entries()) {
      const result = index === 0 ? null : results[index - 1];
      const loop = [...loops[index]].sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          label: variant.label,
          ...(result === null ? {} : { plan: result.plan, rows: result.rows }),
          serverLoop: {
            perQueryMs: Number(quantile(loop, 0.5).toFixed(4)),
            lowestRoundMs: Number(loop[0].toFixed(4)),
            highestRoundMs: Number(loop[loop.length - 1].toFixed(4)),
          },
          ...(result === null
            ? {}
            : { explainNoTiming: summary(result.noTiming), explainTiming: summary(result.timing) }),
        }),
      );
    }
    console.log(JSON.stringify({ loadavg: load() }));
  } finally {
    await app.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
