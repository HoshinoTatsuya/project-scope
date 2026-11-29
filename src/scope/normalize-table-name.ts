/** `public.items` → `items`: a table of the public schema is named without the schema — that is how they are compared. */
export function normalizeTableName(name: string): string {
  return name.startsWith('public.') ? name.slice('public.'.length) : name;
}
