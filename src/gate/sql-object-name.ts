import { nameParts } from './name-parts';

/**
 * A name the way Postgres stores it (`nameParts`), with the schema; the public schema
 * is omitted (this is how the scope tables are named), and so is the database of a three-part name:
 * the server accepts only its own.
 */
export function sqlObjectName(raw: string): string {
  const parts = nameParts(raw).slice(-2);
  return parts.length === 2 && parts[0] === 'public' ? (parts[1] ?? '') : parts.join('.');
}
