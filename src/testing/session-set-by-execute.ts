/**
 * A session `set_config(…, false)` from a DO block through `EXECUTE`: the call text is
 * a string inside the body, and the text filter of the pg-runtime pooler does not see it, while
 * the state check of the server connection does not see own parameters (`app.*`).
 * This way a work bypassing the filter leaves a value on the session — a path that
 * only the reset of the scope parameters at the end of the work closes. The values are
 * test constants (they contain no quotes).
 */
export function sessionSetByExecute(setting: string, value: string): string {
  return `DO $$BEGIN EXECUTE format('SELECT set_config(%L, %L, false)', '${setting}', '${value}'); END$$`;
}
