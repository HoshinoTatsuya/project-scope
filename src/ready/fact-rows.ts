import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';

/**
 * Runs a fact query so that its rows arrive as ONE text column of JSON
 * (`json_agg` over the query, in `orderBy` order) and parses it here. Every driver returns a text
 * column as a string, so booleans, arrays and numbers arrive as JSON values, not as whatever the
 * driver's type parsers make of them. A result that is not one row with a JSON array is an error
 * (the caller turns it into "could not determine"), never an empty list of facts.
 */
export async function factRows<T>(
  session: ScopeCatalogSession,
  sql: string,
  values: readonly (string | null)[],
  orderBy: string,
): Promise<T[]> {
  const result = await session.query(
    `SELECT coalesce(json_agg(q ORDER BY ${orderBy}), '[]')::text AS facts FROM (${sql}) q`,
    values,
  );
  const text = result.rows.length === 1 ? result.rows[0]?.facts : undefined;
  if (typeof text !== 'string') {
    throw new Error('a catalog query did not return one row with the text column "facts"');
  }
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    throw new Error('a catalog query did not return a JSON array');
  }
  return parsed as T[];
}
