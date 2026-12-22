/**
 * The database object of a finding (SARIF logical location): `schema.table` (the relation itself, the
 * partition for `root/partition`), `database` for code and mappings found in the database, `session`
 * for "could not determine", `role:<name>` for role findings.
 */
export function logicalName(
  problem: { readonly code: string; readonly table: string | null; readonly role?: string },
  currentUser: string | null,
): string {
  if (problem.table !== null) {
    const parts = problem.table.split('/');
    const relation = (parts[parts.length - 1] ?? problem.table).replaceAll('"', '');
    return relation.includes('.') ? relation : `public.${relation}`;
  }
  if (
    [
      'security-definer',
      'trigger-in-cascade',
      'routine-sets-scope',
      'leakproof-function',
      'user-mapping',
    ].includes(problem.code)
  ) {
    return 'database';
  }
  if (problem.code === 'undetermined') {
    return 'session';
  }
  return `role:${problem.role ?? currentUser ?? 'session'}`;
}
