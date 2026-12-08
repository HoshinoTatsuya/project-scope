/**
 * The listed table a finding label names: `items` → `items`, `items/items_2026` (a partition) →
 * `items`, `"Doc"` (regclass quotes a mixed-case name) → `Doc`, `public.items` → `items`.
 */
export function scopeLabelTable(label: string): string {
  const root = label.split('/')[0] ?? label;
  const unquoted = root.replaceAll('"', '');
  return unquoted.startsWith('public.') ? unquoted.slice('public.'.length) : unquoted;
}
