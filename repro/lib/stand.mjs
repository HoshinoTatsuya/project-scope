// The stand the scripts run on: a throwaway PostgreSQL (REPRO_PG_URL, a superuser address) and,
// for pitfall 4, PgBouncer in transaction mode in front of it (REPRO_POOLER_URL). Both are started by
// repro/run.sh; every script creates its own roles and databases on that server.
import pg from 'pg';

const { Client, Pool } = pg;

/** Two tenants: valid uuids, so that the generated policy and withScope accept them. */
export const TENANT = Object.freeze({
  a: '11111111-1111-4111-8111-111111111111',
  b: '22222222-2222-4222-8222-222222222222',
});

/** The password of every role the scripts create (the stand is throwaway). */
const PASSWORD = 'repro';

const required = (name) => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`${name} is not set: run the scripts through repro/run.sh`);
    process.exit(2);
  }
  return value;
};

const urlFor = (base, database, role) => {
  const url = new URL(base);
  url.pathname = `/${database}`;
  if (role !== undefined) {
    url.username = role;
    url.password = PASSWORD;
  }
  return url.toString();
};

const pools = [];

/** A pool on `database`: as the stand superuser without `role`, as `role` otherwise. */
export const poolOf = (database, role, { viaPooler = false, max = 4 } = {}) => {
  const base = viaPooler ? required('REPRO_POOLER_URL') : required('REPRO_PG_URL');
  const pool = new Pool({ connectionString: urlFor(base, database, role), max });
  pools.push(pool);
  return pool;
};

/** Runs statements as the stand superuser on `database` (default: the maintenance database). */
export const asSuperuser = async (sql, values, database = 'postgres') => {
  const client = new Client({ connectionString: urlFor(required('REPRO_PG_URL'), database) });
  await client.connect();
  try {
    return await client.query(sql, values);
  } finally {
    await client.end();
  }
};

/** A login role without superuser and BYPASSRLS (unless `attributes` say otherwise). */
export const createRole = async (role, attributes = 'NOSUPERUSER NOBYPASSRLS') => {
  await asSuperuser(`CREATE ROLE ${role} LOGIN PASSWORD '${PASSWORD}' ${attributes}`);
};

export const createDatabase = async (database, owner) => {
  await asSuperuser(`CREATE DATABASE ${database} OWNER ${owner}`);
};

/** Two invoices of tenant A, one of tenant B; inserted by the superuser, which bypasses RLS. */
export const seedInvoices = async (database) => {
  const { rows } = await asSuperuser(
    "INSERT INTO invoices (tenant_id, body) VALUES ($1, 'a.1'), ($1, 'a.2'), ($2, 'b.1') RETURNING id, body",
    [TENANT.a, TENANT.b],
    database,
  );
  return Object.fromEntries(rows.map((row) => [row.body, row.id]));
};

/** Ends every pool the script opened. */
export const closeStand = async () => {
  await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
};
