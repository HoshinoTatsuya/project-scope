import { randomBytes } from 'node:crypto';

import { Client } from 'pg';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import type { CliFixture } from './cli-fixture.type';
import { dropDatabase } from './drop-database';
import { PG_TEST_URL } from './pg-test-url';

export const createCliFixture = async (): Promise<CliFixture> => {
  const token = randomBytes(8).toString('hex');
  // `"` and `\` change inside a JSON string: a scrubber run over serialised JSON would miss the raw form.
  const secret = `P:/?#[]@!$&'()*+,;="\\%-${token}`;
  const suffix = randomBytes(4).toString('hex');
  const base = new URL(PG_TEST_URL as string);
  const roles = {
    fixedApp: `ps_cli_app_f_${suffix}`,
    brokenApp: `ps_cli_app_b_${suffix}`,
    owner: `ps_cli_owner_${suffix}`,
    fixedMaintenance: `ps_cli_maint_f_${suffix}`,
    brokenMaintenance: `ps_cli_maint_b_${suffix}`,
    bypass: `ps_cli_bypass_${suffix}`,
    superuser: `ps_cli_su_${suffix}`,
  };
  const databases = { fixed: `ps_cli_fixed_${suffix}`, broken: `ps_cli_broken_${suffix}` };
  const scopes = {
    fixed: defineProjectScope({
      setting: 'app.tenant_id',
      column: 'tenant_id',
      columnType: 'uuid',
      tables: ['invoices', 'payments'],
      maintenanceRole: roles.fixedMaintenance,
    }),
    broken: defineProjectScope({
      setting: 'app.tenant_id',
      column: 'tenant_id',
      columnType: 'text',
      tables: [
        'invoices',
        'payments',
        'missing_table',
        'wrong_type',
        'no_rls',
        'not_forced',
        'own_not_forced',
        'no_policy',
        'bad_policy',
        'extra_policy',
        'truncatable',
        'ci_column',
        'inherits_child',
      ],
      maintenanceRole: roles.brokenMaintenance,
    }),
  };
  const run = async (database: string, sql: string): Promise<void> => {
    const url = new URL(base.toString());
    url.pathname = `/${database}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  const literal = `'${secret.replaceAll("'", "''")}'`;
  // One statement per call: CREATE DATABASE does not run inside the implicit transaction of a multi-statement query.
  for (const statement of [
    `CREATE ROLE ${roles.owner} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
    ...[roles.fixedApp, roles.brokenApp, roles.fixedMaintenance, roles.brokenMaintenance].map(
      (role) =>
        `CREATE ROLE ${role} LOGIN PASSWORD ${literal} NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB`,
    ),
    `CREATE ROLE ${roles.bypass} LOGIN PASSWORD ${literal} NOSUPERUSER BYPASSRLS`,
    `CREATE ROLE ${roles.superuser} LOGIN PASSWORD ${literal} SUPERUSER`,
    `CREATE DATABASE ${databases.fixed} OWNER ${roles.owner}`,
    `CREATE DATABASE ${databases.broken} OWNER ${roles.owner}`,
  ]) {
    await run('postgres', statement);
  }
  await run(
    databases.fixed,
    `SET ROLE ${roles.owner};
     CREATE TABLE invoices (id serial PRIMARY KEY, tenant_id uuid NOT NULL, body text NOT NULL, UNIQUE (tenant_id, id));
     CREATE TABLE payments (id serial PRIMARY KEY, tenant_id uuid NOT NULL, invoice_id integer NOT NULL, amount integer NOT NULL,
       FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE CASCADE);
     CREATE VIEW invoice_list WITH (security_invoker = true) AS SELECT id, tenant_id, body FROM invoices;
     ${scopePolicySql(scopes.fixed)}
     GRANT SELECT, INSERT, UPDATE, DELETE ON invoices, payments, invoice_list TO ${roles.fixedApp};
     GRANT SELECT, INSERT, UPDATE, DELETE ON invoices, payments TO ${roles.fixedMaintenance};
     GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${roles.fixedApp}, ${roles.fixedMaintenance};
     RESET ROLE;`,
  );
  const protect = (tables: string[]): string => scopePolicySql(scopes.broken, { tables });
  await run(
    databases.broken,
    `SET ROLE ${roles.owner};
     CREATE COLLATION ci (provider = icu, locale = 'und-u-ks-level2', deterministic = false);
     CREATE TABLE invoices (id serial PRIMARY KEY, tenant_id text NOT NULL, body text NOT NULL);
     CREATE TABLE payments (id serial PRIMARY KEY, tenant_id text NOT NULL,
       invoice_id integer NOT NULL REFERENCES invoices (id) ON DELETE CASCADE);
     CREATE TABLE wrong_type (id serial PRIMARY KEY, tenant_id uuid NOT NULL);
     CREATE TABLE no_rls (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE not_forced (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE own_not_forced (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE no_policy (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE bad_policy (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE extra_policy (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE truncatable (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE ci_column (id serial PRIMARY KEY, tenant_id text COLLATE ci NOT NULL);
     CREATE TABLE ancestor (id integer);
     CREATE TABLE inherits_child (tenant_id text NOT NULL) INHERITS (ancestor);
     CREATE TABLE stray (id serial PRIMARY KEY, tenant_id text NOT NULL);
     CREATE TABLE sink (id integer);
     ${protect(['invoices', 'payments', 'not_forced', 'extra_policy', 'truncatable', 'ci_column', 'inherits_child'])}
     ALTER TABLE not_forced NO FORCE ROW LEVEL SECURITY;
     ALTER TABLE wrong_type ENABLE ROW LEVEL SECURITY;
     ALTER TABLE wrong_type FORCE ROW LEVEL SECURITY;
     ALTER TABLE no_policy ENABLE ROW LEVEL SECURITY;
     ALTER TABLE no_policy FORCE ROW LEVEL SECURITY;
     ALTER TABLE bad_policy ENABLE ROW LEVEL SECURITY;
     ALTER TABLE bad_policy FORCE ROW LEVEL SECURITY;
     CREATE POLICY "${scopes.broken.policyName}" ON bad_policy USING (true) WITH CHECK (true);
     CREATE POLICY anyone_reads ON extra_policy FOR SELECT USING (true);
     CREATE MATERIALIZED VIEW invoice_totals AS SELECT tenant_id, count(*) AS n FROM invoices GROUP BY tenant_id;
     CREATE VIEW invoice_list AS SELECT id, tenant_id, body FROM invoices;
     CREATE RULE wipe AS ON INSERT TO sink DO ALSO DELETE FROM invoices;
     CREATE FUNCTION forget() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN DELETE FROM truncatable; RETURN OLD; END$$;
     CREATE TRIGGER forget BEFORE DELETE ON payments FOR EACH ROW EXECUTE FUNCTION forget();
     GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${roles.brokenApp};
     GRANT TRUNCATE ON truncatable TO ${roles.brokenApp};
     GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${roles.brokenApp};
     RESET ROLE;
     ALTER TABLE own_not_forced OWNER TO ${roles.brokenApp};
     CREATE FUNCTION as_tenant_b() RETURNS int LANGUAGE sql SET app.tenant_id = 'b' AS 'SELECT 1';
     CREATE FUNCTION all_bodies() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER AS 'SELECT body FROM invoices';
     CREATE FUNCTION peek(text) RETURNS boolean LANGUAGE sql LEAKPROOF AS 'SELECT true';
     CREATE EXTENSION postgres_fdw;
     CREATE SERVER elsewhere FOREIGN DATA WRAPPER postgres_fdw OPTIONS (dbname 'postgres');
     CREATE USER MAPPING FOR PUBLIC SERVER elsewhere;
     ALTER ROLE ${roles.brokenApp} IN DATABASE ${databases.broken} SET app.tenant_id = 'leaked';
     GRANT pg_read_server_files TO ${roles.brokenApp};
     GRANT ${roles.brokenMaintenance} TO ${roles.brokenApp};`,
  );
  // own_not_forced gets its policy from its owner, the application role (it owns it, so it may).
  const ownUrl = new URL(base.toString());
  ownUrl.pathname = `/${databases.broken}`;
  ownUrl.username = roles.brokenApp;
  ownUrl.password = encodeURIComponent(secret);
  const own = new Client({ connectionString: ownUrl.toString() });
  await own.connect();
  try {
    await own.query(`${protect(['own_not_forced'])}
 ALTER TABLE own_not_forced NO FORCE ROW LEVEL SECURITY;`);
  } finally {
    await own.end();
  }
  return {
    secret,
    token,
    host: base.hostname,
    port: Number(base.port || '5432'),
    databases,
    roles,
    scopes,
    url: (role, database, password = secret) => {
      const url = new URL(base.toString());
      url.pathname = `/${database}`;
      url.username = role;
      url.password = encodeURIComponent(password);
      return url.toString();
    },
    admin: run,
    drop: async () => {
      const cleanup = new Client({ connectionString: PG_TEST_URL });
      await cleanup.connect();
      try {
        for (const database of Object.values(databases)) {
          await dropDatabase(cleanup, database);
        }
        await cleanup.query(`DROP ROLE IF EXISTS ${Object.values(roles).join(', ')}`);
      } finally {
        await cleanup.end();
      }
    },
  };
};
