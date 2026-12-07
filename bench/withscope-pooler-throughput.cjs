'use strict';
/**
 * Throughput behind PgBouncer in transaction mode: a transaction written by hand against `withScope`
 * with `transactionPooler: true`, with N clients at once. The pooler mode reads a session probe
 * together with BEGIN and together with COMMIT (`pg_settings`, `pg_depend`, `pg_cursors`,
 * `pg_prepared_statements`, `pg_listening_channels()`, `pg_locks`); this measures what that costs
 * when many transactions run at the same time, which a single connection does not show.
 *
 * One query of work, a `select` of one scope's rows (2 rows of 3), as in withscope-cost.cjs. Five
 * variants: drizzle's `db.transaction` written by hand, `withScope` with `transactionPooler: true`, and
 * the same with `sessionStateCheck: false` (pg-runtime's text filter without the session probe; the scope
 * settings are still reset before COMMIT), all three through drizzle; and the same hand-written
 * transaction on a bare `pg` client, without and with pg-runtime's session probe sent together with BEGIN
 * and with COMMIT (the probe text is read from the installed pg-runtime, not copied): the last pair
 * separates the probe from the rest. session-probe-parts.cjs splits the probe itself.
 * For each concurrency (16 and 64 clients, a pg Pool of that size in front of PgBouncer) and each
 * variant: a 1 s warm-up, then 5 s of transactions; committed transactions per second and the
 * median and p95 latency of one transaction on the client. Three rounds, the variant order
 * alternating between rounds. The load average is printed before and after.
 *
 * Run: `pnpm build && PG_POOLER_POOL_SIZE=8 scripts/with-pgbouncer.sh node bench/withscope-pooler-throughput.cjs`
 * (PG_TEST_URL, a superuser address of Postgres, and PG_POOLER_URL, the same through PgBouncer, are
 * set by the script; the database and the role are created and removed).
 */
const { randomUUID } = require('node:crypto');
const { loadavg } = require('node:os');
const { dirname, join } = require('node:path');
const pg = require('pg');
const { eq, sql } = require('drizzle-orm');
const { drizzle } = require('drizzle-orm/node-postgres');
const { pgTable, serial, text, uuid } = require('drizzle-orm/pg-core');
const { defineProjectScope, scopePolicySql, SCOPE_COLUMN_TYPE, withScope } = require('../dist');

/** pg-runtime does not export it: read from its build, next to the resolved entry. */
const { SESSION_PROBE_SQL } = require(
  join(dirname(require.resolve('@hoshinotatsuya/pg-runtime')), 'constants', 'session-probe.constant.js'),
);
if (typeof SESSION_PROBE_SQL !== 'string' || !SESSION_PROBE_SQL.includes('pg_locks')) {
  throw new Error('the session probe of pg-runtime was not found where this bench expects it');
}

const CONCURRENCY = [16, 64];
const WARMUP_MS = 1_000;
const MEASURE_MS = 5_000;
const ROUNDS = 3;
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const adminUrl = process.env.PG_TEST_URL;
const poolerUrl = process.env.PG_POOLER_URL;
if (!adminUrl || !poolerUrl) {
  throw new Error('PG_TEST_URL and PG_POOLER_URL are required: run through scripts/with-pgbouncer.sh');
}

const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const load = () => loadavg().map((value) => Number(value.toFixed(2)));

const urlOf = (base, database, role) => {
  const url = new URL(base);
  url.pathname = `/${database}`;
  if (role) {
    url.username = role;
    url.password = 'app';
  }
  return url.toString();
};

/** `clients` loops run `run` until `untilMs`; returns the latencies of the measured transactions. */
async function drive(run, clients, warmupMs, measureMs) {
  const begin = Date.now();
  const measureFrom = begin + warmupMs;
  const end = measureFrom + measureMs;
  const latencies = [];
  const loop = async () => {
    for (;;) {
      const started = Date.now();
      if (started >= end) {
        return;
      }
      const t0 = process.hrtime.bigint();
      await run();
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (started >= measureFrom && Date.now() <= end) {
        latencies.push(ms);
      }
    }
  };
  await Promise.all(Array.from({ length: clients }, loop));
  return latencies;
}

