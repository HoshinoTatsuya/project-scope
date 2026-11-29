import type { PoolClient } from 'pg';

import { isolationPolicySql } from '../policy/isolation-policy-sql';
import { maintenancePolicySql } from '../policy/maintenance-policy-sql';
import { quoteIdentifier } from '../scope/quote-identifier';
import type { CanonicalPolicy } from '../types/canonical-policy.type';
import type { ProjectScope } from '../types/project-scope.type';

/**
 * The reference of the policy expressions comes from the server ITSELF: the same policies are created on
 * a temporary table in a rolled back transaction, and `pg_get_expr` prints them the same
 * way as the policies of the real table. Comparing with the text from the package is not possible:
 * the server rewrites the expression (casts, parentheses), and a string comparison
 * would depend on the Postgres version.
 *
 * The transaction is `READ WRITE` explicitly: a pool with `default_transaction_read_only = on`
 * (a read-only role or database) builds the reference. A replica in recovery
 * does not write at all — for it the reference is taken from the primary's pool (`canonicalFrom`).
 * The TEMP privilege on the database is needed (PUBLIC has it by default). If it fails, it is an exception, and
 * the caller turns it into a "could not determine" refusal. A connection on
 * which the rollback failed is marked `broken`: it is not returned to the pool.
 */
export async function canonicalPolicy(
  client: PoolClient,
  scope: ProjectScope,
): Promise<{
  readonly canonical: CanonicalPolicy | undefined;
  readonly error: unknown;
  readonly broken: Error | undefined;
}> {
  const probe = quoteIdentifier('pg_temp.project_scope_ready_probe');
  let canonical: CanonicalPolicy | undefined;
  let failure: unknown;
  let broken: Error | undefined;
  try {
    await client.query('BEGIN READ WRITE');
    await client.query(
      `CREATE TEMP TABLE ${probe} (${quoteIdentifier(scope.column)} ${scope.columnType}) ON COMMIT DROP`,
    );
    await client.query(isolationPolicySql(scope, probe));
    await client.query(maintenancePolicySql(scope, probe, 'PUBLIC'));
    const { rows } = await client.query<{ name: string; qual: string | null; with_check: string | null }>(
      `SELECT polname::text AS name, pg_get_expr(polqual, polrelid) AS qual, pg_get_expr(polwithcheck, polrelid) AS with_check
         FROM pg_policy WHERE polrelid = 'pg_temp.project_scope_ready_probe'::regclass`,
    );
    const own = rows.find((row) => row.name === scope.policyName);
    const maintenance = rows.find((row) => row.name === scope.maintenancePolicyName);
    if (
      rows.length !== 2 ||
      typeof own?.qual !== 'string' ||
      typeof own.with_check !== 'string' ||
      typeof maintenance?.qual !== 'string' ||
      typeof maintenance.with_check !== 'string'
    ) {
      throw new Error(
        `the reference policies were not read as two rows with both expressions (${rows.length})`,
      );
    }
    canonical = {
      qual: own.qual,
      withCheck: own.with_check,
      maintenanceQual: maintenance.qual,
      maintenanceWithCheck: maintenance.with_check,
    };
  } catch (error) {
    failure = error;
  } finally {
    await client.query('ROLLBACK').catch((error: unknown) => {
      broken = error instanceof Error ? error : new Error(String(error));
    });
  }
  return { canonical, error: failure, broken };
}
