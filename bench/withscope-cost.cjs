'use strict';
/**
 * The cost of a `withScope` transaction against a transaction written by hand, for one query of work
 * (a drizzle `select` of one scope's rows, 2 rows of 3). Three variants on ONE pool connection:
 *
 * - by hand: drizzle's `db.transaction`, `set_config(…, true)` first, then the query;
 * - `withScope` with the default options (the connection is reset after COMMIT);
 * - `withScope` with `transactionPooler: true` (no connection reset; BEGIN and COMMIT carry a
 *   read of `pg_settings`).
 *
 * For each variant: the round trips it makes (every `pg` `Client#query` call of one run, printed
 * with its text: in pooler mode BEGIN and COMMIT each travel together with a second statement, the
 * session probe, in one call), then the time of one whole transaction on the client side: the median
 * and p95 of 2000 runs after 200 warm-up runs. The variants are interleaved: every run executes each
 * variant once, in an order rotated by the run number, so that a busy moment of the machine falls on
 * all of them alike. The load average is printed before and after.
 *
 * Run: `pnpm build && scripts/with-postgres.sh node bench/withscope-cost.cjs`
 * (a superuser PG_TEST_URL is needed: the database and the role are created and removed).
 */
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { loadavg } = require('node:os');
const { dirname, join } = require('node:path');
const pg = require('pg');
const { eq, sql } = require('drizzle-orm');
const { drizzle } = require('drizzle-orm/node-postgres');
const { pgTable, serial, text, uuid } = require('drizzle-orm/pg-core');
const { defineProjectScope, scopePolicySql, SCOPE_COLUMN_TYPE, withScope } = require('../dist');

const WARMUP = 200;
const RUNS = 2_000;
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const adminUrl = process.env.PG_TEST_URL;
if (!adminUrl) {
  throw new Error('PG_TEST_URL is required');
}

const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};

/** The version of an installed package: its package.json above the resolved entry. */
const versionOf = (name) => {
  let dir = dirname(require.resolve(name));
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (manifest.name === name) {
        return manifest.version;
      }
    } catch {
      // no package.json here, go up
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`package.json of ${name} not found`);
    }
    dir = parent;
  }
};

// Every statement any pg client sends while `log` is an array.
let log = null;
const original = pg.Client.prototype.query;
pg.Client.prototype.query = function query(...args) {
  if (log !== null) {
    const first = args[0];
    log.push(typeof first === 'string' ? first : (first?.text ?? String(first)));
  }
  return original.apply(this, args);
};

async function main() {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const name = `bench_${suffix}`;
  const role = `bench_app_${suffix}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'app' NOSUPERUSER NOBYPASSRLS`);
  await admin.query(`CREATE DATABASE ${name} OWNER ${role}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  url.username = role;
  url.password = 'app';
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    const { rows: version } = await pool.query('SHOW server_version');
    console.log(
      JSON.stringify({
        server: version[0].server_version,
        node: process.version,
        projectScope: JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version,
        pgRuntime: versionOf('@hoshinotatsuya/pg-runtime'),
        drizzleOrm: versionOf('drizzle-orm'),
        pg: versionOf('pg'),
        warmup: WARMUP,
        runs: RUNS,
        connections: 1,
        loadavg: loadavg().map((value) => Number(value.toFixed(2))),
      }),
    );
    const scope = defineProjectScope({
      setting: 'app.tenant_id',
      column: 'tenant_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables: ['invoices'],
    });
    await pool.query(`
      CREATE TABLE invoices (id serial PRIMARY KEY, tenant_id uuid NOT NULL, body text NOT NULL);
      CREATE INDEX invoices_tenant_id ON invoices (tenant_id);
      ${scopePolicySql(scope)}
    `);
    // The application role is the owner and the policy has FORCE: the superuser seeds the rows.
    const seedUrl = new URL(adminUrl);
    seedUrl.pathname = `/${name}`;
    const seed = new pg.Client({ connectionString: seedUrl.toString() });
    await seed.connect();
    try {
      await seed.query("INSERT INTO invoices (tenant_id, body) VALUES ($1, 'a.1'), ($1, 'a.2'), ($2, 'b.1')", [A, B]);
    } finally {
      await seed.end();
    }

    const db = drizzle({ client: pool });
    const invoices = pgTable('invoices', {
      id: serial('id').primaryKey(),
      tenantId: uuid('tenant_id').notNull(),
      body: text('body').notNull(),
    });
    const work = (tx) => tx.select().from(invoices).where(eq(invoices.tenantId, A));
    const variants = {
      'by hand: db.transaction, set_config first': () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.tenant_id', ${A}, true)`);
          return work(tx);
        }),
      'withScope (default: connection reset after COMMIT)': () => withScope(db, scope, A, work),
      'withScope, transactionPooler: true': () => withScope(db, scope, A, work, { transactionPooler: true }),
    };

    console.log('--- round trips per transaction (one select of work)');
    for (const [label, run] of Object.entries(variants)) {
      const rows = await run();
      if (rows.length !== 2) {
        throw new Error(`${label}: 2 rows expected, got ${rows.length}`);
      }
      log = [];
      await run();
      const sent = log;
      log = null;
      console.log(
        JSON.stringify({ label, roundTrips: sent.length, sent: sent.map((s) => s.replace(/\s+/g, ' ').slice(0, 160)) }),
      );
    }

    console.log(`--- time of one transaction, ${RUNS} runs after ${WARMUP} warm-up runs, one connection, interleaved`);
    const entries = Object.entries(variants);
    for (let i = 0; i < WARMUP; i += 1) {
      for (const [, run] of entries) {
        await run();
      }
    }
    const times = entries.map(() => []);
    for (let i = 0; i < RUNS; i += 1) {
      for (let k = 0; k < entries.length; k += 1) {
        const index = (i + k) % entries.length;
        const start = process.hrtime.bigint();
        await entries[index][1]();
        times[index].push(Number(process.hrtime.bigint() - start) / 1e6);
      }
    }
    for (const [index, [label]] of entries.entries()) {
      console.log(
        JSON.stringify({
          label,
          medianMs: Number(quantile(times[index], 0.5).toFixed(3)),
          p95Ms: Number(quantile(times[index], 0.95).toFixed(3)),
        }),
      );
    }
    console.log(JSON.stringify({ loadavg: loadavg().map((value) => Number(value.toFixed(2))) }));
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
