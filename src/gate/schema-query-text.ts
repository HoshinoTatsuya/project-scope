import { is, Name, SQL, StringChunk } from 'drizzle-orm';

/**
 * The text of a drizzle query for looking up relation names: the string chunks as is, a `Name` chunk (`sql.identifier`,
 * and what drizzle itself writes for a joined or aliased table) as a quoted identifier. Everything else is a
 * `?`: tables, subqueries and views are read by their own objects.
 * `names: false` replaces the `Name` chunks by `?` too: what is left is the text written by hand.
 */
export function schemaQueryText(query: SQL, names: boolean): string {
  return query.queryChunks
    .map((chunk: unknown): string => {
      if (chunk === undefined) {
        return ''; // an optional part of a drizzle template that is absent
      }
      if (is(chunk, StringChunk)) {
        // A list of strings in 0.45, one string in 1.0 (flat() takes both).
        return [chunk.value].flat().join(' ');
      }
      if (is(chunk, Name)) {
        return names ? `"${chunk.value.replaceAll('"', '""')}"` : ' ? ';
      }
      if (is(chunk, SQL)) {
        return schemaQueryText(chunk, names);
      }
      if (is(chunk, SQL.Aliased)) {
        return schemaQueryText(chunk.sql, names);
      }
      return ' ? ';
    })
    .join('');
}
