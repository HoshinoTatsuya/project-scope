import { scopeLabelTable } from './scope-label-table';

/**
 * The line of `scope.json` a finding is about: there is no source line in a database, so the location
 * is the declaration the database fails to satisfy — the table's entry in `tables` (the JSON string
 * after the `"tables"` key), the `"tables"` line for a relation that is not in the list, the
 * `"maintenanceRole"` line for the maintenance codes and the findings about that role, the `"setting"` line for role and session
 * findings. Lines count from 1.
 */
export function configLine(
  text: string,
  problem: { readonly code: string; readonly table: string | null; readonly role?: string },
  listed: readonly string[],
  maintenanceRole: string | null,
): number {
  const lineAt = (offset: number): number => text.slice(0, offset).split('\n').length;
  const keyOffset = (key: string): number => {
    const match = new RegExp(`"${key}"\\s*:`).exec(text);
    return match === null ? 0 : match.index;
  };
  if (
    problem.code === 'maintenance-role' ||
    problem.code === 'member-of-maintenance-role' ||
    (problem.role !== undefined && problem.role === maintenanceRole)
  ) {
    const offset = keyOffset('maintenanceRole');
    return lineAt(offset === 0 ? keyOffset('setting') : offset);
  }
  if (problem.table === null) {
    return lineAt(keyOffset('setting'));
  }
  const tablesKey = keyOffset('tables');
  const table = scopeLabelTable(problem.table);
  if (problem.code !== 'unlisted-table') {
    for (const entry of listed) {
      const normalized = entry.startsWith('public.') ? entry.slice('public.'.length) : entry;
      if (normalized === table) {
        const offset = text.indexOf(JSON.stringify(entry), tablesKey);
        if (offset !== -1) {
          return lineAt(offset);
        }
      }
    }
  }
  return lineAt(tablesKey);
}
