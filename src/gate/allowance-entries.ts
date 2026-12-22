import { normalizeTableName } from '../scope/normalize-table-name';

/**
 * The entries of an allowance by the name of the object as the gate keeps it: `public.v` is `v`, the same as in the
 * scope list. Two entries that become one name are a problem: one reason would silently win.
 */
export function allowanceEntries(
  kind: 'notScoped' | 'adoptedLater',
  entries: Readonly<Record<string, string>> | undefined,
): { readonly entries: Readonly<Record<string, string>>; readonly problems: readonly string[] } {
  const byName = new Map<string, string>();
  const problems: string[] = [];
  for (const [key, reason] of Object.entries(entries ?? {})) {
    const name = normalizeTableName(key);
    if (byName.has(name)) {
      problems.push(`${kind}: "${name}" and "public.${name}" are one object — keep one entry`);
    }
    byName.set(name, reason);
  }
  return { entries: Object.fromEntries(byName), problems };
}
