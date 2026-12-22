import { sqlObjectName } from './sql-object-name';

/** The name of an object after `RENAME TO name` (the schema stays) or `SET SCHEMA schema` (the name stays). */
export function movedName(
  current: string,
  change: { name?: string | undefined; schema?: string | undefined },
): string {
  const dot = current.lastIndexOf('.');
  const quoted = (part: string): string => `"${part.replaceAll('"', '""')}"`;
  const schema = change.schema ?? (dot === -1 ? 'public' : current.slice(0, dot));
  return sqlObjectName(`${quoted(schema)}.${quoted(change.name ?? current.slice(dot + 1))}`);
}
