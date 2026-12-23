# @hoshinotatsuya/project-scope

[![npm](https://img.shields.io/npm/v/@hoshinotatsuya/project-scope.svg)](https://www.npmjs.com/package/@hoshinotatsuya/project-scope)
[![CI](https://github.com/HoshinoTatsuya/project-scope/actions/workflows/ci.yml/badge.svg)](https://github.com/HoshinoTatsuya/project-scope/actions/workflows/ci.yml)

[Russian version](README.ru.md) · [Changelog](CHANGELOG.md)

One query that forgets `WHERE tenant_id = …` returns other tenants' rows, and the row-level security you would
put behind it has quiet holes when written by hand; this package generates the policies, sets the tenant for one
transaction only, and checks the database for those holes at startup.

```sh
pnpm add @hoshinotatsuya/project-scope @hoshinotatsuya/pg-runtime drizzle-orm pg
```

<!-- example: examples/first-screen.ts -->
```ts
import { defineProjectScope, scopePolicySql, withScope } from '@hoshinotatsuya/project-scope';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, uuid } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

const tenants = defineProjectScope({
  setting: 'app.tenant_id', column: 'tenant_id', columnType: 'uuid', tables: ['invoices'],
});
const invoices = pgTable('invoices', { id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

// In a migration: ENABLE + FORCE RLS, a policy that sees zero rows without a context, REVOKE TRUNCATE.
export const migrationSql = scopePolicySql(tenants);
// The query forgot `WHERE tenant_id = …` and still returns only this tenant's invoices.
export const listInvoices = (pool: Pool, tenantId: string) =>
  withScope(drizzle({ client: pool }), tenants, tenantId, (tx) => tx.select().from(invoices));
```

Call `assertScopeReady(pool, tenants)` at startup: it refuses to start on pitfalls 1, 2, 3 and 5
[below](#rls-pitfalls-checked-at-startup). Pitfall 4 is a property of code, not of the catalog: the check sees a
session `SET` only if its value already sits on the connection the check gets, and the guard for it is
`withScope`.

Not on drizzle, or not on Node? The same check runs as a command against the database your migrations built
(Prisma, Kysely, Flyway, Django, Go), with JSON and SARIF reports for CI ([CLI](#cli-project-scope-check)):

```sh
# DATABASE_URL: the application role's login without the password; PGPASSWORD from your secret store
npx @hoshinotatsuya/project-scope@0.8.0 check --config scope.json --sarif-file project-scope.sarif
# exit 0 ready, 10 findings, 11 could not determine, 3 cannot connect, 2 wrong call
```

## Why not X?

| Instead of project-scope | What it does better | What it leaves to you |
|---|---|---|
| a `WHERE tenant_id = …` in every query | no roles, policies or database features; the planner sees the filter; works on any database and behind any pooler | one query, report or script that misses it reads or changes other tenants' rows, and nothing in the database stops it. This package keeps your `WHERE` and adds the database check behind it |
| hand-written policies ([`CREATE POLICY`](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)) | no dependency; any policy shape, including per-user policies | the [pitfalls below](#rls-pitfalls-checked-at-startup): the table owner and superusers bypass the policies, a policy written to tolerate a missing context returns every row, a session `SET` outlives the transaction, a view owned by a superuser and foreign keys go around RLS. Postgres does not re-check any of it for you |
| [Supabase-style RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) with `auth.uid()` | the policy knows the user, not only the tenant, so it is authorization as well; built for clients that query the database directly with the user's JWT | from your own backend something has to set the JWT claims for each transaction (the [drizzle RLS docs](https://orm.drizzle.team/docs/rls) show a wrapper that calls `set_config(…, true)` for it; its example splices the token into the SQL text with `sql.raw`, so bind it as a parameter instead); `auth.uid()` is `null` for a JWT without `sub`; the secret key's `service_role` has `bypassrls`; views bypass RLS unless `security_invoker = true` (all four from the Supabase page). `withScope` is for server code on node-postgres (the check runs on any stack) and the package does not know users: authorization stays yours |
| policy tests and lints: [pgTAP](https://pgtap.org/documentation.html) (`policies_are()`, `policy_roles_are()`, `policy_cmd_is()`, `is_superuser()`), [pgsql-test](https://github.com/constructive-io/constructive/tree/main/postgres/pgsql-test) (role switching for RLS in Node tests, `.setContext()`), Supabase's [splinter](https://github.com/supabase/splinter) (the SQL behind its advisors) | no driver or ORM tie; pgTAP has been the Postgres testing standard since 2009; splinter lints more of the catalog (functions, extensions, performance) | tests check what you wrote into them and lints report: none of them refuses a start, and none checks FORCE, the table owner, a session role with `BYPASSRLS`, foreign keys across tenants or `TRUNCATE` (no `relforcerowsecurity` in `splinter.sql`). `assertScopeReady` does, at startup |
| [pgrls](https://github.com/pgrls/pgrls), a linter for RLS (Python) | covers much more of the catalog than the check here: 68 rules, among them missing FORCE, `BYPASSRLS` roles and roles that can `SET ROLE` to one, views, `SECURITY DEFINER` functions, partitions and foreign keys; it fixes some findings, grades policy changes between two schemas, writes SARIF and has test helpers for pytest and Node. If you need a linter in CI and nothing else, use it | it runs in CI or by hand: setting the tenant for each transaction and refusing to start under an unsafe role stay with the application, and it has no rule for a `TRUNCATE` grant. Run on 2026-12-22 (0.57.1, PostgreSQL 17.11) over the databases of [`repro/`](repro/README.md): it reports the missing FORCE, the tolerant policy and the plain view out of the box; its foreign key rule looks at the roles `anon` and `PUBLIC` until you list the application role, and then reports the composite key that fixes the problem too |
| [rlsgrid](https://github.com/matte97p/rlsgrid), a fuzzer for RLS (Python) | seeds synthetic tenants and tries to read and change one tenant's rows from another's session, so it tests what the policies do, not how they are written | a check in CI against a test database, not in the running application (from its README, read on 2026-12-22, not run here) |
| drizzle's own RLS support (`pgPolicy`, `.enableRLS()`; [docs](https://orm.drizzle.team/docs/rls)) | the policies live next to the table and drizzle-kit generates them | `FORCE ROW LEVEL SECURITY` and `REVOKE TRUNCATE` (the drizzle RLS page does not mention FORCE; the migration gate flags the drizzle-kit form without it, [`migration-scope-violations.spec.ts`](src/gate/migration-scope-violations.spec.ts)), and setting the context. `scopePgPolicies(scope)` gives you the same policies as drizzle objects |

Setting the tenant per transaction with `set_config(…, true)` is what [PostgREST](https://docs.postgrest.org/en/stable/references/transactions.html)
and [PostGraphile](https://postgraphile.org/postgraphile/5/security) have done for years; and linters check the
catalog in CI. What this package adds is the two together in the application: the tenant set for one transaction only,
the catalog checked at startup for the role the application really uses, and a migration gate.

## Reproduce it yourself

Each pitfall below has a script that shows it on a throwaway PostgreSQL and PgBouncer (BEFORE: the setup RLS
tutorials show) and then shows this package closing it (AFTER), with the rows each side reads:
`sh repro/run.sh` (needs Docker, Node.js 24 and pnpm). What each script does and its real output:
[repro/README.md](repro/README.md).

## RLS pitfalls checked at startup

Each pitfall is reproduced against a real Postgres by the linked spec, under an application role without
superuser rights that owns the tables (the strictest layout).

1. **The table owner bypasses its own policies.** `ENABLE ROW LEVEL SECURITY` alone does not apply to the owner:
   "Table owners normally bypass row security as well" ([Postgres docs](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)),
   and the role that ran the migrations usually is the owner. `scopePolicySql` adds `FORCE ROW LEVEL SECURITY`;
   `assertScopeReady` reports `owner-without-force` to the owner and `rls-not-forced` to a role with `GRANT`
   ([`assert-scope-ready.db.spec.ts`](src/ready/assert-scope-ready.db.spec.ts), "without FORCE: …").
2. **Tests under a superuser are green for the wrong reason.** A superuser (and any `BYPASSRLS` role) sees every
   row whatever the policies say, so an isolation suite run as `postgres` proves nothing. The spec shows the
   superuser reading all three rows without a context while the application role reads none, and
   `assertScopeReady` refusing with `superuser` and `bypass-rls` ("under a superuser the isolation is not
   checked: …" in the same file). Test writing as well as reading: a hand-written policy with `WITH CHECK (true)` hides
   other scopes' rows and still lets scope A insert a row of scope B; the insert has to fail with `42501`.
3. **A policy that returns everything without a context.** `current_setting('app.tenant_id', true)` is `NULL` in a
   fresh session and `''` once a transaction in the session has set it
   ([`isolation.db.spec.ts`](src/context/isolation.db.spec.ts), "an empty text scope does not match …"). A policy
   written to tolerate that, such as `USING (current_setting('app.tenant_id', true) IS NULL OR tenant_id = …)`,
   hands out every row to a query without a context. The generated policy compares with
   `NULLIF(current_setting(…, true), '')`, so without a context a query reads zero rows and every write is refused
   (`42501`; "without context — zero rows and a write refusal" in `isolation.db.spec.ts`), and `assertScopeReady`
   answers `policy-mismatch` for the tolerant form and five other near misses ("the wrong policy: …" in
   `assert-scope-ready.db.spec.ts`).
4. **A session `SET` leaks the tenant to the next user of the connection.** `SET app.tenant_id = …` without
   `LOCAL` stays on the pooled connection, and behind PgBouncer in transaction mode it reaches another client's
   transaction. `withScope` sets the value with `set_config(…, true)` for the transaction only; a session-level
   value found at startup is `context-outside-transaction` ("a scope context outside a transaction …" in
   `assert-scope-ready.db.spec.ts`), and under a real PgBouncer a session `set_config` inside the work is refused
   before it is sent ([`pgbouncer.pooler.spec.ts`](src/context/pgbouncer.pooler.spec.ts), `pnpm test:pgbouncer`).
   The startup check cannot see code: at startup no request has run yet, so it answers `ready` for an application
   that sends a session `SET` with every request ([`repro/04`](repro/04-session-set-under-pgbouncer.mjs) shows
   both answers). The guard for that code is `withScope`, and only for the work that runs inside it; a `SET` sent
   through the pool outside `withScope` is invisible to the package. PgBouncer can close it on its side:
   [`server_reset_query_always = 1`](https://www.pgbouncer.org/config.html) runs `server_reset_query` (by default
   `DISCARD ALL`) after every transaction, at the cost of a statement per transaction and of all session state.
5. **A view owned by a role that bypasses RLS, and foreign keys, go around RLS.** A view runs with its owner's
   rights unless `security_invoker = true` (PostgreSQL 15+): owned by a superuser (migrations often run as one) it
   shows every row, owned by a role that is subject to the policies it filters, until `ALTER VIEW … OWNER TO` hands
   it to another role ([`repro/05`](repro/05-view-and-foreign-key.mjs) shows all three). That is why the check
   refuses every non-invoker view over scope data that the session role does not own, whoever owns it now. And
   "Referential integrity checks, such as unique or primary key constraints and foreign key references, always
   bypass row security" ([Postgres docs](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
   `assertScopeReady` reports `view-not-invoker` (a chain of views is judged as a whole), `materialized-view`, and
   `foreign-key-across-scopes` for a foreign key between scope tables without the scope column pair
   ([`catalog.db.spec.ts`](src/ready/catalog.db.spec.ts)). In such a pair name the column that `SET NULL` clears,
   `ON DELETE SET NULL (document_id)`: without the list it clears the scope column too, and the delete fails on its
   `NOT NULL` (`23502`).
6. **A foreign key added after FORCE is not checked against the existing rows.** `ADD CONSTRAINT … FOREIGN KEY`,
   `VALIDATE CONSTRAINT` and every other command that checks a key read the rows as the role that runs them. The table owner without a scope context sees none, so
   Postgres marks the key valid even when rows violate it, and the catalog does not show it: `assertScopeReady` answers
   ready. Add the key before `scopePolicySql`, or lift FORCE around it
   ([how](#foreign-keys-on-tables-that-are-already-protected)); the migration gate refuses the silent form
   ([`unchecked-keys.db.spec.ts`](src/gate/unchecked-keys.db.spec.ts) compares it with the server form by form).

The full list of startup checks is the [`assertScopeReady`](#assertscopereadypool-scope--timeoutms-canonicalfrom---promisevoid)
table below. The [coverage gate](#gate-entries-gate-and-gatejest) finds most of these mistakes in the schema and the
migrations before they reach a database, but it reads text: [some of them](#what-only-the-startup-check-knows) only the
startup check knows. In CI run both: the gate, and `project-scope check` against a database built from the migrations.

## What it does

- Generates the migration SQL for each scope table: ENABLE + FORCE RLS, a policy with `USING` and `WITH CHECK`,
  an optional maintenance-role policy, `REVOKE TRUNCATE` ([`scopePolicySql`](#scopepolicysqlscope--tables-policies---string),
  [`scopePgPolicies`](#scopepgpoliciesscope-entry-drizzle--pgpolicy) for drizzle-kit).
- Runs your drizzle work with the tenant set for that transaction only, refuses conflicting nested scopes and a
  context changed inside the work ([`withScope`](#withscopedb-scope-scopeid-work-options--promiset)).
- Lets maintenance jobs see all tenants only under a dedicated role and with a written reason
  ([`withCrossScope`](#withcrossscopedb-scope--reason--work-options--promiset)).
- Checks the catalog at startup and refuses with every problem it finds, never "ready" when it could not tell
  ([`assertScopeReady`](#assertscopereadypool-scope--timeoutms-canonicalfrom---promisevoid)).
- Runs the same check without drizzle and without your code: over one session of any driver
  ([`checkScopeCatalog`](#checkscopecatalogsession-scope--timeoutms-referencesession-signal-singleconnection---promisescopecheckreport),
  entry `/check`, no package dependencies), and as the `project-scope check` command with JSON and SARIF reports
  for CI ([CLI](#cli-project-scope-check)).
- Checks the drizzle schema and every migration in CI: each table with the scope column is listed and protected
  from the migration that created it ([Gate](#gate-entries-gate-and-gatejest)).
- Reads drizzle-kit, Flyway, golang-migrate and dbmate migration folders in the order those tools apply them
  ([`readMigrationFiles`](#gate-entries-gate-and-gatejest)).
- Works on drizzle-orm 0.45 and 1.0, PostgreSQL 15–19, behind PgBouncer in transaction mode
  ([Requirements](#requirements-drizzle-orm-045-and-10)).

## Contents

- [Overview](#overview) · [Install](#install) · [Quick start](#quick-start) · [CLI](#cli-project-scope-check)
- [API](#api): [`defineProjectScope`](#defineprojectscopeoptions--projectscope),
  [`scopePolicySql`](#scopepolicysqlscope--tables-policies---string), [`scopePgPolicies`](#scopepgpoliciesscope-entry-drizzle--pgpolicy),
  [`withScope`](#withscopedb-scope-scopeid-work-options--promiset),
  [`withCrossScope`](#withcrossscopedb-scope--reason--work-options--promiset),
  [`assertScopeReady`](#assertscopereadypool-scope--timeoutms-canonicalfrom---promisevoid),
  [`checkScopeCatalog`](#checkscopecatalogsession-scope--timeoutms-referencesession-signal-singleconnection---promisescopecheckreport),
  [gate](#gate-entries-gate-and-gatejest), [errors](#errors)
- [Guarantees and limits](#guarantees-and-limits) · [Failure behavior](#failure-behavior) · [Cost](#cost) ·
  [Adopting existing tables](#adopting-existing-tables)
- [Requirements: drizzle-orm 0.45 and 1.0](#requirements-drizzle-orm-045-and-10) · [Compatibility](#compatibility) ·
  [Testing and development](#testing-and-development)

## Overview

Data isolation by scope — project, tenant, organization (the column and setting names are yours) — on
PostgreSQL row-level security, as a **second line of defence** behind `WHERE project_id = …` in your code.
One forgotten filter stops being a leak of other tenants' rows: a query sees and writes only the rows of the
scope of its transaction.

**The problem it solves.** Multi-tenant code filters every query by tenant. Sooner or later one query misses the
filter, and nothing notices until data leaks. RLS can enforce the filter in the database, but it is easy to get
subtly wrong: a policy that returns everything when the context is unset, a session-level `SET` that leaks the
context to the next pool user, a table owner that bypasses its own policies, a view or a foreign key that goes
around RLS. This package generates the policies, sets the context per transaction only, and **checks at
startup** (and in a CI gate) that none of these holes exist.

| What | With |
|---|---|
| Migration policies: ENABLE + FORCE RLS, a policy with USING and WITH CHECK (no context — zero rows and refused writes), a maintenance-role policy (all rows only without a context), REVOKE TRUNCATE | `scopePolicySql(scope)`; for drizzle-kit `scopePgPolicies(scope)` (entry `/drizzle`) |
| Scope context per transaction only (`SET LOCAL`); a different nested scope is refused; changing the context inside the work is refused and rolled back | `withScope(db, scope, id, work)` on top of `transactionKeepingFailure` from `@hoshinotatsuya/pg-runtime` |
| Cross-scope access for maintenance jobs — only under a dedicated role and with a reason | `withCrossScope(db, scope, { reason }, work)` |
| Startup check — one pass over the catalog: everything that touches scope data, not only the listed tables | `assertScopeReady(pool, scope, options?)` |
| The same check over any driver's session, and as a command for CI (JSON, SARIF) | `checkScopeCatalog(session, scope)` (entry `/check`); `npx @hoshinotatsuya/project-scope check` |
| Coverage gate for the schema and migrations — plain functions, no test runner | `evaluateScopeCoverage`, `schemaScopeViolations`, `migrationScopeViolations`, `readMigrationFiles` (entry `/gate`) |
| The same gate as a jest spec | `scopeCoverageGate({ scope, schema, migrations })` (entry `/gate/jest`) |

## Install

```sh
pnpm add @hoshinotatsuya/project-scope @hoshinotatsuya/pg-runtime drizzle-orm pg
pnpm add -D @types/pg   # optional, for TypeScript
```

| Peer | Range | Why |
|---|---|---|
| `@hoshinotatsuya/pg-runtime` | `^0.7.1` … `^0.13.0`, `^0.14.1` (0.10.0 or later for drizzle-orm 1.0); optional since 0.6.0 | transactions, session reset, pooler guard — **one copy per process** (nesting is detected through it). Needed by the root entry; `/check` and the CLI do not load it |
| `drizzle-orm` | `>=0.45.2 <0.46 \|\| >=1.0.0-rc.6 <2` ([both lines](#requirements-drizzle-orm-045-and-10)); optional since 0.6.0 | the database handle (`drizzle({ client: pool })`), `scopePgPolicies`, the schema gate. Needed by the root entry, `/drizzle` and `/gate`; `/check` and the CLI do not load it |
| `pg` | `^8.18.0` | driver |
| `@jest/globals` | `>=29` (optional) | only for the `/gate/jest` entry |
| `@types/pg` | `>=8.15.0` (optional) | types |

Entries: `@hoshinotatsuya/project-scope` (runtime), `/check` (the catalog check over any driver, no package
dependencies), `/drizzle` (drizzle-kit policies), `/gate` (gate functions, loads outside jest), `/gate/jest`
(ready-made jest spec), `/schema/report.v1.json` (the JSON Schema of the CLI report), and the bin
`project-scope`. CommonJS with ESM type declarations; checked with `commonjs`, `node16`, `nodenext` and `bundler`
resolution.

Only the check (a Prisma, Kysely or non-Node project): `npx @hoshinotatsuya/project-scope@0.8.0 check …` needs no
install; for the in-process API `pnpm add @hoshinotatsuya/project-scope pg` is enough. drizzle-orm and pg-runtime
are optional peers: a package manager no longer warns when a drizzle project forgets pg-runtime, and importing the
root entry without it fails at load and names it.

## Quick start

<!-- example: examples/scope.ts -->
```ts
import {
  assertScopeReady,
  defineProjectScope,
  SCOPE_COLUMN_TYPE,
  scopePolicySql,
  withCrossScope,
  withScope,
} from '@hoshinotatsuya/project-scope';
import { eq, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

// 1. The scope: which transaction setting carries the scope id, which column holds it, which tables it guards.
export const projectScope = defineProjectScope({
  setting: 'app.project_id', // transaction setting, `prefix.name`
  column: 'project_id', // the scope column in every listed table
  columnType: SCOPE_COLUMN_TYPE.uuid, // exactly the column type: uuid | text | varchar | bigint | integer
  tables: ['documents', 'comments'],
  maintenanceRole: 'app_maintenance', // optional: the only role allowed to see all scopes
});

// 2. Migration: ENABLE + FORCE RLS, the scope policy (USING and WITH CHECK), the maintenance policy,
// REVOKE TRUNCATE — for every table of the scope (or `{ tables: [...] }` for a new one).
export const migrationSql = [
  `CREATE TABLE documents (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     project_id uuid NOT NULL,
     title text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  'CREATE INDEX documents_project_id_idx ON documents (project_id)',
  `CREATE TABLE comments (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     project_id uuid NOT NULL,
     document_id uuid NOT NULL,
     body text NOT NULL,
     UNIQUE (project_id, id)
   )`,
  'ALTER TABLE documents ADD UNIQUE (project_id, id)',
  // A foreign key between scope tables carries the scope column too, otherwise it bypasses RLS.
  'ALTER TABLE comments ADD FOREIGN KEY (project_id, document_id) REFERENCES documents (project_id, id)',
  scopePolicySql(projectScope),
].join(';\n');

const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull(),
  title: text('title').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 3. Startup: fail closed if the role, the catalog or the policies do not isolate the scope.
export const startup = async (pool: Pool): Promise<void> => {
  await assertScopeReady(pool, projectScope); // throws ScopeNotReadyError listing every problem
};

// 4. Requests: the scope id lives only for one transaction (SET LOCAL). Check that the user may access the
// project BEFORE this call — RLS separates scopes, it does not know who is asking.
export const listDocuments = (pool: Pool, projectId: string) =>
  withScope(drizzle({ client: pool }), projectScope, projectId, (tx) =>
    // The WHERE stays: the policy catches the place where it was forgotten.
    tx.select().from(documents).where(eq(documents.projectId, projectId)),
  );

// 5. Maintenance across all scopes: only through a pool opened under the maintenance role, with a reason.
export const purgeOldDocuments = (maintenancePool: Pool, before: Date) =>
  withCrossScope(
    drizzle({ client: maintenancePool }),
    projectScope,
    { reason: 'retention: delete documents older than 90 days' }, // 10-1000 visible characters
    (tx) => tx.delete(documents).where(lt(documents.createdAt, before)),
  );
```

What the migration produces for each table:

```sql
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "scope_app_project_id" ON "documents" AS PERMISSIVE FOR ALL TO PUBLIC
  USING ("project_id" = NULLIF(current_setting('app.project_id', true), '')::uuid)
  WITH CHECK ("project_id" = NULLIF(current_setting('app.project_id', true), '')::uuid);
CREATE POLICY "scope_app_project_id_maintenance" ON "documents" AS PERMISSIVE FOR ALL TO "app_maintenance"
  USING (NULLIF(current_setting('app.project_id', true), '') IS NULL)
  WITH CHECK (NULLIF(current_setting('app.project_id', true), '') IS NULL); -- only with maintenanceRole
REVOKE TRUNCATE ON "documents" FROM PUBLIC, CURRENT_USER;
```

`REVOKE TRUNCATE` covers `PUBLIC` and the role that runs the migration. Where the application has a role of its own and
got its rights by `GRANT ALL`, add `REVOKE TRUNCATE ON documents, comments FROM <that role>`: TRUNCATE does not look at the
policies. The startup check reports `truncate-privilege` until you do.

The maintenance role is a separate login without superuser or BYPASSRLS:

```sql
CREATE ROLE app_maintenance LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS;
GRANT SELECT, INSERT, UPDATE, DELETE ON documents, comments TO app_maintenance;
```

The quick start above was run against PostgreSQL 17 under a non-superuser application role that owns the
tables: `assertScopeReady` passes, `listDocuments` returns only the project's rows, a query **without** `WHERE`
inside `withScope` also returns only them, a query without a context returns zero rows, and `withCrossScope`
under the application role is refused with `CrossScopeRefusedError`.

With drizzle-kit, declare the policies on the table:

<!-- example: examples/drizzle-schema.ts -->
```ts
import { defineProjectScope, SCOPE_COLUMN_TYPE } from '@hoshinotatsuya/project-scope';
import { scopePgPolicies } from '@hoshinotatsuya/project-scope/drizzle';
import { pgTable, text, uuid } from 'drizzle-orm/pg-core';

export const tenantScope = defineProjectScope({
  setting: 'app.tenant_id',
  column: 'tenant_id',
  columnType: SCOPE_COLUMN_TYPE.uuid,
  tables: ['invoices'],
});

// drizzle-kit generates the policies and ENABLE ROW LEVEL SECURITY, but NOT `FORCE ROW LEVEL SECURITY`
// and NOT `REVOKE TRUNCATE`: add both to the same migration by hand
//   ALTER TABLE "invoices" FORCE ROW LEVEL SECURITY;
//   REVOKE TRUNCATE ON "invoices" FROM PUBLIC, CURRENT_USER;
// (the coverage gate and assertScopeReady catch a missing FORCE, assertScopeReady a TRUNCATE privilege).
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    number: text('number').notNull(),
  },
  () => scopePgPolicies(tenantScope),
).enableRLS();
```

The coverage gate in your test suite:

<!-- example: examples/scope-coverage.spec.ts -->
```ts
// A jest spec in your project: the schema and every migration keep the scope covered.
import { join } from 'node:path';

import { MIGRATION_LAYOUT } from '@hoshinotatsuya/project-scope/gate';
import { scopeCoverageGate } from '@hoshinotatsuya/project-scope/gate/jest';

import * as schema from './drizzle-schema';
import { tenantScope } from './drizzle-schema';

scopeCoverageGate({
  scope: tenantScope,
  schema, // drizzle tables (the module's exports)
  migrations: join(__dirname, '../drizzle'), // the migrations directory
  migrationLayout: MIGRATION_LAYOUT.drizzle, // drizzle | flyway | golang-migrate | dbmate
  minSchemaTables: 1, // the selection must not degenerate: "0 violations" over 0 tables means nothing
  casing: 'snake_case', // drizzle-orm 0.45: the database casing of drizzle({ client, casing }); not on 1.0
});
```

Every example in this README is a file in [`examples/`](examples), type-checked against the package sources by
`pnpm typecheck`.

## CLI: `project-scope check`

The startup check as a command for CI, deploy steps and Kubernetes jobs, on any stack whose database has the scope
tables: it reads the catalog, not your code. Run it after the migrations, as the application role.

<!-- help: check -->
```text
Usage: project-scope check [scope] [options]

Scope (one of):
  --config FILE              scope.json: {"version":1,"setting","column","columnType","tables",
                             "maintenanceRole"?}
  --setting NAME --column NAME --column-type TYPE --table NAME [--table NAME ...]
                             [--maintenance-role NAME]

Connection (from the environment only, never an argument):
  --url-env NAME             env var with the URL of the APPLICATION role (default: DATABASE_URL)
  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead
  --reference-url-env NAME   a primary of the same database, when checking a hot standby
  --connect-timeout-ms N     connect deadline with retries (default: 60000)

Check and output:
  --timeout-ms N             ceiling of the check (default: 30000)
  --format text|json|sarif   result on stdout (default: text); --json is --format json
  --json-file PATH           also write the JSON report
  --sarif-file PATH          also write SARIF 2.1.0
  --source-root DIR          base of SARIF paths (default: current directory; the repository root in CI)
  --log-format text|json     diagnostics on stderr (default: text)
  --debug                    stack traces in errors
  --fail-on-warnings         a warning (the checked role owns a scope table) is a finding: exit 10

Exit codes: 0 ready, 10 not ready, 11 could not determine, 3 cannot connect,
            8 interrupted, 2 usage (also a missing pg package), 1 internal error
```

**The scope** is a `scope.json` (or the flags; never both, never half of the flags):

<!-- example: examples/ci/scope.json -->
```json
{
  "version": 1,
  "setting": "app.tenant_id",
  "column": "tenant_id",
  "columnType": "uuid",
  "tables": [
    "invoices",
    "payments"
  ],
  "maintenanceRole": "app_maintenance"
}
```

It fails closed: `version` other than 1, an unknown key (a typo such as `maintenaceRole` would drop the maintenance
role check), a missing key, a key given twice (`JSON.parse` would keep the last `tables` silently while a reviewer
reads the first), an empty `tables` and a file saved as UTF-16 (PowerShell 5 `Out-File`) are exit 2; a UTF-8 byte
order mark is accepted. The tables are not discovered from the database: a list derived from the
catalog agrees with whatever the catalog is. A table with the scope column outside the list is a finding
(`unlisted-table`). A TypeScript project keeps one description with one assertion in its suite,
`expect(readScopeConfig(readFileSync('scope.json', 'utf8'))).toEqual(scope)`, or writes the file from
`scopeConfig(scope)`. `project-scope policies --config scope.json` prints the migration SQL of the same scope
(`scopePolicySql`), with no database.

**The connection comes from the environment only**: an argument is visible in the process list and in CI logs.

- `DATABASE_URL` (or the variable `--url-env NAME` names), or `--pg-env` for `PGHOST`, `PGPORT`, `PGUSER`,
  `PGPASSWORD`, `PGDATABASE` as node-postgres reads them (`PGHOST` and `PGDATABASE` must be set: otherwise the
  driver silently picks localhost and the OS user).
- Unset and **empty** are refusals (exit 2): an unset GitHub secret expands to an empty string. Only
  `postgres://` and `postgresql://` URLs that parse; without a scheme node-postgres reads `user:password@host/db`
  as a database name holding most of the password. A reserved character in the password must be percent-encoded
  (`encodeURIComponent`): a URL with an `@` after the host part is refused too, since an unencoded `/`, `?` or `#`
  in the password ends the host part early (`postgres://app:5544/xy@db/app` parses as host `app`, port `5544`).
- Anything on the command line that looks like a connection string (`://`, `user:password@`, `password=`) is
  refused and not echoed.
- Recommended: the URL **without** the password in a plain variable and the password in `PGPASSWORD` from a
  secret. GitHub masks the exact secret string only; a percent-decoded or re-encoded form is not masked.
  Kubernetes: `env` from `secretKeyRef`, never `args`. A POSIX shell keeps `VAR=… command` in the history:
  `read -rs PGPASSWORD; export PGPASSWORD`. cmd.exe: quote the whole assignment, `set "DATABASE_URL=postgres://…"`
  (an unquoted `&` in the query string ends the command).
- No output carries the password: every text — results, diagnostics, driver errors, `--debug` stacks, report
  files — passes one scrubber that removes the whole URL, the password as written, percent-decoded, re-encoded and
  JSON-escaped (and the part after every `@`, for a password with an unencoded `@`), `password`/`sslpassword` query
  values and `PGPASSWORD`; JSON documents and JSON log lines are scrubbed before they are serialised. Host, port, database and user are printed as the
  driver uses them, with the query of the URL and the `PG*` variables (they answer "which database did it check";
  the server names them in its own errors). A very short password garbles the text
  where it matches.
- Connecting is retried up to `--connect-timeout-ms` (a CI service container may still be starting) only for
  transient causes: DNS, a closed port, no answer, a server starting up, too many connections. A wrong or missing password,
  no `CONNECT` privilege, a missing database, a TLS error and an unreadable certificate file stop at once, with the cause in `error.reason` (`auth`, `database-missing`,
  `tls`, `dns`, `refused`, `timeout`). node-postgres 8 reads `sslmode=require` as `verify-full`: the certificate
  must verify (give `sslrootcert`), or use `uselibpqcompat=true&sslmode=require` for libpq's meaning.

**Which role is checked: the login of the connection.** Use the role the application logs in as. A superuser or a
migrator URL is not "a wrong setup that passes": a superuser is the finding `superuser`, a `BYPASSRLS` role
`bypass-rls`. There is no `--role` (`SET ROLE`) option on purpose: the check also judges `session_user`, the
login a session can return to with `SET ROLE NONE`. A hot standby cannot build the policy reference (it does not
write): give a primary of the same database in another variable, `--reference-url-env PRIMARY_URL`.

**Exit codes** (`EXIT_CODE` of the `/check` entry; one table for the family's command-line tools):

<!-- exit-codes -->
| Code | `EXIT_CODE` | Meaning |
|---|---|---|
| 0 | `ok` | ready: no finding |
| 10 | `findings` | not ready: at least one finding other than `undetermined` (or a warning, with `--fail-on-warnings`) |
| 11 | `undetermined` | could not determine (no `TEMP` privilege, a query failed, the ceiling): a failure, not a pass |
| 3 | `connect` | cannot connect within `--connect-timeout-ms`, or a wrong password, a missing database, TLS |
| 8 | `interrupted` | SIGINT or SIGTERM: a connection attempt or the check stopped, the connection was dropped (a second signal drops it at once) |
| 2 | `usage` | wrong flags, scope, environment, Node below 24, the `pg` package missing (for `check`), a report path that cannot be written or is a directory; nothing was contacted |
| 1 | `internal` | a bug in the tool; also Node's own code for a crash |
<!-- /exit-codes -->

1 is not "findings" (as it is in some linters): Node exits with 1 on an uncaught exception, and a gate whose
findings code is the crash code cannot tell "found problems" from "the checker broke". A reader that closes the
pipe early (`| head -1`) does not change the code.

**Output.** The result goes to stdout: text by default, `--format json` (the same document as `--json-file`), or
`--format sarif` (as `--sarif-file`). Diagnostics go to stderr (`--log-format json` for log shippers). In JSON and
SARIF a document is printed on every path, a usage error included, and exactly one. Report files are written
whole or not at all (a temporary file and a rename); a path that cannot be written, is a directory, or is the same
for `--json-file` and `--sarif-file` is exit 2 before connecting. Should the final rename still fail (the path
became a directory meanwhile), stderr says the file was not written and the exit code stays the verdict's. No colours, no output that
depends on a terminal.

The JSON report has `schemaVersion: 1`; its JSON Schema ships in the package
(`@hoshinotatsuya/project-scope/schema/report.v1.json`). Fields: `outcome` (`ready`, `not-ready`, `undetermined`,
`connect-failed`, `usage-error`, `interrupted`, `internal-error`), `exitCode`, `connection` (host, port,
database, user, source; never a URL), `error` (`code`, `reason`, `message`, `sqlState`, `detail`, `hint`,
`attempts`), `scope`, `config`, `checkedAs`, `serverVersionNum`, `problems` (`code`, `table`, `detail`), `warnings`
(the same shape), `summary`.

**Warnings.** `session-owns-table`: the checked role owns a scope table, or is a member of its owner. With FORCE the
policies apply to it, so this is not a finding; but one statement of that role (`ALTER TABLE … NO FORCE ROW LEVEL
SECURITY`, `DROP POLICY`) switches the protection off, and so does an injected one. Give the tables to a migration
role (`ALTER TABLE … OWNER TO migrator`). A warning is a line on stdout, an entry of `warnings` in JSON and a SARIF
result with `level: "warning"`; the exit code stays 0 unless `--fail-on-warnings`.
Consumers ignore unknown fields; an unknown `outcome` is a failure.

**SARIF 2.1.0** (GitHub code scanning, GitLab through a converter): every finding code is a rule, listed always,
and so is the warning `session-owns-table`; the rule id is the code (`rls-not-forced`, …). A catalog finding has no source line, so its location is the line of
`scope.json` the database fails to satisfy — the table's entry in `tables`, the `"tables"` line for a relation that
is not listed, the `"setting"` line for role and session findings, the `"maintenanceRole"` line for the maintenance
codes — and the database object (`public.payments`, `role:app`) is the logical location. Every finding is
`kind: "fail"`, `level: "error"`, "could not determine" too (a warning is `level: "warning"`): SARIF allows only `level: "none"` for other kinds,
and that would read as clean. A run that did not check (a wrong call, no connection) has no results and
`executionSuccessful: false` with the reason. `partialFingerprints` hash the code, the table and the detail (not
the host): the same finding on staging and in CI is one alert. With flags instead of `--config` the results carry
only the logical location; whether GitHub code scanning accepts such results is not verified, so use `--config`
for an upload.

<!-- example: examples/ci/github-actions-rls-check.yml -->
```yaml
# Check row-level security as the APPLICATION role and show the findings in GitHub code scanning.
# Copy into .github/workflows/. Any migration tool works: the check reads the database, not your code.
name: rls-check
on: [pull_request]
permissions:
  contents: read
  security-events: write # upload-sarif
jobs:
  rls:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env:
          POSTGRES_PASSWORD: ci-only
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 2s --health-timeout 2s --health-retries 30
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - name: Apply migrations (they create the application role "app" and its grants)
        run: npx --yes prisma migrate deploy # or drizzle-kit migrate, pg-migrate, flyway migrate, ...
        env:
          DATABASE_URL: postgres://postgres:ci-only@localhost:5432/postgres
      - name: Check isolation as the application role
        run: >-
          npx --yes @hoshinotatsuya/project-scope@0.8.0 check
          --config scope.json
          --json-file project-scope.json
          --sarif-file project-scope.sarif
        env:
          # A URL without the password, the password in PGPASSWORD: a URL printed by any tool leaks nothing.
          # A throwaway CI database may use a literal; a real one takes it from secrets.
          DATABASE_URL: postgres://app@localhost:5432/postgres
          PGPASSWORD: app-ci-only
      - uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: project-scope.sarif
          category: project-scope
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: project-scope-report
          path: project-scope.json
```

**Without a Node project** (Python, Go, Prisma on another runtime): `npx --yes @hoshinotatsuya/project-scope@0.8.0`
needs only Node 24 (`actions/setup-node`); it installs the package and `pg`, nothing of drizzle (the consumer
matrix runs the bin with only `pg` next to it; without `pg`, `check` is exit 2 naming it, and `policies` runs). In
a Node project with the package installed:
`npx --no-install project-scope check …`. Which `pg` version npm picks under `npx`, and Yarn PnP, are not tested.
Windows shells are not tested: paths are resolved with Node's `path`, the output has no colours and `\n` line
endings; Ctrl+C is SIGINT, `taskkill /F` ends the process without a signal.

## API

### `defineProjectScope(options)` → `ProjectScope`

| Option | Meaning |
|---|---|
| `setting` | transaction setting carrying the scope id, `prefix.name`, lower case (e.g. `app.project_id`); names ending in `_maintenance` or `_cross_reason` are rejected (they are derived names of another scope) |
| `column` | the scope column in every listed table |
| `columnType` | `SCOPE_COLUMN_TYPE`: `uuid`, `text`, `varchar` (any length), `bigint`, `integer` — exactly the column type |
| `tables` | the tables of the scope (`schema.table` allowed) |
| `maintenanceRole` | optional; the only role whose policy sees all rows (and only without a context) |

Tables, columns and roles are plain identifiers in any case (`"Document"`, `"projectId"` from Prisma): SQL always
quotes them, the name you give is the exact name in the database. The returned scope also carries the derived
`policyName`, `maintenancePolicyName` and `reasonSetting` (`<setting>_cross_reason`).

### `scopePolicySql(scope, { tables?, policies? })` → `string`

DDL for a migration: for every table (or only `tables`, e.g. a new table or partition) ENABLE + FORCE RLS, the
scope policy, the maintenance policy (with `maintenanceRole`) and REVOKE TRUNCATE. `scopePredicateSql(scope)` is
the bare predicate.

A maintenance role added to a scope that is already protected needs its policies only:
`scopePolicySql(scope, { policies: 'maintenance' })`, in the CLI `policies --maintenance-only`. The full text would fail
with "policy already exists". An unknown option is refused, as it is in `defineProjectScope`.

### `scopePgPolicies(scope)` (entry `/drizzle`) → `PgPolicy[]`

The same policies as drizzle objects for the third argument of `pgTable` with `.enableRLS()`. drizzle-kit does not
generate FORCE and REVOKE TRUNCATE — add them to the migration (the gate and `assertScopeReady` catch the omission).

### `withScope(db, scope, scopeId, work, options?)` → `Promise<T>`

Runs `work(tx, client)` in a transaction with `set_config(setting, id, true)` (transaction-local):

- `scopeId` is typed by the column type (`ScopeId<C>`: a string for uuid/text/varchar, a number or bigint for
  integer types) and validated before any query: empty, not a uuid, out of range, control or invisible
  characters, lone surrogates, surrounding spaces, non-NFKC text are rejected; the value never appears in error
  messages;
- the context must be unchanged at the end of the work, and no cross-scope reason may be set — otherwise
  `ScopeConflictError` and rollback; session values of both settings are reset before COMMIT;
- deferred constraints and constraint triggers run at the end of the work (`SET CONSTRAINTS ALL IMMEDIATE`, in the
  same message as the context check), under the scope's context: at COMMIT the context would already be gone and a
  trigger would see zero rows. Their error arrives before COMMIT, and `statementTimeoutMs` applies to them;
- a nested call that starts after the work has returned (a forgotten `await`) is refused with
  `TransactionClientMisuseError` of pg-runtime;
- a nested `withScope` of the same scope and value on the same pool is a savepoint; another value, another scope
  on the same pool or a cross-scope frame — `ScopeConflictError`. Nested calls started together (`Promise.all`) are
  safe only with pg-runtime 0.14.1 or later, which runs them one after another: with earlier versions the rollback of
  one erases what its neighbour wrote and reported as done;
- without a pooler the connection is fully cleaned after the transaction (`resetSession` of pg-runtime);
- `options` are the `transactionKeepingFailure` options of pg-runtime (`statementTimeoutMs`, `retry`,
  `transactionPooler`, `localSettings`, …) except `nested`; `resetSession` may only be `true`; `localSettings` is a
  plain object and may not contain the scope settings or a role change.

**Authorization stays yours:** check that the user may access `scopeId` before calling `withScope`. Per-user rules
can go on top of the scope policy as `AS RESTRICTIVE` policies (with the user in another transaction setting, for
example through `localSettings`): the startup check refuses only foreign **permissive** policies, and a restrictive
one narrows the scope's rows further ([`assert-scope-ready.db.spec.ts`](src/ready/assert-scope-ready.db.spec.ts),
"per-user rules go on top as RESTRICTIVE policies …").

**Pooler mode without the session probe.** `{ transactionPooler: true, sessionStateCheck: false }` keeps pg-runtime's
text filter (a session `SET` or `set_config(…, false)` in the work is refused before it is sent) and the reset of
the scope settings before COMMIT, and drops the session probe sent with BEGIN and COMMIT, which is most of the
pooler mode's cost ([Cost](#cost)). What you lose: built-in session state changed past the text filter (a
`SET search_path` or `SET ROLE` through `EXECUTE` in a `DO` block or a function) is no longer reported
([`isolation.db.spec.ts`](src/context/isolation.db.spec.ts), "transactionPooler with sessionStateCheck: false …").

### `withCrossScope(db, scope, { reason }, work, options?)` → `Promise<T>`

Maintenance work across all scopes. The pool must be opened under `scope.maintenanceRole`, otherwise
`CrossScopeRefusedError` before the work (a job would otherwise "succeed" on an empty set). The reason (10–1000
visible characters, `CROSS_SCOPE_LIMITS`) goes to the transaction setting `scope.reasonSetting` for audit
triggers; setting a scope context or changing the reason inside the work — `ScopeConflictError` and rollback.

### `assertScopeReady(pool, scope, { timeoutMs?, canonicalFrom? })` → `Promise<void>`

<!-- example: examples/startup.ts -->
```ts
import { assertScopeReady, type ScopeReadyOptions } from '@hoshinotatsuya/project-scope';
import type { Pool } from 'pg';
import { projectScope } from './scope';

// `pool` is the pool whose role the application works under (`db.$client`). A replica in recovery cannot
// build the policy reference itself: build it on the primary of the same database.
export const startup = async (pool: Pool, replicaPool: Pool, primaryPool: Pool): Promise<void> => {
  await assertScopeReady(pool, projectScope);
  const replicaOptions: ScopeReadyOptions = { canonicalFrom: primaryPool, timeoutMs: 10_000 };
  await assertScopeReady(replicaPool, projectScope, replicaOptions);
};
```

Call it at startup with the pool the application works under. It judges the **catalog**, not the list: listed
tables, their partitions and descendants, their ancestors, any table or view with the scope column in any schema,
views and materialized views over scope data, foreign keys, rules, `SECURITY DEFINER` functions the session can
reach, LEAKPROOF functions, user mappings, and the privileges of both `current_user` and `session_user` (with
every role they can use). Failure — `ScopeNotReadyError` with **all** problems (`problems: { code, table,
detail }[]`):

| Code (`SCOPE_PROBLEM`) | What is wrong |
|---|---|
| `superuser`, `bypass-rls` | the current or login role bypasses RLS entirely, or the maintenance role does (its policy would mean nothing) |
| `escalation` | REPLICATION, CREATEROLE below PostgreSQL 16, membership in such roles or in the server-file roles, EXECUTE on server-file functions, reading `pg_statistic` (it holds column values of all scopes; `pg_read_all_data` gives it) |
| `maintenance-role`, `member-of-maintenance-role` | the pool runs as the maintenance role, or the app role is its member |
| `context-outside-transaction` | the scope setting (or the reason) is set at session, role or database level |
| `table-missing`, `column-mismatch` | a listed table or its column is missing or of another type |
| `nondeterministic-collation` | the scope column uses a nondeterministic collation (`acme` = `ACME`) |
| `rls-disabled`, `rls-not-forced`, `owner-without-force` | RLS off, or without FORCE |
| `policy-missing`, `policy-mismatch`, `foreign-policy` | the scope policy or the maintenance policy is missing or different, or another permissive policy applies to the role |
| `truncate-privilege` | the session role may TRUNCATE a scope table |
| `unlisted-table` | a table with the scope column that is neither listed nor a partition/descendant of a listed one |
| `materialized-view`, `view-not-invoker` | a materialized view over scope data; a view without `security_invoker = true` not owned by the session role |
| `inheritance-ancestor` | an accessible inheritance ancestor without the scope column |
| `foreign-key-across-scopes` | a foreign key to a scope table without the scope column pair; a cascade from a shared table the session can modify, also through a chain of keys; `SET NULL` or `SET DEFAULT` that moves a row out of its scope |
| `rewrite-rule` | a rule on scope data |
| `security-definer`, `routine-sets-scope`, `leakproof-function`, `user-mapping` | owner-rights code the session can reach (also through a trigger or a chain of views and functions), functions setting the scope, LEAKPROOF outside `pg_catalog`, foreign-server mappings |
| `trigger-in-cascade` | a foreign key action (`CASCADE`, `SET NULL`, `SET DEFAULT`) fires a `BEFORE` row trigger whose code names scope data or cannot be read: inside it FORCE is off |
| `undetermined` | the check could not run or did not finish within `timeoutMs` — a refusal, never "ready" |

`security-definer` follows the code of such a function: what it calls, the triggers it fires, and the relations it names
that only the owner may read. Names are looked up in the text of the body, so a name in a comment counts too, and a body
with dynamic SQL or in a language other than `sql` and `plpgsql` is taken to name everything.

A partition that no role of the session may touch directly is not judged: its rows are reached through the parent, under
the parent's policy. If the application role owns the tables, whoever creates partitions on a schedule (pg_partman, a cron
job) must also run `scopePolicySql(scope, { tables: [partition] })`, or the next start is refused.

Behind a transaction-mode pooler the check works through the pool, but it reads the session settings of the server
connection it was given, not of every connection the pooler holds. A setting left by a stray `SET` on another one is not seen.

`timeoutMs` defaults to 30 000. The policy reference is built by the server itself in a rolled-back `READ WRITE`
transaction on a temporary table (needs `TEMP` on the database); a hot standby cannot write — pass
`canonicalFrom: primaryPool`. The same check runs over any driver
([`checkScopeCatalog`](#checkscopecatalogsession-scope--timeoutms-referencesession-signal-singleconnection---promisescopecheckreport))
and from CI ([CLI](#cli-project-scope-check)); all three give the same problems.

### `checkScopeCatalog(session, scope, { timeoutMs?, referenceSession?, signal?, singleConnection? })` → `Promise<ScopeCheckReport>`

The same check as `assertScopeReady` (one implementation; `assertScopeReady` is its pool front door, and a spec
asserts that both answer the same list on the same databases), over **one session of any driver**: an object with
`query(text, values) → Promise<{ rows }>`. Entry `@hoshinotatsuya/project-scope/check`; it loads no package at
all. Findings are returned (`problems`, `checkedAs`, `serverVersionNum`, `sessionUnusable`), never thrown; it
throws only for invalid arguments.

<!-- example: examples/check-any-driver.ts -->
```ts
import { readFileSync } from 'node:fs';
import { checkScopeCatalog, EXIT_CODE, readScopeConfig } from '@hoshinotatsuya/project-scope/check';
import { Client } from 'pg';

// The check from your own code, whatever ORM writes the queries: ONE connection as the application role, in
// autocommit. A node-postgres Client fits as is; another driver needs query(text, values) → { rows }.
export const checkIsolation = async (url: string): Promise<number> => {
  const scope = readScopeConfig(readFileSync('scope.json', 'utf8'));
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const report = await checkScopeCatalog(client, scope, { timeoutMs: 30_000 });
    for (const problem of report.problems) {
      console.error(`[${problem.code}] ${problem.table ?? '(session)'}: ${problem.detail}`);
    }
    if (report.problems.length === 0) {
      return EXIT_CODE.ok;
    }
    const onlyUndetermined = report.problems.every((problem) => problem.code === 'undetermined');
    return onlyUndetermined ? EXIT_CODE.undetermined : EXIT_CODE.findings;
  } finally {
    await client.end();
  }
};
```

- **The session**: one backend, in autocommit, under the application role. The check verifies it rather than
  trusting it: the backend pid at the start and at the end, and `now()` in two consecutive statements (equal only
  inside one transaction). A pool that sends the calls to different connections, or a session inside the caller's
  transaction, is `undetermined` — and in the second case the check issues nothing else, so the caller's
  transaction is not rolled back by it. One client connection through a transaction-mode pooler moves between
  backends: pass `singleConnection: true`, and the pids are not compared.
- **Driver independence**: the values are text or null only (arrays go as text array literals, cast in SQL), and
  every fact query returns one text column of JSON. A spec runs the check with a node-postgres client whose type
  parsers return raw text for every type and gets the same answer as with the default parsers.
- **Adapters** (one line each; only node-postgres is tested):
  postgres.js `const s = await sql.reserve(); const session = { query: (t, v) => s.unsafe(t, [...v]).then((rows) =>
  ({ rows })) }` (then `s.release()`); Kysely `db.connection().execute((c) => checkScopeCatalog({ query: (t, v) =>
  c.executeQuery(CompiledQuery.raw(t, [...v])) }, scope))`. Prisma has no API that pins one autocommit connection
  outside its own transaction: use the CLI.
- `timeoutMs` (default 30 000) and `signal` stop the check: no further query goes out, the answer is
  `undetermined` and `sessionUnusable: true` — close the session, a query may still run on it.
- `referenceSession`: a session on the primary for a hot standby (the policy reference needs a write).
- `readScopeConfig(text)` reads `scope.json` (fails closed, `ScopeConfigError`), `scopeConfig(scope)` writes it;
  `SCOPE_PROBLEM_TEXT` has one line per finding code; `EXIT_CODE` is the CLI's table.

### Gate (entries `/gate` and `/gate/jest`)

- `scopeCoverageGate(options)` — registers a jest `describe` with the checks below.
- `evaluateScopeCoverage(options)` → `{ violations, schemaTables, migrations, scopedInSchema, scopedInMigrations }`.
- `schemaScopeViolations(scope, schema, { casing?, notScoped? })`, `migrationScopeViolations(scope, files,
  { adoptedLater?, notScoped?, dataMigrations? })`, `readMigrationFiles(dir, layout?)`, `MIGRATION_LAYOUT`.

Options of the coverage: `scope`, `schema` (drizzle module exports), `migrations` (a directory or
`MigrationFile[]` in apply order), `migrationLayout` (`drizzle` — by `meta/_journal.json` (drizzle-kit 0.x) or a
folder per migration `<time>_<name>/migration.sql` ordered as drizzle-orm 1.0 orders them, `flyway`,
`golang-migrate`, `dbmate`; ordering rules were verified against the real tools), `minSchemaTables`,
`minMigrations`, `casing`, `notScoped: { name: reason }`, `adoptedLater: { table: reason }`, `dataMigrations: {
migration file name: reason }` (reasons ≥ 20 visible characters).

What it enforces:

- the selection did not degenerate: fewer tables than `minSchemaTables` or migrations than `minMigrations` (1 each by
  default) is a violation of `evaluateScopeCoverage` itself; the jest gate also requires scope tables on both sides;
- every drizzle table with the scope column is listed and every listed table has it (with drizzle `casing`);
- the migration that gives a table the scope column also enables, forces and creates the exact scope policy, and
  later migrations never weaken it; at the end of history every listed table is protected;
- no foreign permissive policies, materialized views, foreign tables or non-invoker views over scope data, rules,
  cross-scope foreign keys, inheritance from tables without the column, `SECURITY DEFINER` routines that touch scope
  data. This is judged at the end of the history: a view, a rule or a routine may be older than the scope column of its
  table, partitions get the column from their parent, and what was dropped is not judged;
- no data change of a forced scope table (`UPDATE`, `DELETE`, `MERGE`) and no statement that keeps what it read there,
  directly or through a view (a change of another table, `CREATE TABLE … AS`, `SELECT … INTO`, `CREATE` or `REFRESH
  MATERIALIZED VIEW`, `COPY … TO`, `setval`), without a `dataMigrations` entry: after FORCE, a data migration run by the
  table owner or any other role subject to the policies, without a scope context, changes or reads **zero rows and
  reports no error**. A change of another table is not harmless then: in `DELETE FROM files WHERE id NOT IN (SELECT
  file_id FROM items)` the list is empty, and every file is deleted. The reason says how the file runs instead (under a
  role with `BYPASSRLS`, or with the context of each scope);
- no foreign key that the server checks after FORCE on a table that may have rows, without a `dataMigrations` entry: the
  check sees no rows and the key is marked valid whatever they hold. That is `ADD CONSTRAINT`, `VALIDATE CONSTRAINT`,
  `ALTER CONSTRAINT … ENFORCED`, a new column with a value (`DEFAULT`, `serial`, `GENERATED ALWAYS AS (…)`), `ATTACH
  PARTITION`, `DETACH PARTITION` of a referenced table, `ALTER COLUMN … TYPE … USING` that computes new values of a key's
  column, and `SET EXPRESSION`. `VALIDATE` of a constraint whose declaration the gate has not seen is a violation too;
  - not judged, because no row can violate the key: a table or a nullable column that the same migration added and did not
    write to; a key dropped and added again in one migration with another `ON DELETE` (what drizzle-kit generates); a key
    added `NOT VALID` in one of these cases and validated by a later migration; a plain cast in `USING`;
  - a key between `NO FORCE` and `FORCE` is checked for real and passes;
  - a key wrapped in `DO $$ BEGIN ALTER TABLE …; EXCEPTION WHEN duplicate_object THEN null; END $$`, as older drizzle-kit
    versions wrote it, is read like a plain `ALTER TABLE`. Of other `DO` blocks and of the routines a migration runs the
    gate reads only which rows they may change;
  - not seen: a cast that loses precision (`numeric` to `integer`); a new column whose type is a domain with a default; a
    column that an `INHERITS` child already had when its parent got one of the same name; an identity column declared
    together with its key (`GENERATED … AS IDENTITY REFERENCES …`): PostgreSQL does not check that key under any role, so
    add the key in a separate statement. Look for violations
    [by hand](#foreign-keys-on-tables-that-are-already-protected);
- a policy is compared with the one the package builds, also in the form in which the server prints it (pg_dump,
  drizzle-kit pull), and as the history leaves it: a policy replaced later is not judged, because applied migrations
  cannot be edited;
- immediate violations: membership in the maintenance role, the server-file roles or `pg_read_all_data`,
  `BYPASSRLS`/`SUPERUSER`/`REPLICATION`/`CREATEROLE`, the scope setting stored in a role, a database or a routine, a
  `LEAKPROOF` function, `search_path` changes, `DROP OWNED`, and SQL the parser would read differently from the server
  (`ROLLBACK`, `standard_conforming_strings = off`, `UESCAPE`, …);
- a statement that creates, alters or drops a table, a view, a policy, a rule, a routine or a schema in a wording the
  gate does not know, and a text the server does not get as written: a `${…}` placeholder outside a string (pass the
  text with the values in place), a psql meta-command. "Cannot determine" is a violation.

`notScoped` takes what you have judged yourself, by name: a table whose columns the gate cannot read (`CREATE TABLE … AS`,
`LIKE`, `OF`, `SELECT … INTO`) and that has no scope column; a view, a materialized view or a foreign table over scope
data; a `SECURITY DEFINER` routine (one whose owner passes the policies, or whose dynamic SQL stays away from scope data).
It does not take a table that has the scope column and is not in the scope list, and neither does the startup check. A
table that is read before the scope is known, such as the memberships that say which projects a user has, needs another
name for that column (`member_of`), and access rules of its own.

#### What only the startup check knows

The gate reads the text of migrations. It is there to catch a mistake, not an intent: SQL can be written so that a text
check misses it, and nothing in a `DO $$…$$` body or in dynamic SQL is judged, except for a foreign key wrapped by
drizzle-kit. The barrier is the startup check, which reads the catalog of the real database. The gate says nothing about:

- privileges: `GRANT TRUNCATE` or `GRANT ALL` on a scope table, `SELECT` on `pg_statistic`, who owns the tables;
- a cascade from a shared table to a scope table, and triggers that a foreign key action fires: both depend on
  privileges and owners;
- user mappings of foreign servers and event triggers;
- what was changed by hand or by a tool outside the migrations, partitions created on a schedule among them.

### Errors

| Error | When |
|---|---|
| `ScopeNotReadyError` | `assertScopeReady` found problems (`problems`) |
| `ScopeConflictError` | nested scopes conflict, or the work changed the context or the reason |
| `CrossScopeRefusedError` | `withCrossScope` without `maintenanceRole` or not under that role |
| `Error` from `defineProjectScope`, `withScope`, `assertScopeReady` | invalid options or scope id (before any query) |

pg-runtime's own errors pass through unchanged, among them `PoolerIncompatibleError` (a statement of the work that
would leave session state behind a transaction pooler, refused before it is sent) and `SessionStateLeakError`. A
statement refused through `client` arrives as itself. A statement refused through `tx` arrives as itself with
pg-runtime 0.11.0 or later (drizzle's `DrizzleQueryError` around it, with the statement text in `query`, is in the
error's `queryError`); with pg-runtime up to 0.10 it arrives as the `cause` of drizzle's `DrizzleQueryError`.
Walking the `cause` chain from the error itself works with every version
([`isolation.db.spec.ts`](src/context/isolation.db.spec.ts), "… a session SET sent through tx …").

## Guarantees and limits

Guaranteed (each checked against a real server):

- without a context a query on a scope table reads **zero rows** and every write is refused (`42501`);
- the context is transaction-local: the next pool user (and a neighbour behind PgBouncer in transaction mode) never
  sees it; session-level leftovers of the work are reset before COMMIT;
- the table owner does not bypass the policies (FORCE), TRUNCATE is revoked. PostgreSQL has one exception: inside a
  foreign key action (`ON DELETE CASCADE` and the like) it switches FORCE off, and a `BEFORE` row trigger fired there reads
  and changes the rows of every scope. Where the application role owns the tables, its unfiltered plan then stays in the
  connection and serves later direct statements too, until the connection is closed. The startup check refuses such a
  trigger (`trigger-in-cascade`); make it `AFTER`. Since PostgreSQL 18 an `AFTER` trigger fired by a foreign key action
  runs as the table owner as well, with FORCE on: the owner must not bypass RLS;
- the maintenance role sees all scopes only without a context, and only it does;
- deferred constraint triggers of the work run under its scope, not after it.

Not provided — by design:

- **not authorization**: RLS does not know who is asking; verify ownership of the id (BOLA/IDOR) before
  `withScope`;
- **not a replacement for `WHERE`**: keep the filter (intent and planner);
- **not a defence against the schema owner or malice**: an owner can disable RLS; the migration gate reads text;
  run migrations and the application under different roles where possible (`project-scope check` warns when the
  checked role owns a scope table: `session-owns-table`, a finding with `--fail-on-warnings`);
- **not a defence against SQL injection or code that runs arbitrary SQL**: the scope id is a custom setting, and
  any statement in the session can `set_config` another scope without any privilege. The policy stops a query
  that forgot its `WHERE`, not SQL written to read another scope; `withScope` catches a context left changed at
  the end of the work, not one changed and set back. Bind every value as a parameter; where SQL injection is the
  threat, a login role per scope with a policy on `current_user` is the model that SQL in the session cannot
  switch;
- **dynamic SQL of the application role is not read**: where that role owns the tables, a function of its own can switch
  the protection off and on again; the check sees the state between;
- **a point-in-time check**: `assertScopeReady` judges the catalog at the moment it runs. A migration applied
  while the application runs (a plain view, `NO FORCE`, a `GRANT TRUNCATE`) is not seen until the next check: run
  it after every migration (a post-migration step such as `project-scope check` in the deploy pipeline, or the
  readiness probe of the next deployment), not only at process start;
- **existence of other scopes' rows can leak through uniqueness and foreign keys** (`23505`, `23503`): use
  unpredictable keys (uuid) or keys with the scope column, foreign keys by the scope column pair;
- **tables without the scope column are not judged at all**: a trigger or a function that copies scope rows into
  such a table (an audit log, a search index, a cache) makes them readable by every scope that can read that
  table, and the check still answers ready. Keep the scope column in every table that holds scope data (then an
  unlisted one is the finding `unlisted-table`), and review triggers on scope tables;
- channels that do not go through table rows: copy triggers into shared tables, `pg_notify`, `pg_stat_activity`
  query texts under the same role (pass values as parameters), logical replication and `pg_dump` as superuser;
  planner estimates (`EXPLAIN` of a query for another scope's id shows that scope's row count from the
  statistics, although `pg_stats` shows the session nothing); a sequence shared by all scopes (a `serial` id
  tells a scope how many rows the others inserted: use uuid keys);
- **FORCE applies to your data migrations too**: after `scopePolicySql`, an `UPDATE`, `DELETE` or backfill run by
  the table owner (or any role subject to the policies) without a scope context touches zero rows and reports no
  error, and a statement that only reads the table finds it empty. Run data migrations under a role with `BYPASSRLS` (or
  per scope with its context) and check the row counts; the gate flags such statements until the file is listed in `dataMigrations` with a reason.
  Start a file meant for the `BYPASSRLS` role with `SET LOCAL row_security = off`: it bypasses nothing, but a role subject
  to the policies then gets an error (`42501`) instead of zero rows, with a scope context as well, so leave it out of a file
  that runs per scope. `pg_dump` sets the same, so under the table owner it stops with that error:
  make backups under a role with `BYPASSRLS`;
- behind PgBouncer in transaction mode temporary tables of the work must be `ON COMMIT DROP` (pg-runtime refuses
  other forms before sending);
- your own `app.*` settings set with `SET` on connect are not restored after a scope transaction — set them in the
  startup packet, on the role, or per transaction.

What a transaction and the policy cost is measured in [Cost](#cost).

## Failure behavior

Fails closed everywhere:

- unset context → zero rows and refused writes, never "all rows";
- `assertScopeReady` that cannot finish or cannot determine something → `ScopeNotReadyError` (`undetermined`),
  the probing connection is destroyed, not returned to the pool;
- a broken connection during the startup check does not crash the process — it is reported as `undetermined`;
- an invalid scope id, option, or a context change inside the work → an error before or instead of COMMIT;
- the gate treats SQL it cannot read as a violation;
- the CLI: an unset or empty `DATABASE_URL`, a URL without the `postgres://` scheme, a connection string on the
  command line, an unknown config key and a partial set of scope flags are exit 2 before connecting; "could not
  determine" is exit 11, never 0; an interrupted check is exit 8.

## Cost

The four scripts are in [`bench/`](bench); rerun them before you rely on a line. Machine for every number below:
Apple M4, macOS 27.0.1, Docker 29.9.3, PostgreSQL 15.20 (`postgres:15-alpine` in Docker, which resolved to 15.20;
`PG_TEST_IMAGE=postgres:15.20-alpine` pins it), Node.js 24.22.1, drizzle-orm 0.45.2, pg 8.18.0. The machine was
busy: each script prints the load average before and after, and the numbers are ranges over three runs or rounds,
not one.

**One transaction** (2026-12-22, 0.7.0, pg-runtime 0.14.1).
`withScope` makes more round trips than a transaction written by hand
([`bench/withscope-cost.cjs`](bench/withscope-cost.cjs), started by `scripts/with-postgres.sh`: one query of work,
a drizzle `select` of 2 rows; one pool connection, no pooler in between; the round trips of one run counted at
`pg`'s `Client#query`; the time of the whole transaction on the client, 2,000 runs after 200 warm-up runs, the
variants interleaved; three runs, load average 7 to 9 at their start):

| Transaction | Round trips | Median | p95 |
|---|---|---|---|
| by hand: drizzle's `db.transaction`, `set_config(…, true)` first | 4: BEGIN, `set_config`, the query, COMMIT | 0.92–2.13 ms | 2.30–4.78 ms |
| `withScope` | 7: also deferred constraints with the check that the work kept the context (one message), the reset of the scope settings before COMMIT and the connection reset after it (a batch of statements in one round trip) | 1.62–3.75 ms | 3.89–8.37 ms |
| `withScope`, `transactionPooler: true` | 6, carrying 9 statements: no connection reset (it would land on another client's server connection), but BEGIN and COMMIT each travel with pg-runtime's session probe, which reads `pg_settings`, `pg_depend`, `pg_cursors`, `pg_prepared_statements`, `pg_listening_channels()` and `pg_locks` | 2.63–5.54 ms | 6.09–10.64 ms |

In every run `withScope` took 1.8 times as long as the transaction by hand and the pooler mode 2.6 to 3.0 times; the
milliseconds follow the load of the machine, the ratios hardly do.
The pooler mode makes one round trip fewer than the default mode and is still slower: its extra cost is the
server-side work of the probe, not round trips.

**Behind PgBouncer** (2026-12-08, 0.5.0, pg-runtime 0.12.0;
[`bench/withscope-pooler-throughput.cjs`](bench/withscope-pooler-throughput.cjs), started by
`PG_POOLER_POOL_SIZE=8 scripts/with-pgbouncer.sh`: PgBouncer 1.26.1 in transaction mode with 8 server connections,
16 and 64 clients, 5 s per variant after a 1 s warm-up, three rounds, the order reversed every other round; load
average 3.7 at the start, 9.7 at the end; committed transactions per second, the range over the rounds):

| Transaction through PgBouncer | 16 clients | 64 clients |
|---|---|---|
| by hand: drizzle's `db.transaction` | 5,238–5,474 | 5,140–5,323 |
| `withScope`, `transactionPooler: true` | 1,791–1,908 | 1,788–1,922 |
| `withScope`, `transactionPooler: true, sessionStateCheck: false` | 3,266–3,335 | 3,265–3,331 |
| by hand on a bare `pg` client | 5,334–5,563 | 5,084–5,543 |
| the same with the session probe in BEGIN and COMMIT | 2,460–2,554 | 2,308–2,545 |

The pooler mode commits about 2.9 times fewer transactions per second than a transaction by hand (2.8 to 3.0 in each
round). The probe is most of it: alone it takes a bare transaction from about 5,400 to about 2,500 per second, and
`sessionStateCheck: false`, which drops it and keeps the text filter and the reset of the scope settings, commits
about 1.6 times fewer than by hand. The transactions by hand plateau at about 5,300 per second with 16 and with 64
clients, so the ceiling is this stand (one Node.js process, PgBouncer and Docker on a busy laptop), not Postgres,
and the ratios are this stand's. If your pooled workload runs near the database's limit, measure before adopting the
pooler mode. Over a network each extra round trip adds its latency on top.

**The probe, part by part** ([`bench/session-probe-parts.cjs`](bench/session-probe-parts.cjs): each column of the
probe as its own `SELECT`, 2,000 calls in a loop on the server, no network, seven rounds, under an application role;
2026-12-08, pg-runtime 0.12.0, 334 server settings; the median round, with the lowest and highest):

| Part of the probe | Per call | Share |
|---|---|---|
| the whole probe | 0.403 ms (0.402–0.422) | 100% |
| `pg_settings` (session-level settings) | 0.251 ms (0.249–0.255) | 62% |
| `pg_locks` (this session's advisory locks) | 0.048 ms (0.047–0.049) | 12% |
| `pg_depend` (this session's temporary objects) | 0.027 ms (0.026–0.027) | 7% |
| `pg_cursors` (holdable cursors) | 0.016 ms (0.016–0.017) | 4% |
| `pg_prepared_statements` | 0.016 ms (0.016–0.018) | 4% |
| `pg_listening_channels()` | 0.006 ms (0.005–0.006) | 1% |
| `current_user`, `session_user` | 0.003 ms | 1% |
| `SELECT 1`, for scale | 0.001 ms | 0% |

`pg_settings` is a view over `pg_show_all_settings()`, which builds a row for every server setting on each call;
the probe runs twice per transaction. Postgres also documents a cost for `pg_locks`: reading it locks the lock
manager, which "could have some impact on database performance if this view is very frequently accessed"
([pg_locks](https://www.postgresql.org/docs/current/view-pg-locks.html)).

**The policy** (2026-12-08, 0.5.0; [`bench/policy-cost.cjs`](bench/policy-cost.cjs), started by
`scripts/with-postgres.sh`: two copies of a table of 1,000,000 rows in 1,000 scopes with a B-tree on the scope
column, one without RLS and one with `scopePolicySql`, both `VACUUM (ANALYZE)`d before the first query, so an Index
Only Scan reads no heap pages; the application role without superuser rights; each query run 2,000 times by a
PL/pgSQL loop on the server through `EXECUTE … USING` (parsed, planned and executed each time, as an unnamed
statement from `pg` is), each time for a different scope, seven rounds, the lines interleaved; the median round of
each of three runs; load average 3.7 to 4.2):

| Query | Plan | Rows | Per query, server loop | `EXPLAIN (ANALYZE, TIMING OFF)`, median | `EXPLAIN (ANALYZE)`, median |
|---|---|---|---|---|---|
| RLS off, `count(*)` with `WHERE scope = $1` | Aggregate → Index Only Scan | 1 (of 1000) | 0.046 ms | 0.047–0.052 ms | 0.068–0.071 ms |
| policy, the same `count(*)` with `WHERE scope = $1` | Aggregate → Result → Index Only Scan | 1 | 0.054–0.056 ms | 0.053–0.056 ms | 0.105–0.111 ms |
| policy, `count(*)` without `WHERE` | Aggregate → Index Only Scan | 1 | 0.049–0.050 ms | 0.042–0.045 ms | 0.069–0.072 ms |
| RLS off, first page of 50 with `WHERE` | Limit → Sort → Index Scan | 50 | 0.082–0.083 ms | 0.070–0.076 ms | 0.089–0.094 ms |
| policy, the same page with `WHERE` | Limit → Sort → Result → Index Scan | 50 | 0.113–0.115 ms | 0.116–0.119 ms | 0.149–0.158 ms |
| policy, first page of 50 without `WHERE` | Limit → Sort → Index Scan | 50 | 0.076–0.078 ms | 0.064–0.069 ms | 0.089–0.097 ms |
| policy, no context, `count(*)` | Aggregate → Index Only Scan (condition NULL) | 0 counted | 0.023–0.024 ms | 0.014–0.015 ms | 0.014–0.015 ms |

Every server-loop line includes the loop's own scope lookup and `set_config`, about 0.007 ms. The policy expression is
STABLE (`current_setting`) and becomes the index condition, so a query that forgot `WHERE` gets the same index plan
as a filtered query without RLS, and it was no slower. The recommended mode, the filter kept and the policy behind
it, adds one Result node that checks the scope against the setting once and then passes every row of the scope
through: about 0.01 ms for the count and about 0.03 ms for the page of 50 sorted out of 1,000. `EXPLAIN (ANALYZE)`
with its default timing reads the clock twice per row in every node, so it shows that extra node at two to four
times its cost: earlier versions of this table, measured that way, said 0.09 ms for the page. Without an index on the scope
column every query would scan the whole table: the index (or a composite index led by the column) is mandatory.

**Other indexes under the policy.** The policy has to filter a row before your condition sees it, unless the function
behind the condition is marked `LEAKPROOF`. `=` and `<` on integers, `text`, `uuid`, `boolean`, dates and timestamps are;
`=` and `<` on `numeric`, enums, arrays and `jsonb`, `LIKE`, `lower(email) = …`, `@@` of full-text search and `@>` on `jsonb`
are not. Such a condition is not used as an index condition: Postgres reads
all rows of the scope and filters them, and for a scope that holds most of the table that is a full scan. Look at the plan
of such queries under the application role, with a context set
([`policy-indexes.db.spec.ts`](src/policy/policy-indexes.db.spec.ts)).

## Adopting existing tables

Order matters: a policy without a context returns zero rows, so the code must set the context before RLS is on.

1. Add the scope column, backfill, `SET NOT NULL`, `CREATE INDEX CONCURRENTLY` on it; move cross-table foreign keys
   to scope column pairs now, before FORCE: afterwards the server
   [does not check them](#foreign-keys-on-tables-that-are-already-protected) against the existing rows.
2. Wrap all access in `withScope` (harmless before RLS), maintenance jobs in `withCrossScope` under the new role.
3. Migration: `scopePolicySql(scope)` for these tables (with `lock_timeout` and retry); list them in
   `adoptedLater` of the gate with a reason.
4. Startup: `assertScopeReady(pool, scope)` once the migration reached every database. Before that, run it in CI
   against a copy of the production schema: it judges the whole catalog and is strict on purpose, so a
   `SECURITY DEFINER` function of an extension whose owner bypasses RLS, or a `LEAKPROOF` function, stops the start
   until you deal with it.
5. Later data migrations on these tables (backfills, `UPDATE`, `DELETE`) run under a role with `BYPASSRLS` or per
   scope with its context: after FORCE the owner without a context changes zero rows, silently. List such files in
   `dataMigrations` of the gate.

### Foreign keys on tables that are already protected

Run by the table owner after FORCE, `ADD CONSTRAINT … FOREIGN KEY` sees no rows and reports success. Lift FORCE on both
tables for the time of the check. The statements must be one transaction: leave `BEGIN` and `COMMIT` out when your migrator
already runs the file in one (drizzle does), or its transaction ends at your `COMMIT`:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE comments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE documents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE comments ADD CONSTRAINT comments_document_fk
  FOREIGN KEY (project_id, document_id) REFERENCES documents (project_id, id);
ALTER TABLE comments FORCE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
COMMIT;
```

These have to be separate statements: in one `ALTER TABLE` the server checks the rows after all its actions, with FORCE back
on. `NO FORCE` holds an exclusive lock until COMMIT, so no other session reads the tables without the protection, and none
reads them at all: on a large table run the key alone under a role with `BYPASSRLS` that is a member of the table owner, and
list the file in `dataMigrations`. A partitioned table needs `NO FORCE` on its partitions, not only on the parent.

A key that was added after FORCE earlier is marked valid and may not be. Look for its violations under a role that sees
all rows (a superuser or `BYPASSRLS`); `VALIDATE CONSTRAINT` does nothing for a key that is already marked valid:

```sql
SELECT c.* FROM comments c
WHERE c.document_id IS NOT NULL
  AND NOT EXISTS (SELECT FROM documents d WHERE (d.project_id, d.id) = (c.project_id, c.document_id));
```

Adding `maintenanceRole` later: create the role, put `scopePolicySql(scope, { policies: 'maintenance' })` into a migration,
and only then deploy the scope with the role in it: without the policy the startup check answers `policy-missing`.

Rollback: first deploy without `assertScopeReady`, or with its error only logged: with RLS off it refuses the start, and
the next restart would turn the rollback into an outage. Then `ALTER TABLE … DISABLE ROW LEVEL SECURITY`; code with
`withScope` keeps working. The gate refuses a migration that does this, so run it by hand.

## Requirements: drizzle-orm 0.45 and 1.0

| | drizzle-orm 0.45 (`>=0.45.2 <0.46`) | drizzle-orm 1.0 (`>=1.0.0-rc.6 <2`) |
|---|---|---|
| `@hoshinotatsuya/pg-runtime` | 0.7.1 or later | 0.10.0 or later (its first release with drizzle-orm 1.0 in the peer range) |
| building the database | `drizzle({ client: pool })` (also `drizzle(pool)`) | `drizzle({ client: pool })` only: `drizzle(pool)` reads the pool as a config object and builds a new pool from default settings, so `withScope` would run on a pool you did not configure (tested in `@hoshinotatsuya/pg-runtime`) |
| a column without an explicit name (`tenantId: uuid()`) | named by the database option `casing` (`drizzle({ client, casing })`); pass the same `casing` to the gate ([`schema-scope-violations.drizzle-045.spec.ts`](src/gate/schema-scope-violations.drizzle-045.spec.ts)) | named by the table definition (`snakeCase.table(...)`); the gate reads that name, and a `casing` option is a refusal, since 1.0 has no database casing ([`schema-scope-violations.drizzle-1.spec.ts`](test-deps/drizzle-1/specs/schema-scope-violations.drizzle-1.spec.ts)) |
| drizzle-kit migrations for `readMigrationFiles` | `meta/_journal.json`: the journal gives the composition and order; a `when` that does not grow is a refusal, because the 0.45 migrator skips such an entry ([`drizzle-journal.drizzle-045.db.spec.ts`](src/gate/drizzle-journal.drizzle-045.db.spec.ts)) | a folder per migration, `<time>_<name>/migration.sql`, in drizzle-orm 1.0's order (`localeCompare` of the folder names). On an existing database the 1.0 migrator applies a folder merged later with an older name after the newer ones; the gate judges the name order, the order of a fresh database ([`drizzle-migrator.drizzle-1.db.spec.ts`](test-deps/drizzle-1/specs/drizzle-migrator.drizzle-1.db.spec.ts), [`read-migration-files.drizzle-1.spec.ts`](test-deps/drizzle-1/specs/read-migration-files.drizzle-1.spec.ts)) |
| RLS on a drizzle table | `.enableRLS()` | `.enableRLS()` still works and is deprecated in favour of `pgTable.withRLS(...)` ([drizzle docs](https://orm.drizzle.team/docs/rls)) |
| module format of drizzle-orm | CommonJS and ESM | ESM only: this CommonJS package loads it with `require` of an ES module (Node.js 24); a jest (CommonJS) setup must transform drizzle-orm's files, as [`jest.drizzle-1.config.js`](jest.drizzle-1.config.js) does |
| checked here | the full suite, the replica and PgBouncer suites, typecheck, the published declarations, the consumer matrix | the full suite (a second run of `pnpm test`), typecheck, the published declarations |

The API of this package is the same on both lines.

## Compatibility

- Node.js ≥ 24 (the CLI refuses an older Node with exit 2 before loading anything else).
- PostgreSQL 15, 16, 17, 18 and 19 (the full suite runs on each, CI on the minors 15.20, 16.16, 17.12, 18.7 and
  19.0); real PgBouncer 1.26.2 (pinned by digest) in transaction mode in front of 15–19; hot standby on 15–19; the
  [`repro/`](repro) scripts pass on 19.0 too. Below 15 there is no `security_invoker` for views. Run a current minor:
  15.20, 16.16, 17.12 and 18.7 fix RLS-related vulnerabilities
  ([17.12 release notes](https://www.postgresql.org/docs/release/17.12/)). Odyssey is not tested.
- `@hoshinotatsuya/pg-runtime` 0.7.1+ (0.10.0+ with drizzle-orm 1.0), `drizzle-orm` 0.45.x or 1.0
  ([table above](#requirements-drizzle-orm-045-and-10)), `pg` 8.18+.

## Testing and development

```sh
pnpm install
pnpm typecheck        # sources, examples, README examples verbatim; against drizzle-orm 0.45 and 1.0
pnpm lint
pnpm test             # builds, then needs Docker: a throwaway postgres:17.12-alpine (PG_TEST_URL — an existing
                      # server); the suite against drizzle-orm 0.45, then against 1.0. The CLI spec spawns the
                      # BUILT bin and checks every run's stdout, stderr and report files for the password
pnpm test:replica     # needs Docker: primary + hot standby (streaming replication)
pnpm test:pgbouncer   # needs Docker: PostgreSQL behind PgBouncer (edoburu/pgbouncer) in transaction mode
pnpm test:consumers   # packs the build into throwaway commonjs/node16/nodenext/ESM projects,
                      # with pg-runtime 0.14.1, 0.13.2, 0.11.0, 0.10.0 and 0.9.1, and projects with only pg (/check, the bin)
pnpm build
pnpm build && scripts/with-postgres.sh node bench/withscope-cost.cjs   # the Cost tables
pnpm build && scripts/with-postgres.sh node bench/policy-cost.cjs
pnpm build && scripts/with-postgres.sh node bench/session-probe-parts.cjs
pnpm build && PG_POOLER_POOL_SIZE=8 scripts/with-pgbouncer.sh node bench/withscope-pooler-throughput.cjs
# the numbers in Cost were taken on 15.20: prefix any of these with PG_TEST_IMAGE=postgres:15.20-alpine
```

Tests run through `jest-groups`: groups of at most 300 tests, one after another, at most 2 workers. `pnpm test`
runs the suite twice: against drizzle-orm 0.45 (the root devDependency) and against 1.0 (the workspace package
`test-deps/drizzle-1`, `jest.drizzle-1.config.js`); `src/drizzle-line.drizzle-045.spec.ts` and
`test-deps/drizzle-1/specs/drizzle-line.drizzle-1.db.spec.ts` prove that each run loads its line, including inside
`@hoshinotatsuya/pg-runtime`. `pnpm typecheck` also compiles the sources, specs and examples against 1.0 and the
published declarations against both lines (`scripts/check-public-types.sh`). Database
suites run under an **application role without superuser and BYPASSRLS that owns the tables** (the strictest
layout); `PG_TEST_IMAGE=postgres:15-alpine` (… `19-alpine`) selects the server version.
`scripts/layout-oracle.sh` re-records how golang-migrate, dbmate and Flyway order the migration fixtures.

## Security

Report vulnerabilities privately, as described in [SECURITY.md](./SECURITY.md); please do not open a public issue for one.

## License

[MIT](LICENSE) © 2026 Hoshino Tatsuya
