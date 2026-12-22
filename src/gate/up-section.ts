/**
 * The text of a dbmate migration that is applied forward: the section between
 * `-- migrate:up` and `-- migrate:down` (the markers at the start of a line, as
 * dbmate looks for them). A file without the `-- migrate:up` marker at the start of a line and a file where
 * there are statements before it are not applied by dbmate (a refusal) — the gate refuses too, rather than
 * reading the whole text.
 */
export function upSection(name: string, sql: string): string {
  const up = /(?<![^\n])--\s*migrate:up\b[^\n]*/.exec(sql);
  if (up === null) {
    throw new Error(
      `readMigrationFiles (dbmate): ${name} — no line "-- migrate:up" at the start of a line: dbmate does not apply such a file`,
    );
  }
  const before = sql
    .slice(0, up.index)
    .split('\n')
    .filter((line) => line.trim() !== '' && !/^\s*--/.test(line));
  if (before.length > 0) {
    throw new Error(
      `readMigrationFiles (dbmate): ${name} — statements before "-- migrate:up": dbmate does not apply such a file`,
    );
  }
  const rest = sql.slice(up.index + up[0].length);
  const down = /(?<![^\n])--\s*migrate:down\b/.exec(rest);
  return down === null ? rest : rest.slice(0, down.index);
}
