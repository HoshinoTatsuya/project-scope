'use strict';
/**
 * The cost of the scope policy on reads: two identical tables of 1 000 000 rows (1000 scopes of
 * 1000 rows) with an index on the scope column, `items_off` without RLS and `items` with
 * `scopePolicySql` (context per transaction), both loaded and then `VACUUM (ANALYZE)`d, so the
 * visibility map is set before the first measurement and an Index Only Scan reads no heap pages.
 * Seven variants, the plan and the server execution time (`EXPLAIN (ANALYZE)`), the median and p95
 * over 300 queries each, each for a different scope (`(run * 7919) % 1000`). The variants are
 * interleaved: every run executes each variant once, in an order rotated by the run number, so
 * that a busy moment of the machine falls on all of them alike. The load average is printed
 * before and after.
 *
 * Run: `pnpm build && scripts/with-postgres.sh node bench/policy-cost.cjs`
 * (a superuser PG_TEST_URL is needed: the database and the role are created and removed).
 */
const { randomUUID } = require('node:crypto');
const { loadavg } = require('node:os');
const { Client } = require('pg');
const { defineProjectScope, scopePolicySql, SCOPE_COLUMN_TYPE } = require('../dist');

const ROWS = 1_000_000;
const SCOPES = 1_000;
const RUNS = 300;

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

/** One query of a variant: its plan, its rows and the server execution time. */
async function once(client, variant, projectId) {
  await client.query('BEGIN');
  if (variant.context) {
    await client.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
  }
  const { rows: explained } = await client.query(
    `EXPLAIN (ANALYZE, FORMAT JSON) ${variant.text}`,
    variant.text.includes('$1') ? [projectId] : [],
  );
  await client.query('COMMIT');
  const [report] = explained[0]['QUERY PLAN'];
  return { ms: report['Execution Time'], plan: planNodes(report.Plan).join(' → '), rows: report.Plan['Actual Rows'] };
}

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
      JSON.stringify({ server: version[0].server_version, rows: ROWS, scopes: SCOPES, runs: RUNS, loadavg: load() }),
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
    `);
    // VACUUM cannot run inside the multi-statement query above (an implicit transaction).
    await app.query('VACUUM (ANALYZE) items');
    await app.query('VACUUM (ANALYZE) items_off');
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
    const results = variants.map(() => ({ times: [], plan: '', rows: -1 }));
    for (let run = 0; run < RUNS; run += 1) {
      for (let k = 0; k < variants.length; k += 1) {
        const index = (run + k) % variants.length;
        const result = await once(app, variants[index], pick(run));
        results[index].times.push(result.ms);
        results[index].plan = result.plan;
        results[index].rows = result.rows;
      }
    }
    for (const [index, variant] of variants.entries()) {
      const { times, plan, rows } = results[index];
      console.log(
        JSON.stringify({
          label: variant.label,
          plan,
          rows,
          medianMs: Number(quantile(times, 0.5).toFixed(3)),
          p95Ms: Number(quantile(times, 0.95).toFixed(3)),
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
