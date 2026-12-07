'use strict';
/**
 * What the session probe of the pooler mode costs, part by part. `withScope(…, { transactionPooler: true })`
 * sends pg-runtime's session probe together with BEGIN and together with COMMIT; through PgBouncer that mode
 * commits about 2.7 times fewer transactions per second than a transaction by hand
 * (withscope-pooler-throughput.cjs). This splits the probe into the columns of its select list (the text is
 * read from the installed pg-runtime and split at its top-level commas, not copied) and times each column
 * as its own `SELECT`, next to the whole probe and to `SELECT 1`.
 *
 * Each line is a PL/pgSQL loop on the server that runs the statement 2000 times through `EXECUTE` (no
 * network, no EXPLAIN), under an application role without superuser rights; seven rounds, the lines
 * interleaved and rotated per round; the time per call is the median over the rounds, with the lowest and
 * highest round. The load average is printed before and after.
 *
 * Run: `pnpm build && scripts/with-postgres.sh node bench/session-probe-parts.cjs`
 * (a superuser PG_TEST_URL is needed: the database and the role are created and removed;
 * `PG_TEST_IMAGE=postgres:15-alpine` picks the server).
 */
const { randomUUID } = require('node:crypto');
const { loadavg } = require('node:os');
const { dirname, join } = require('node:path');
const { Client } = require('pg');

/** pg-runtime does not export it: read from its build, next to the resolved entry. */
const { SESSION_PROBE_SQL } = require(
  join(dirname(require.resolve('@hoshinotatsuya/pg-runtime')), 'constants', 'session-probe.constant.js'),
);

const CALLS = 2_000;
const ROUNDS = 7;

const adminUrl = process.env.PG_TEST_URL;
if (!adminUrl) {
  throw new Error('PG_TEST_URL is required');
}

const load = () => loadavg().map((value) => Number(value.toFixed(2)));

/** The select list of `SELECT a AS x, b AS y …` split at top-level commas (parentheses, brackets, quotes). */
function selectList(text) {
  const body = text.trim().replace(/^SELECT\s+/i, '');
  const items = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      items.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  items.push(body.slice(start).trim());
  return items.map((item) => {
    const alias = /\sAS\s+([a-z_]+)$/i.exec(item);
    if (alias === null) {
      throw new Error(`a column of the probe without an alias: ${item}`);
    }
    return { label: alias[1], text: `SELECT ${item}` };
  });
}

const LOOP_FUNCTION = `
  CREATE FUNCTION probe_loop(query_text text, calls int) RETURNS double precision LANGUAGE plpgsql AS $loop$
  DECLARE
    started timestamptz;
  BEGIN
    started := clock_timestamp();
    FOR i IN 1 .. calls LOOP
      EXECUTE query_text;
    END LOOP;
    RETURN extract(epoch FROM clock_timestamp() - started) * 1000 / calls;
  END
  $loop$`;

async function main() {
  const parts = selectList(SESSION_PROBE_SQL);
  const expected = ['setting', 'role', 'temporary_object', 'holdable_cursor', 'prepared_statement', 'listen_channel', 'advisory_lock'];
  if (parts.map((part) => part.label).join() !== expected.join()) {
    throw new Error(`the probe of the installed pg-runtime has other columns: ${parts.map((part) => part.label).join(', ')}`);
  }
  const lines = [{ label: 'the whole probe', text: SESSION_PROBE_SQL }, ...parts, { label: 'SELECT 1', text: 'SELECT 1' }];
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
    const { rows: settings } = await app.query('SELECT count(*)::int AS count FROM pg_catalog.pg_settings');
    const runtime = require('@hoshinotatsuya/pg-runtime/package.json');
    console.log(
      JSON.stringify({
        server: version[0].server_version,
        pgRuntime: runtime.version,
        serverSettings: settings[0].count,
        calls: CALLS,
        rounds: ROUNDS,
        loadavg: load(),
      }),
    );
    await app.query(LOOP_FUNCTION);
    const times = lines.map(() => []);
    for (let round = 0; round < ROUNDS; round += 1) {
      for (let k = 0; k < lines.length; k += 1) {
        const index = (round + k) % lines.length;
        const { rows } = await app.query('SELECT probe_loop($1, $2) AS ms', [lines[index].text, CALLS]);
        times[index].push(rows[0].ms);
      }
    }
    const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const whole = median(times[0]);
    for (const [index, line] of lines.entries()) {
      const sorted = [...times[index]].sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          part: line.label,
          perCallMs: Number(median(sorted).toFixed(4)),
          lowestRoundMs: Number(sorted[0].toFixed(4)),
          highestRoundMs: Number(sorted[sorted.length - 1].toFixed(4)),
          shareOfWholeProbe: `${Math.round((median(sorted) / whole) * 100)}%`,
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
