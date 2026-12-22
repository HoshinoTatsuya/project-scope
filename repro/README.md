# Reproduce the RLS pitfalls yourself

Five scripts, one per pitfall from the [main README](../README.md#rls-pitfalls-checked-at-startup). Each one
prints a **BEFORE** side (row-level security set up by hand, the way RLS tutorials show it) and an **AFTER**
side (the policies of this package, `withScope` and `assertScopeReady` refusing at startup), with the rows each
side actually reads and the outcome of each write.

## Run

From the repository root:

```sh
sh repro/run.sh
```

Needs Docker, Node.js 24 or newer and pnpm. The script installs and builds the package (the repro scripts import
it by its name, `@hoshinotatsuya/project-scope`, as a consumer would), starts a throwaway `postgres:17.12-alpine`
and PgBouncer 1.26.2 (`edoburu/pgbouncer`, pinned by digest) in transaction mode in front of it, runs the five
scripts one after the other and removes the containers. The first line of the output prints the versions the run
actually got. A whole run took 5 seconds here, build included, once the images were pulled.

- `REPRO_PG_IMAGE=postgres:15-alpine sh repro/run.sh` picks another server (15 is the oldest supported, the view
  fix needs `security_invoker`); use a current minor: 15.20 and 17.12 fix RLS-related vulnerabilities
  ([release notes](https://www.postgresql.org/docs/release/17.12/)); `REPRO_PG_IMAGE=postgres:19-alpine` (19.0)
  passes all five scripts as well (22 December 2026);
- `REPRO_SKIP_BUILD=1` skips `pnpm install` and `pnpm build` when the package is already built;
- one script on an already running stand: `REPRO_PG_URL=… REPRO_POOLER_URL=… node repro/03-tolerant-policy.mjs`
  (superuser addresses; the scripts create their own roles and databases, so give them a throwaway server).

**Exit code.** A script exits with 1 when its BEFORE side no longer reproduces (this write-up would be stale)
or when its AFTER side does not hold (a regression of the package); `run.sh` exits with 1 if any script did.
The `repro` job of [CI](../.github/workflows/ci.yml) runs it on every push to `main` and every pull request, so it
cannot quietly rot.

**Dependencies.** The scripts use only what the package itself is developed with (`pg`, `drizzle-orm`,
`@hoshinotatsuya/pg-runtime`, from the repository's own `node_modules`); there is no separate install here.
`repro/` is not part of the npm package.

## The scripts

All scripts use one table, `invoices (id, tenant_id uuid, body)`, with two rows of tenant A (`a.1`, `a.2`) and
one of tenant B (`b.1`), and the tenant setting `app.tenant_id`. "A query without WHERE" is the query that
forgot `WHERE tenant_id = …`: the case RLS is there for.

| Script | BEFORE | AFTER |
|---|---|---|
| [`01-owner-without-force.mjs`](01-owner-without-force.mjs) | `ENABLE ROW LEVEL SECURITY` and a tenant policy; the role that ran the migrations (no superuser rights) owns the table and serves requests. It reads and writes every tenant: the owner is not subject to the policies | `scopePolicySql` adds `FORCE ROW LEVEL SECURITY`: tenant A reads its 2 rows, a write of a tenant B row is refused; `assertScopeReady` refuses the BEFORE database with `owner-without-force` |
| [`02-superuser-suite.mjs`](02-superuser-suite.mjs) | an application suite of three tests run as `postgres`. The code under test sets the tenant with `SET LOCAL` through `pool.query`, outside a transaction, so it keeps nothing; the suite is green anyway, and stays green when the table has no RLS at all. Under the application role the same suite fails 3 of 3 | `assertScopeReady` in `beforeAll` refuses a superuser pool (`superuser`) and a `BYPASSRLS` role (`bypass-rls`); under the application role the suite on `withScope` is green, and stays green on a table without RLS: every query has its `WHERE`. A fourth test, tenant B's query without `WHERE` must read only `b.1`, is the one that tests the isolation: green with the policy, red without RLS |
| [`03-tolerant-policy.mjs`](03-tolerant-policy.mjs) | a policy written to work without a tenant: `current_setting('app.tenant_id', true) IS NULL OR tenant_id = …`. In a fresh session the setting is `NULL` and a query without a tenant reads every row and writes any tenant; once the connection has served a tenant transaction the setting is `''`, and the same query fails with `22P02` instead | the generated policy compares with `NULLIF(current_setting(…, true), '')`: zero rows and a refused write (`42501`) in both states; `assertScopeReady` refuses the tolerant policy as `foreign-policy`, and as `policy-mismatch` when it carries the generated policy's name |
| [`04-session-set-under-pgbouncer.mjs`](04-session-set-under-pgbouncer.mjs) | a request sets `SET app.tenant_id = …` (a session setting) behind PgBouncer in transaction mode; the next request, which sets no tenant, gets the same server connection and reads tenant A's rows. `assertScopeReady` at startup, before any request, answers `ready`: it cannot see code; it refuses (`context-outside-transaction`) only once the value sits on the server connection it gets | `withScope(…, { transactionPooler: true })` sets the tenant for the transaction only, so the next request on the same server connection reads zero rows; a session `SET` or `set_config(…, false)` inside the work is refused before it is sent (`PoolerIncompatibleError`) |
| [`05-view-and-foreign-key.mjs`](05-view-and-foreign-key.mjs) | the generated policies are in place, the migrations ran as `postgres`. A plain view owned by `postgres` shows tenant B all three rows; the same plain view owned by a role without superuser rights or `BYPASSRLS` shows only `b.1`, until `ALTER VIEW … OWNER TO postgres` (why the check refuses a plain view whoever owns it); `payments.invoice_id REFERENCES invoices (id)` lets tenant B attach a payment to tenant A's invoice (a missing id fails, an invisible one succeeds: an existence oracle), and tenant A's delete cascades into tenant B's payment | the view `WITH (security_invoker = true)` shows tenant B its one row; the key `(tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)` answers for tenant A's invoice exactly as for a missing one; `assertScopeReady` refuses the BEFORE database with `view-not-invoker` and `foreign-key-across-scopes` |

## Expected output

The output of `REPRO_PG_IMAGE=postgres:15-alpine sh repro/run.sh` on 22 December 2026, project-scope 0.7.0 (server pids differ
from run to run):

```text
PostgreSQL: 15.20 (postgres:15-alpine), PgBouncer: PgBouncer 1.26.2 (edoburu/pgbouncer@sha256:001ba8507c02529935f25116d7ca678b95a1112c7b1d8b682f6d986b8c76f28c)

Pitfall 1: the table owner bypasses its own policies without FORCE ROW LEVEL SECURITY

BEFORE  ENABLE ROW LEVEL SECURITY + a tenant policy; role "owner_app" (no superuser) owns the table
  tenant A's transaction, query without WHERE, reads 3 rows: a.1, a.2, b.1
  tenant A's transaction inserts a row of tenant B: accepted
  a transaction with no tenant at all reads 3 rows: a.1, a.2, b.1
AFTER   scopePolicySql(scope): ENABLE + FORCE ROW LEVEL SECURITY, same owner
  tenant A's transaction, query without WHERE, reads 2 rows: a.1, a.2
  tenant A's transaction inserts a row of tenant B: refused (42501)
  a transaction with no tenant at all reads 0 rows
  assertScopeReady on the BEFORE database: refused [foreign-policy, owner-without-force, policy-missing, truncate-privilege]
    scope isolation is not ready (4):
      - [owner-without-force] invoices: the session role is the table owner, and there is no FORCE ROW LEVEL SECURITY: the policies do not apply to it
      - [policy-missing] invoices: no policy scope_app_tenant_id
      - [foreign-policy] invoices: the permissive policy tenant_isolation (USING (tenant_id = (current_setting('app.tenant_id'::text))::uuid)) applies to the role and widens access through OR
      - [truncate-privilege] invoices: the session role has the TRUNCATE privilege: TRUNCATE does not pass policies and erases the rows of all scopes (REVOKE TRUNCATE)
  assertScopeReady on the AFTER database: ready

OK: BEFORE reproduces, AFTER holds

Pitfall 2: an isolation suite run as a superuser is green for the wrong reason

BEFORE  the suite connects as "postgres" (the docker image default superuser)
  table with FORCE RLS and the generated policy: 3/3 tests green
  same suite, table without any RLS:             3/3 tests green
  same suite as the application role:            0/3 tests green (SET LOCAL outside a transaction kept nothing)
AFTER   the suite calls assertScopeReady(pool, scope) in beforeAll
  as "postgres":                 refused [bypass-rls, superuser, truncate-privilege]
  as a BYPASSRLS role:           refused [bypass-rls]
  as the application role:       ready
  suite on withScope, application role:                3/3 tests green
  same suite, table without any RLS:                   3/3 tests green (every query has its WHERE)
  + tenant B's query without WHERE must read only b.1: 4/4 tests green
  + the same four tests, table without any RLS:        3/4 tests green (the new test is red)

OK: BEFORE reproduces, AFTER holds

Pitfall 3: a policy written to tolerate a missing context returns every row

BEFORE  ENABLE + FORCE RLS, policy "current_setting(..., true) IS NULL OR tenant_id = ..."
  fresh session: current_setting(..., true) = NULL
    query without a tenant reads 3 rows: a.1, a.2, b.1; insert of a tenant B row: accepted
  after a tenant transaction: current_setting(..., true) = ''
    query without a tenant fails (22P02: invalid input syntax for type uuid: ""); insert of a tenant B row: refused (22P02)
AFTER   scopePolicySql(scope): USING and WITH CHECK on NULLIF(current_setting(..., true), '')
  fresh session: current_setting(..., true) = NULL
    query without a tenant reads 0 rows; insert of a tenant B row: refused (42501)
  after a tenant transaction: current_setting(..., true) = ''
    query without a tenant reads 0 rows; insert of a tenant B row: refused (42501)
  assertScopeReady on the BEFORE database: refused [foreign-policy, policy-missing, truncate-privilege]
  assertScopeReady, the same policy named "scope_app_tenant_id": refused [policy-mismatch, truncate-privilege]
  assertScopeReady on the AFTER database: ready

OK: BEFORE reproduces, AFTER holds

Pitfall 4: a session SET under PgBouncer (transaction mode) hands the tenant to the next client

BEFORE  "SET app.tenant_id = ..." at the start of a request, the generated FORCE RLS policy in place
  assertScopeReady at startup, before any request: ready
  request of tenant A (server pid 132) reads 2 rows: a.1, a.2
  next request, no tenant set (server pid 132): app.tenant_id = 11111111-1111-4111-8111-111111111111, reads 2 rows: a.1, a.2
  assertScopeReady again, while the session value sits on the server connection: refused [context-outside-transaction]
AFTER   withScope(db, scope, tenant, work, { transactionPooler: true })
  withScope for tenant A (server pid 132) reads 2 rows: a.1, a.2
  next request, no tenant set (server pid 132): app.tenant_id = '', reads 0 rows
  a session "SET app.tenant_id = '22222222-2222-4222-8222-222222222222'" inside withScope: refused (PoolerIncompatibleError)
  a session "SELECT set_config($1, $2, false)" inside withScope: refused (PoolerIncompatibleError)
  assertScopeReady through the pooler: ready

OK: BEFORE reproduces, AFTER holds

Pitfall 5: a view owned by a superuser and a foreign key go around RLS

BEFORE  generated FORCE RLS policies; a plain view; payments.invoice_id REFERENCES invoices (id)
  tenant B reads the table invoices: 1 row: b.1
  tenant B reads the view invoice_list: 3 rows: a.1, a.2, b.1
  the same plain view owned by "view_owner" (no superuser, no BYPASSRLS): 1 row: b.1
  that view after ALTER VIEW ... OWNER TO postgres: 3 rows: a.1, a.2, b.1
  tenant B adds a payment to invoice id 999999 (no such invoice): refused (23503)
  tenant B adds a payment to invoice id 1 (tenant A's a.1, invisible to B): accepted
  tenant A deletes its invoice a.1: payments of tenant B 1 -> 0
AFTER   view WITH (security_invoker = true); FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)
  tenant B reads the table invoices: 1 row: b.1
  tenant B reads the view invoice_list: 1 row: b.1
  tenant B adds a payment to invoice id 999999 (no such invoice): refused (23503)
  tenant B adds a payment to invoice id 1 (tenant A's a.1, invisible to B): refused (23503)
  tenant A deletes its invoice a.1: payments of tenant B 0 -> 0
  assertScopeReady on the BEFORE database: refused [foreign-key-across-scopes, view-not-invoker]
  assertScopeReady on the AFTER database: ready

OK: BEFORE reproduces, AFTER holds

repro: all 5 scripts passed
```