async function main() {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const name = `bench_${suffix}`;
  const role = `bench_app_${suffix}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'app' NOSUPERUSER NOBYPASSRLS`);
  await admin.query(`CREATE DATABASE ${name} OWNER ${role}`);
  const direct = new pg.Client({ connectionString: urlOf(adminUrl, name, role) });
  await direct.connect();
  const scope = defineProjectScope({
    setting: 'app.tenant_id',
    column: 'tenant_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables: ['invoices'],
  });
  const pools = [];
  try {
    const { rows: version } = await direct.query('SHOW server_version');
    await direct.query(`
      CREATE TABLE invoices (id serial PRIMARY KEY, tenant_id uuid NOT NULL, body text NOT NULL);
      CREATE INDEX invoices_tenant_id ON invoices (tenant_id);
      ${scopePolicySql(scope)}
    `);
    const seed = new pg.Client({ connectionString: urlOf(adminUrl, name) });
    await seed.connect();
    try {
      await seed.query("INSERT INTO invoices (tenant_id, body) VALUES ($1, 'a.1'), ($1, 'a.2'), ($2, 'b.1')", [A, B]);
    } finally {
      await seed.end();
    }
    console.log(
      JSON.stringify({
        server: version[0].server_version,
        node: process.version,
        poolerServerConnections: Number(process.env.PG_POOLER_POOL_SIZE ?? 1),
        concurrency: CONCURRENCY,
        warmupMs: WARMUP_MS,
        measureMs: MEASURE_MS,
        rounds: ROUNDS,
        loadavg: load(),
      }),
    );
    const invoices = pgTable('invoices', {
      id: serial('id').primaryKey(),
      tenantId: uuid('tenant_id').notNull(),
      body: text('body').notNull(),
    });
    const work = (tx) => tx.select().from(invoices).where(eq(invoices.tenantId, A));
    /** A transaction by hand on a bare pg client, optionally with the probe in BEGIN and COMMIT. */
    const bare = (pool, probe) => async () => {
      const client = await pool.connect();
      try {
        await client.query(probe ? `BEGIN; ${SESSION_PROBE_SQL}` : 'BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [A]);
        const { rows } = await client.query('SELECT id, tenant_id, body FROM invoices WHERE tenant_id = $1', [A]);
        await client.query(probe ? `COMMIT; ${SESSION_PROBE_SQL}` : 'COMMIT');
        return rows;
      } finally {
        client.release();
      }
    };
    const variantsFor = (db, pool) => ({
      'by hand: db.transaction, set_config first': () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.tenant_id', ${A}, true)`);
          return work(tx);
        }),
      'withScope, transactionPooler: true': () => withScope(db, scope, A, work, { transactionPooler: true }),
      'withScope, transactionPooler: true, sessionStateCheck: false': () =>
        withScope(db, scope, A, work, { transactionPooler: true, sessionStateCheck: false }),
      'by hand, bare pg client': bare(pool, false),
      'by hand, bare pg client, session probe in BEGIN and COMMIT': bare(pool, true),
    });
    const results = {};
    for (const clients of CONCURRENCY) {
      const pool = new pg.Pool({ connectionString: urlOf(poolerUrl, name, role), max: clients });
      pools.push(pool);
      const variants = Object.entries(variantsFor(drizzle({ client: pool }), pool));
      for (const [label, run] of variants) {
        const rows = await run();
        if (rows.length !== 2) {
          throw new Error(`${label}: 2 rows expected, got ${rows.length}`);
        }
      }
      for (let round = 0; round < ROUNDS; round += 1) {
        const ordered = round % 2 === 0 ? variants : [...variants].reverse();
        for (const [label, run] of ordered) {
          const latencies = await drive(run, clients, WARMUP_MS, MEASURE_MS);
          const line = {
            clients,
            round: round + 1,
            label,
            txPerSecond: Math.round(latencies.length / (MEASURE_MS / 1000)),
            medianMs: Number(quantile(latencies, 0.5).toFixed(3)),
            p95Ms: Number(quantile(latencies, 0.95).toFixed(3)),
          };
          console.log(JSON.stringify(line));
          const key = `${clients} ${label}`;
          results[key] = [...(results[key] ?? []), line.txPerSecond];
        }
      }
    }
    console.log('--- transactions per second, per round');
    for (const [key, values] of Object.entries(results)) {
      console.log(JSON.stringify({ key, txPerSecond: values }));
    }
    console.log(JSON.stringify({ loadavg: load() }));
  } finally {
    await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
    await direct.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
